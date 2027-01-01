"""One FIFO for Studio batches. Reloading or retrying an ID never starts a second job."""
from collections.abc import Callable
from dataclasses import dataclass
from threading import Condition, Event, RLock, Thread
from time import monotonic, time
from uuid import uuid4
import json
import re
import sqlite3

from flask import jsonify, request

from .queue_store import QueueStorageError, QueueStore, encode_payload
from .queue_edit import edited_payload
from .result_log import ResultLog, owners
from .performance import diagnose


MAX_MANUAL_COUNT = 100
REPLAY_SECONDS = 21600
REPLAY_LIMIT = 32
QUEUE_ACTIONS = ("pause", "resume", "prepare_restart", "export", "skip_unconfirmed", "retry_unconfirmed")


def prompt_snapshot(payload):
    """Only the text and controls shown in the queue, never the complete request."""
    fields = ("final_prompt", "raw_prefix", "base_prompt", "random_extra", "queue_preview",
              "negative_prompt", "workflow_id", "steps", "cfg", "artist_count", "character_count",
              "clothing_count", "scene_count", "action_count")
    snapshot = {k: payload[k] for k in fields if type(payload.get(k)) in (str, int, float)}
    if type(payload.get("seed")) in (int, str):
        snapshot["seed"] = str(payload["seed"])
    for key in ("action_parts", "clothing_parts"):
        if isinstance(payload.get(key), list):
            snapshot[key] = [part for part in payload[key] if isinstance(part, str)]
    outfit = payload.get("outfit")
    if isinstance(outfit, dict):
        snapshot["outfit"] = {k: outfit[k] for k in ("style", "legs", "feet") if isinstance(outfit.get(k), str)}
    if isinstance(payload.get("loras"), list):
        snapshot["loras"] = [
            dict(name=item["name"], strength_model=item.get("strength_model", 1))
            for item in payload["loras"] if isinstance(item, dict) and item.get("enabled", True)
            and isinstance(item.get("name"), str) and type(item.get("strength_model", 1)) in (int, float)
        ]
    return snapshot


def generation_count(kind, payload):
    """Use the same count rules for tracked jobs and legacy batch streams."""
    value = payload.get("count", 1)
    if kind == "random":
        # Older clients serialised the count as decimal text.
        if isinstance(value, str) and re.fullmatch(r"[0-9]{1,16}", value):
            value = int(value)
        if type(value) is not int or not 1 <= value <= 2**53 - 1:
            raise ValueError("生成张数须为正整数")
    elif type(value) is not int or not 1 <= value <= MAX_MANUAL_COUNT:
        raise ValueError(f"生成次数须为 1 至 {MAX_MANUAL_COUNT} 的整数")
    elif value > 1 and not payload.get("submit_to_comfyui"):
        raise ValueError("批量生成需要勾选提交到 ComfyUI")
    return value


class StudioError(Exception):
    """An expected operation failure safe to surface to a local caller."""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


class QueueEvents:
    """Two cursors, no backlog. Publishers already hold the queue mutex.

    Wake streams separately from workers waiting for a completed image.
    Each stream can skip straight to the latest state after backpressure.
    """
    def __init__(self):
        mutex = RLock()
        self.work = Condition(mutex)
        self.changed = Condition(mutex)
        self.revision = self.progress_seq = 0
        self.dirty = False
        self.last_finished = None

    def commit(self):
        self.revision += 1
        self.changed.notify_all()

    def progress(self):
        self.progress_seq += 1
        if not self.dirty:
            self.dirty = True
            self.changed.notify_all()


@dataclass(frozen=True)
class QueueOperations:
    """Application-scoped operations shared by the browser and local tools."""
    active: Callable
    inspect: Callable
    cancel: Callable
    batch: Callable
    status: Callable
    control: Callable
    open_store: Callable
    close_store: Callable
    move: Callable
    records: ResultLog
    edit: Callable
    retry: Callable
    events: QueueEvents
    stream_state: Callable
    cancel_many: Callable


class TaskCancelled(Exception):
    """This item was not started, was removed, or was interrupted on request."""


class TaskControl:
    """The request thread only sets mode. The worker owns all ComfyUI IDs and I/O."""

    def __init__(self):
        self.mode = None
        self.wake = Event()
        self.requested_at = None
        self.prompt_ids = set()
        self.detached = set()
        self.interrupted = set()
        self.pruned = False
        self.node_times = {}
        self.adaptive = False
        self.last_sample = {}
        self.window = None

    def check(self):
        if self.mode:
            raise TaskCancelled()


class TaskProgress:
    def __init__(self, task, lock, notify=None):
        self.control = task["control"]
        self.task = task
        self.lock = lock
        self.notify = notify

    def __call__(self, phase, step=0, steps=0, index=None):
        with self.lock:
            if (self.task.get("phase") == phase and self.task.get("step") == step
                    and self.task.get("steps") == steps
                    and (index is None or self.task.get("current") == index)):
                return
            self.task.update(phase=phase, step=step, steps=steps)
            # Node changes clear step/steps. Keep only sampler measurements for
            # this image, never the number of workflows submitted in advance.
            if phase == "running" and steps:
                self.task["image_sample"] = (step, steps)
            if index is not None:
                self.task["current"] = index
            if self.notify:
                self.notify()


def register_tasks(app, run, log, validate_edit=None):
    events = QueueEvents()
    lock = events.work
    records = ResultLog(lock)
    tasks = {}
    batches = {}
    # Insertion order is dispatch order. Task numbers identify submissions.
    # Only the head may bind a workflow, use the GPU or write a result.
    line = {}
    serial = 0
    store = None
    mode = "running"

    def journal(method, *args):
        nonlocal mode
        if store is None:
            return
        try:
            return getattr(store, method)(*args)
        except (sqlite3.Error, QueueStorageError, OSError, OverflowError) as exc:
            if method != "export" and mode != "storage_error":
                mode = "storage_error"
                events.commit()
            log.error("Studio queue storage failed.", operation=method, cause=type(exc).__name__)
            raise StudioError("队列存储失败，请检查本机磁盘和权限", 503) from exc

    def completed(task):
        return task.get("previous", 0) + len(task["results"])

    def new_task(task_id, number, kind, total, payload):
        return dict(id=task_id, number=number, kind=kind, total=total, edit_id=uuid4().hex,
                    started=None, finished=None, payload=payload, results=[], control=TaskControl(),
                    width=payload.get("image_width"), height=payload.get("image_height"),
                    saving_only=not payload.get("submit_to_comfyui"),
                    phase="pending", error=None, step=0, steps=0, current=None)

    def finish(task, phase, error=None):
        if phase=="error" and error and not task["control"].mode and task["phase"]!="unconfirmed":
            try:
                records.failure(task,diagnose(error))
            except (ValueError,sqlite3.Error,OSError,RecursionError):
                log.error("Could not save the failed task inputs.")
        journal("finish", task["id"], phase, completed(task))
        finish_in_memory(task, phase, error)
        if task["started"] is not None:
            events.last_finished = task["id"]
        lock.notify_all()
        events.commit()

    def finish_in_memory(task, phase, error=None):
        task.update(finished=monotonic(), phase=phase, error=error)
        del line[task["id"]], task["payload"]
        record = task.pop("batch_record", None)
        if record is not None:
            # A receipt can outlive the 32 most recent individual results.
            task.pop("batch_row").update(phase=phase, completed=completed(task))
            record["remaining"] -= 1
            if not record["remaining"]:
                record["finished"] = task["finished"]

    def perform(task, payload):
        report = TaskProgress(task, lock, events.progress)
        error = None
        try:
            report.control.check()
            for item in run(task["kind"], payload, task["total"], report):
                with lock:
                    task["results"].append(item)
                    try:
                        records.save(task,item,completed(task))
                    except (ValueError,TypeError,AttributeError,sqlite3.Error,OSError):
                        log.error("Result reference could not be saved. Check the gallery.")
                    if task["total"] > 1 and mode != "storage_error":
                        try:
                            journal("progress", task["id"], completed(task))
                        except StudioError:
                            # Keep collecting frames already sent to ComfyUI.
                            # The journal has stopped dispatch of the next job.
                            pass
                    task.update(phase="preparing", step=0, steps=0)
                    if task["total"] > 1 and not report.control.mode:
                        task["image_offset"] = monotonic() - task["started"]
                        task.pop("image_sample", None)
                    events.progress()
                    lock.notify_all()
                # Notify the result owner separately from the shared queue.
                if records.on_saved and isinstance(item,dict) and item.get("studio_seq"):
                    records.on_saved(task["scope"],item["studio_seq"])
        except TaskCancelled:
            pass
        except Exception as exc:
            error = str(exc) or type(exc).__name__
            log.error("Studio task failed.", exc=exc)
        finally:
            with lock:
                stopped = task["control"].mode and len(task["results"]) < task["total"]
                phase = "error" if error else "cancelled" if stopped else "done"
                try:
                    finish(task, phase, error)
                except StudioError:
                    # The durable claim remains, so even a subsequent crash
                    # cannot replay work whose result may already be saved.
                    task.update(phase="unconfirmed", error="结果已停止写入队列，请先核对图库")
                    lock.notify_all()
            if stopped and task["finished"] is not None:
                control = task["control"]
                log.info("Studio task stopped.", mode=control.mode, kind=task["kind"],
                         completed=len(task["results"]), total=task["total"],
                         cancellation_s=round(task["finished"]-control.requested_at, 3))

    def worker():
        while True:
            with lock:
                task = next(iter(line.values()), None)
                # If the queue emptied just before a new submission, the new
                # worker may already own its head. Claim just once under lock.
                if mode != "running" or task is None or task["started"] is not None or task["phase"] != "pending":
                    return
                try:
                    journal("transition", task["id"], "pending", "running")
                except StudioError:
                    return
                task.update(started=monotonic(), phase="preparing")
                task["control"].adaptive = store is not None
                events.progress()
                payload = task["payload"]
            perform(task, payload)

    def kick():
        Thread(target=worker, daemon=True, name="studio-queue").start()

    def prune():
        now = monotonic()
        done = sorted((t["finished"], k) for k,t in tasks.items() if t["finished"])
        for i, (end, key) in enumerate(done):
            if now-end > REPLAY_SECONDS or i < len(done)-REPLAY_LIMIT:
                del tasks[key]

    def start_many(entries, *, batch_id=None, fingerprint=None, jobs=None, scope='', parents=None):
        # All callers hold the same lock. Prepare every entry before publishing
        # any, so the worker and other clients can only see the complete group.
        nonlocal serial
        if mode in ("restart", "storage_error", "closed"):
            raise StudioError("队列暂不接收任务，请检查状态或等待重启完成", 409)
        added = {}
        for task_id, kind, payload, total in entries:
            if task_id in tasks or task_id in added:
                raise ValueError("任务编号重复")
            added[task_id] = new_task(task_id, serial + len(added) + 1, kind, total, payload)
        for i,task in enumerate(added.values()):
            task.update(scope=scope,batch_id=batch_id,parent=parents[i] if parents else None)
        if batch_id is not None:
            record = dict(fingerprint=fingerprint, rows=[], remaining=len(added), finished=None)
            for (name, _), task in zip(jobs, added.values()):
                row = dict(id=task["id"], name=name, number=task["number"], count=task["total"])
                task.update(batch_row=row, batch_record=record)
                record["rows"].append(row)
        # The worker cannot claim anything until we release the lock. A thread
        # creation failure or a rejected transaction publishes no partial batch.
        if not line and mode == "running":
            kick()
        try:
            journal("add", added.values(), batch_id, fingerprint)
            if store is None:
                with records.db:
                    owners(records.db, added.values(), batch_id)
        except (ValueError, RecursionError) as exc:
            raise StudioError("任务包含凭据或无法保存的数据，未入队") from exc
        if batch_id is not None:
            batches[batch_id] = record
        tasks.update(added)
        line.update(added)
        serial += len(added)
        events.commit()
        return added

    def start(task_id, kind, payload, total, scope=""):
        return start_many([(task_id, kind, payload, total)],scope=scope)[task_id]

    def summary(task):
        mode = task["control"].mode
        phase = "cancelling" if mode and not task["finished"] else task["phase"]
        elapsed = (task["finished"] or monotonic()) - task["started"] if task["started"] is not None else 0
        row = dict(id=task["id"], number=task["number"], kind=task["kind"], phase=phase,
                   edit_id=task["edit_id"],
                   cancel_mode=mode, saving_only=task["saving_only"], total=task["total"],
                   current=task["current"], step=task["step"], steps=task["steps"],
                   width=task["width"], height=task["height"],
                   elapsed=round(elapsed, 3), completed=completed(task))
        # Both the live stream and a reconnect get the same single-image clock
        # and sampler position. Batch counts remain authoritative for receipts.
        if mode == "remaining" and not task["finished"]:
            step, steps = task.get("image_sample", (0, 0))
            row["image_progress"] = dict(step=step, steps=steps,
                                         elapsed=round(elapsed - task.get("image_offset", 0), 3))
        return row

    def active():
        # Allow a fresh page without sessionStorage to reattach. No prompt
        # text or results are included in this discovery response.
        with lock:
            return [summary(task) for task in line.values()]

    def stream_state(full, scope):
        # No payloads, result records or workspace data in the global stream.
        def visible(task):
            row = summary(task)
            if task["scope"] and task["scope"] != scope:
                row["external"] = True
            return row

        with lock:
            events.dirty = False
            if full:
                return dict(revision=events.revision, mode=mode, items=[visible(t) for t in line.values()],
                            last_finished=events.last_finished)
            task = next(iter(line.values()), None)
            return dict(revision=events.revision, item=visible(task) if task else None)

    def restore_task(row):
        payload = json.loads(row["payload"]) if row["ended"] is None else {}
        task = new_task(row["id"], row["number"], row["kind"], row["total"], payload)
        task.update(scope=records.owner(row["id"]).get("scope",""),batch_id=row["batch_id"])
        task.update(phase=row["phase"], previous=row["completed"], width=row["width"],
                    height=row["height"], saving_only=bool(row["saving_only"]))
        if row["ended"] is None:
            if (task["phase"] not in ("pending", "unconfirmed") or not payload or payload.get("use_llm")
                    or task["kind"] not in ("generate", "random")):
                raise QueueStorageError("队列内容无效，未派发任何任务")
        else:
            del task["payload"]
            task["finished"] = monotonic() - max(0, time() - row["ended"])
            if task["phase"] == "error":
                task["error"] = "上次运行未正常完成，请核对图库"
        return task

    def lookup(task_id):
        if task_id in tasks:
            return tasks[task_id]
        # A late HTTP retry must not recreate a cancelled job after a large
        # batch has displaced its in-memory response.
        row = journal("receipt", task_id)
        return restore_task(row) if row is not None else None

    def open_store(folder):
        """Called once, after the production server has acquired its listener."""
        nonlocal store, serial, mode
        with lock:
            if store is not None or tasks:
                raise RuntimeError("队列已经启动")
            store = QueueStore(folder, REPLAY_SECONDS, REPLAY_LIMIT)
            try:
                serial, mode, rows = store.load()
                records.attach(store.db)
                for row in rows:
                    key, ended = row["id"], row["ended"]
                    task = restore_task(row)
                    if ended is None:
                        tasks[key] = line[key] = task
                    if row["batch_id"] is not None:
                        record = batches.setdefault(row["batch_id"], dict(
                            fingerprint=row["fingerprint"], rows=[], remaining=0, finished=None))
                        entry = dict(id=key, number=row["number"], name=row["batch_name"], count=row["total"])
                        record["rows"].append(entry)
                        if ended is None:
                            record["remaining"] += 1
                            record["finished"] = None
                            task.update(batch_record=record, batch_row=entry)
                        else:
                            entry.update(phase=task["phase"], completed=completed(task))
                            if not record["remaining"]:
                                record["finished"] = max(record["finished"] or task["finished"], task["finished"])
                for record in batches.values():
                    record["rows"].sort(key=lambda row: row["number"])
                prune()
                if mode == "running" and line:
                    kick()
                events.commit()
            except Exception:
                store.close()
                store = None
                raise

    def close_store():
        nonlocal store, mode
        with lock:
            if any(t["started"] is not None for t in line.values()):
                return False
            if mode != "closed":
                mode = "closed"
                events.commit()
            if store is not None:
                store.close()
                store = None
            return True

    def status(include_parameters=False):
        with lock:
            unconfirmed = next((t["id"] for t in line.values() if t["phase"] == "unconfirmed"), None)
            running = next((t["id"] for t in line.values() if t["started"] is not None), None)
            state = dict(items=active(), mode=mode, persistent=store is not None, current_id=running,
                         unconfirmed_id=unconfirmed,
                         ready_for_restart=mode == "restart" and not running and not unconfirmed and store is not None)
            # Capture the IDs and input references in one lock acquisition.
            # Even if the worker finishes the head while we encode, the list
            # and its payloads refer to the exact same set of tasks.
            if include_parameters:
                for row in state["items"]:
                    row["parameters"] = line[row["id"]]["payload"]
        if include_parameters:
            for row in state["items"]:
                row["parameters"] = json.loads(encode_payload(row["parameters"]))
        return state

    def move_pending(task_id, target_id, position):
        if (position not in ("before", "after") or task_id == target_id or
                not all(isinstance(key, str) and re.fullmatch(r"[a-f0-9]{32}", key)
                        for key in (task_id, target_id))):
            raise StudioError("请指定待移动的任务和目标位置")
        with lock:
            if mode not in ("running", "paused"):
                raise StudioError("队列暂时无法调整顺序", 409)
            # Resolve both ends under the dispatch lock. A stale drop must
            # never move the running batch or replace a newly appended job.
            for key in (task_id, target_id):
                task = line.get(key)
                if not task or task["phase"] != "pending" or task["started"] is not None:
                    raise StudioError("任务已开始或已移出队列，请重新拖动", 409)
            ids = list(line)
            ids.remove(task_id)
            ids.insert(ids.index(target_id) + (position == "after"), task_id)
            if ids != list(line):
                updated = {key: line[key] for key in ids}
                journal("reorder", ids)
                line.clear()
                line.update(updated)
                events.commit()
            return status()

    def control_queue(action, task_id=None):
        nonlocal mode
        with lock:
            if action not in QUEUE_ACTIONS or mode in ("storage_error", "closed"):
                raise StudioError("队列操作无效或存储不可用", 409)
            decision = action in ("skip_unconfirmed", "retry_unconfirmed")
            if decision != (task_id is not None):
                raise StudioError("仅处理未确认任务时需要指定任务编号")
            if action in ("prepare_restart", "export") and store is None:
                raise StudioError("当前实例未启用队列持久化", 409)
            if action == "export":
                return dict(status(), backup=journal("export"))
            uncertain = status()["unconfirmed_id"]
            if decision:
                if not uncertain or task_id != uncertain:
                    raise StudioError("未找到对应的未确认任务", 409)
                task = line[task_id]
                if action == "skip_unconfirmed":
                    finish(task, "error", "上次执行结果未确认，已跳过，未重新提交")
                else:
                    if task["total"] != 1 or completed(task):
                        raise StudioError("多张或已有结果的任务请核对图库后单独补交", 409)
                    journal("transition", task_id, "unconfirmed", "pending")
                    task.update(phase="pending", error=None)
                    events.commit()
                # A second explicit resume is required to dispatch after a crash.
                return status()
            if uncertain and action != "pause":
                raise StudioError("上次执行结果未确认，请先核对图库与 ComfyUI 队列", 409)
            target = {"pause":"paused", "resume":"running", "prepare_restart":"restart"}[action]
            if mode != target:
                if target == "running" and line and next(iter(line.values()))["started"] is None:
                    kick()
                journal("set_mode", target)
                mode = target
                events.commit()
            return status()

    def batch_receipt(batch_id, fingerprint=None, jobs=None, *, scope="", parents=None, kinds=None):
        """Read a receipt, or admit a fully prepared batch exactly once during replay."""
        with lock:
            prune()
            # Expire whole receipts only after all their entries have left the FIFO.
            finished = sorted((record["finished"], key) for key, record in batches.items()
                              if record["remaining"] == 0)
            for i, (end, key) in enumerate(finished):
                if monotonic()-end > REPLAY_SECONDS or i < len(finished)-REPLAY_LIMIT:
                    del batches[key]
            record = batches.get(batch_id)
            created = record is None
            if created:
                if jobs is None:
                    return None, False
                if records.batch_saved(batch_id):
                    raise StudioError("这个批次已有作品，短期回执已过期，请用 batch_results 查看，未重复入队",409)
                if not jobs:
                    raise ValueError("请提供至少一个任务")
                entries = [(uuid4().hex, kind, payload, generation_count(kind,payload))
                           for kind,(_,payload) in zip(kinds or ["generate"]*len(jobs),jobs)]
                start_many(entries,batch_id=batch_id,fingerprint=fingerprint,jobs=jobs,scope=scope,parents=parents)
                record = batches[batch_id]
            elif fingerprint is not None and fingerprint != record["fingerprint"]:
                raise StudioError("此批次编号已用于其他请求，未重复入队", 409)
            items = []
            for row in record["rows"]:
                task = line.get(row["id"])
                if task is not None and task.get("batch_row") is row:
                    status = summary(task)
                    items.append(dict(row, phase=status["phase"], completed=status["completed"]))
                else:
                    items.append(dict(row))
            return dict(batch_id=batch_id, tasks=items, remaining=record["remaining"],
                        image_count=sum(row["count"] for row in items),
                        completed=sum(row["completed"] for row in items)), created

    def retry_failed(task_ids, batch_id, confirm):
        from hashlib import sha256
        if not confirm or not task_ids or len(set(task_ids))!=len(task_ids):
            raise StudioError("请先核对图库和 ComfyUI，仅确认补交未生成的项目")
        fingerprint=sha256(("retry:" + ",".join(task_ids)).encode()).digest()
        with lock:
            receipt,_=batch_receipt(batch_id,fingerprint)
            if receipt:
                return dict(receipt,created=False)
            rows=records.retry_payloads(task_ids)
            if any(key in line for key in task_ids):
                raise StudioError("请先核对尚未离队的任务",409)
        if len({row[0] for row in rows})!=1:
            raise StudioError("不能跨工作区补交")
        for _,_,kind,payload in rows:
            if validate_edit:
                validate_edit(kind,payload,{k:payload.get(k) for k in ("workflow_id","loras")})
        with lock:
            receipt,_=batch_receipt(batch_id,fingerprint)
            if receipt:
                return dict(receipt,created=False)
            records.retry_payloads(task_ids)
            receipt,created=batch_receipt(batch_id,fingerprint,[(r[1],r[3]) for r in rows],
                                         scope=rows[0][0],parents=task_ids,kinds=[r[2] for r in rows])
            return dict(receipt,created=created)

    def legacy_results(kind, payload, total):
        # Old POST callers still get their synchronous/streaming response,
        # while closing the connection no longer owns the worker's lifetime.
        with lock:
            prune()
            task = start(uuid4().hex, kind, payload, total)
        delivered = 0
        while True:
            with lock:
                lock.wait_for(lambda: task["finished"] or task["phase"] == "unconfirmed"
                              or len(task["results"]) > delivered)
                if delivered == len(task["results"]):
                    if task["error"]:
                        raise RuntimeError(task["error"])
                    if task["phase"] == "cancelled":
                        raise RuntimeError("任务已取消，已完成的结果已保留。")
                    return
                result = task["results"][delivered]
                delivered += 1
            yield result

    def local_request():
        origin = request.headers.get("Origin")
        return (request.remote_addr in {"127.0.0.1", "::1"} and
                (not origin or origin == request.host_url.rstrip("/")) and
                request.headers.get("Sec-Fetch-Site") in (None, "same-origin", "none"))

    def cancel_queue(pending_ids, current_id=None):
        # Target the IDs the user confirmed. Never expand the selection to
        # submissions from another tab, or promote a pending removal to a stop.
        if (not isinstance(pending_ids, list) or not pending_ids
                or not all(isinstance(key, str) and re.fullmatch(r"[a-f0-9]{32}", key) for key in pending_ids)
                or len(set(pending_ids)) != len(pending_ids)
                or current_id is not None and (not isinstance(current_id, str)
                    or not re.fullmatch(r"[a-f0-9]{32}", current_id) or current_id in pending_ids)):
            raise StudioError("请指定要取消的排队任务")
        with lock:
            if mode not in ("running", "paused"):
                raise StudioError("队列暂时无法取消任务", 409)
            if current_id is not None:
                current = line.get(current_id)
                if not current or current["started"] is None or current["phase"] == "unconfirmed":
                    raise StudioError("当前任务已变化，请重新确认", 409)
            for key in pending_ids:
                task = line.get(key)
                if not task or task["phase"] != "pending" or task["started"] is not None:
                    raise StudioError("排队任务已变化，请重新确认", 409)
            journal("cancel_pending", pending_ids)
            for key in pending_ids:
                task = line[key]
                task["control"].mode = "all"
                finish_in_memory(task, "cancelled")
            if current_id is not None:
                cancel_task(current_id, "all", notify=False)
            lock.notify_all()
            events.commit()
            return status()

    @app.route("/api/tasks/queue", methods=["GET", "POST"])
    def queue_management():
        if not local_request() or request.headers.get("X-Anima-Studio") != "queue":
            raise StudioError("仅供本机 Studio 管理队列", 403)
        if request.method == "GET":
            data = status(include_parameters=request.args.get("parameters") == "1")
        else:
            body = request.get_json(silent=True)
            if isinstance(body, dict) and body.get("action") == "move":
                if set(body) != {"action", "task_id", "target_id", "position"}:
                    raise StudioError("请指定待移动的任务和目标位置")
                data = move_pending(body["task_id"], body["target_id"], body["position"])
            elif isinstance(body, dict) and body.get("action") == "cancel":
                if set(body) != {"action", "pending_ids", "current_id"}:
                    raise StudioError("请指定要取消的任务范围")
                data = cancel_queue(body["pending_ids"], body["current_id"])
            elif not isinstance(body, dict) or body.keys() - {"action", "task_id"} or "action" not in body:
                raise StudioError("请指定队列操作")
            else:
                data = control_queue(**body)
        return jsonify(data), 200, {"Cache-Control":"no-store"}

    @app.get("/api/tasks/prompts")
    def queue_prompts():
        # Fetch on demand when a tab reattaches. Never send prompts in the
        # regular progress poll, the catalog or the completed task registry.
        if not local_request() or request.headers.get("X-Anima-Studio") != "queue":
            return jsonify(error="请从本机 Studio 查看队列"), 403
        since = request.args.get("since", 0, type=int)
        with lock:
            entries = [(key, t["payload"]) for key, t in line.items() if t["number"] >= since]
        return jsonify(items={k: prompt_snapshot(p) for k, p in entries}), 200, {"Cache-Control": "no-store"}

    def cancel_task(task_id, mode, *, notify=True):
        if mode not in ("remaining", "all", "pending"):
            raise StudioError("请选择取消后续任务或取消整批")
        with lock:
            task = lookup(task_id)
            if not task:
                raise StudioError("任务不存在或已过期", 404)
            if task["phase"] == "unconfirmed":
                raise StudioError("请先核实上次执行结果，再决定是否跳过", 409)
            control = task["control"]
            # A stale remove button must never interrupt an already-started batch.
            if mode == "pending" and task["started"] is not None:
                raise StudioError("该任务已开始，未移除。", 409)
            if not task["finished"]:
                if mode == "remaining" and task["total"] == 1:
                    raise StudioError("单次生成只能取消当前任务")
                if task["phase"] == "pending":
                    control.mode = "all"
                    finish(task, "cancelled")
                    return dict(ok=True, cancel_mode="all", phase="cancelled")
                # Multiple tabs may retry or escalate, but cannot undo a full stop.
                if control.mode != "all" and control.mode != mode:
                    control.requested_at = monotonic()
                    control.mode = mode
                    control.wake.set()
                    if notify:
                        events.commit()
                    log.info("Studio cancellation requested.", kind=task["kind"], mode=control.mode,
                             completed=len(task["results"]), total=task["total"])
            return dict(ok=True, cancel_mode=control.mode,
                        phase=task["phase"] if task["finished"] else "cancelling")

    @app.errorhandler(StudioError)
    def operation_error(exc):
        return jsonify(error=str(exc)), exc.status

    @app.post("/api/tasks/<task_id>/cancel")
    def cancel(task_id):
        if not local_request():
            return jsonify(error="请从本机 Studio 取消任务"), 403
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or set(data) != {"mode"}:
            raise StudioError("请选择取消后续任务或取消整批")
        return jsonify(cancel_task(task_id, data["mode"]))

    def snapshot(task, after, limit=None, *, include_prompt=False, include_queue=False):
        end = None if limit is None else after + limit
        body = dict(summary(task), error=task["error"], results=task["results"][after:end])
        if include_queue:
            body["queue"] = active()
        if include_prompt and "payload" in task:
            body["prompt"] = prompt_snapshot(task["payload"])
        return body

    def inspect_task(task_id, after=0, *, limit=None, include_prompt=False, include_queue=False,
                     include_parameters=False):
        with lock:
            prune()
            task = lookup(task_id)
            if task is None:
                raise StudioError("未找到任务，请查看图库。未重复提交。", 404)
            body = snapshot(task, after, limit, include_prompt=include_prompt, include_queue=include_queue)
            if include_parameters:
                # A detached copy, available only by explicit request. Never
                # attach request bodies to progress polls or completed receipts.
                body["parameters"] = json.loads(encode_payload(task["payload"])) if "payload" in task else None
            return body

    @app.patch("/api/tasks/<task_id>")
    def edit_waiting_task(task_id):
        if not local_request() or request.headers.get("X-Anima-Studio") != "queue":
            raise StudioError("仅供本机 Studio 修改队列", 403)
        body = request.get_json(silent=True)
        if not isinstance(body, dict) or set(body) != {"edit_id", "changes"}:
            raise StudioError("缺少任务版本或修改内容")

        return jsonify(edit_many([dict(body,task_id=task_id)],details=True)["items"][0]),200,{"Cache-Control":"no-store"}

    def edit_many(items, details=False):
        if not items or len(set(item["task_id"] for item in items))!=len(items):
            raise StudioError("请指定不重复的等待项")

        def editable(body):
            task_id=body["task_id"]
            task = line.get(task_id)
            if (not task or task["phase"] != "pending" or task["started"] is not None or completed(task)
                    or mode not in ("running", "paused")):
                raise StudioError("任务已开始、已移除或队列不可用，未修改。", 409)
            if body["edit_id"] != task["edit_id"]:
                raise StudioError("任务已在别处更新，请重新打开后再修改。", 409)
            return task

        with lock:
            targets=[editable(row) for row in items]
            sources=[(target["kind"],target["payload"]) for target in targets]
        updates=[]
        try:
            for body,(kind,original) in zip(items,sources):
                payload = edited_payload(kind,original,body["changes"])
                total = generation_count(kind,payload)
                if validate_edit:
                    validate_edit(kind,payload,body["changes"])
                updates.append((body["task_id"],payload,total))
        except ValueError as exc:
            raise StudioError(str(exc)) from exc
        except (OSError, KeyError, TypeError, AttributeError, OverflowError, RecursionError) as exc:
            raise StudioError("请检查工作流和任务参数，未修改队列。") from exc
        with lock:
            for row in items:
                editable(row)
            if len(items)==1:
                journal("edit", *updates[0])
            else:
                journal("edit_many", updates)
            results=[]
            for task,(_,payload,total) in zip(targets,updates):
                task.update(payload=payload, total=total, edit_id=uuid4().hex,
                            width=payload.get("image_width"), height=payload.get("image_height"),
                            saving_only=not payload.get("submit_to_comfyui"))
                if "batch_row" in task:
                    task["batch_row"]["count"] = total
                data=summary(task)
                if details:
                    data["parameters"]=browser_parameters(payload)
                results.append(data)
            events.commit()
            return dict(items=results)

    def browser_parameters(payload):
        # JSON numbers above 2^53 lose precision in the browser.
        if type(payload.get("seed")) is int:
            return dict(payload, seed=str(payload["seed"]))
        return payload

    def browser_scope():
        scope=request.headers.get("X-Anima-Workspace","")
        if scope and not re.fullmatch(r"[a-f0-9]{32}", scope):
            raise StudioError("工作区编号无效")
        return scope

    @app.get("/api/tasks/results")
    def results_feed():
        scope=browser_scope()
        if not scope or not local_request():
            raise StudioError("请从工作区查看本次结果",403)
        after=max(0,request.args.get("after",0,type=int))
        page=records.feed(scope=scope,after=after,limit=24)
        gallery=app.extensions.get("studio_results_gallery")
        if gallery is not None:
            for row in page["items"]:
                try:
                    row["record"]=gallery.get_run(row["name"])
                except (OSError,ValueError):
                    row["unavailable"]=True
        return jsonify(page),200,{"Cache-Control":"no-store"}

    @app.route("/api/tasks/<task_id>", methods=["GET","POST"])
    def track(task_id):
        if not re.fullmatch(r"[a-f0-9]{32}", task_id):
            return jsonify(error="任务编号无效"), 400
        after = max(0, request.args.get("after", 0, type=int))
        include_queue = request.args.get("queue") == "1"
        if request.method == "POST":
            # Completed results are already in the gallery. Keep a short replay
            # window for tabs which detached while the job was in flight.
            with lock:
                prune()
                task = lookup(task_id)
                if task is None:
                    payload = request.get_json()
                    if records.owner(task_id):
                        raise StudioError("任务回执已过期，请先核对图库，未重复入队",409)
                    if not isinstance(payload, dict):
                        return jsonify(error="任务参数无效"), 400
                    kind = payload.get("kind")
                    if kind not in ("generate", "random"):
                        return jsonify(error="不支持的任务类型"), 400
                    try:
                        total = generation_count(kind, payload)
                    except ValueError as exc:
                        return jsonify(error=str(exc)), 400
                    task = start(task_id, kind, payload, total, browser_scope())
                body = snapshot(task, after, include_queue=include_queue)
        else:
            full = request.args.get("parameters") == "1"
            if full and (not local_request() or request.headers.get("X-Anima-Studio") != "queue"):
                raise StudioError("仅供本机 Studio 查看完整任务参数", 403)
            body = inspect_task(task_id, after, include_queue=include_queue, include_parameters=full)
            if full and body["parameters"] is not None:
                body["parameters"] = browser_parameters(body["parameters"])
        scope = browser_scope()
        if scope and (include_queue or request.args.get("watch") == "1"):
            with lock:
                owner = records.owner(task_id).get("scope")
            if owner and owner != scope:
                body.update(external=True,results=[])
        return jsonify(body), 200, {"Cache-Control":"no-store"}

    app.extensions["studio_queue"] = QueueOperations(
        active, inspect_task, cancel_task, batch_receipt, status, control_queue, open_store,
        close_store, move_pending, records, edit_many, retry_failed, events, stream_state, cancel_queue)
    return active, legacy_results
