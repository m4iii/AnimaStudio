"""A refresh follows a task by ID. Only the first POST can start work."""
from threading import Condition, Event, Thread
from time import monotonic
from uuid import uuid4
import re

from flask import jsonify, request


MAX_MANUAL_COUNT = 100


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

    def check(self):
        if self.mode:
            raise TaskCancelled()


class TaskProgress:
    def __init__(self, task, lock):
        self.control = task["control"]
        self.task = task
        self.lock = lock

    def __call__(self, phase, step=0, steps=0, index=None):
        with self.lock:
            self.task.update(phase=phase, step=step, steps=steps)
            if index is not None:
                self.task["current"] = index


def register_tasks(app, run, log):
    lock = Condition()
    tasks = {}

    def worker(task, payload):
        report = TaskProgress(task, lock)
        error = None
        try:
            report.control.check()
            for item in run(task["kind"], payload, task["total"], report):
                with lock:
                    task["results"].append(item)
                    task.update(phase="preparing", step=0, steps=0)
                    lock.notify_all()
        except TaskCancelled:
            pass
        except Exception as exc:
            error = str(exc) or type(exc).__name__
            log.error("Studio task failed.", exc=exc)
        finally:
            with lock:
                stopped = task["control"].mode and len(task["results"]) < task["total"]
                phase = "error" if error else "cancelled" if stopped else "done"
                task.update(finished=monotonic(), phase=phase, error=error)
                lock.notify_all()
            if stopped:
                control = task["control"]
                log.info("Studio task stopped.", mode=control.mode, kind=task["kind"],
                         completed=len(task["results"]), total=task["total"],
                         cancellation_s=round(task["finished"]-control.requested_at, 3))

    def prune():
        now = monotonic()
        done = sorted((t["finished"], k) for k,t in tasks.items() if t["finished"])
        for i, (end, key) in enumerate(done):
            if now-end > 21600 or i < len(done)-32:
                del tasks[key]

    def start(task_id, kind, payload, total):
        # Called with the registry locked, including for older browser tabs.
        task = dict(kind=kind, total=total, started=monotonic(), finished=None, results=[], control=TaskControl(),
                    saving_only=not payload.get("submit_to_comfyui"),
                    phase="preparing", error=None, step=0, steps=0, current=None)
        tasks[task_id] = task
        try:
            Thread(target=worker, args=(task, payload), daemon=True, name="studio-"+task_id[:8]).start()
        except Exception:
            del tasks[task_id]
            raise
        return task

    def active():
        # Allow a fresh page without sessionStorage to reattach. No prompt
        # text or results are included in this discovery response.
        with lock:
            return [dict(id=key, kind=t["kind"], total=t["total"], elapsed=monotonic()-t["started"])
                    for key,t in tasks.items() if not t["finished"]]

    def legacy_results(kind, payload, total):
        # Old POST callers still get their synchronous/streaming response,
        # while closing the connection no longer owns the worker's lifetime.
        with lock:
            prune()
            task = start(uuid4().hex, kind, payload, total)
        delivered = 0
        while True:
            with lock:
                lock.wait_for(lambda: task["finished"] or len(task["results"]) > delivered)
                if delivered == len(task["results"]):
                    if task["error"]:
                        raise RuntimeError(task["error"])
                    if task["phase"] == "cancelled":
                        raise RuntimeError("任务已取消，已完成的结果已保留。")
                    return
                result = task["results"][delivered]
                delivered += 1
            yield result

    @app.post("/api/tasks/<task_id>/cancel")
    def cancel(task_id):
        origin = request.headers.get("Origin")
        if (request.remote_addr not in {"127.0.0.1", "::1"} or
                (origin and origin != request.host_url.rstrip("/")) or
                request.headers.get("Sec-Fetch-Site") not in (None, "same-origin", "none")):
            return jsonify(error="请从本机 Studio 取消任务"), 403
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or set(data) != {"mode"} or data["mode"] not in ("remaining", "all"):
            return jsonify(error="请选择取消后续任务或取消整批"), 400
        with lock:
            task = tasks.get(task_id)
            if not task:
                return jsonify(error="任务不存在或已过期"), 404
            control = task["control"]
            if not task["finished"]:
                if data["mode"] == "remaining" and task["total"] == 1:
                    return jsonify(error="单次生成只能取消当前任务"), 400
                # Multiple tabs may retry or escalate, but cannot undo a full stop.
                if control.mode != "all" and control.mode != data["mode"]:
                    control.requested_at = monotonic()
                    control.mode = data["mode"]
                    control.wake.set()
                    log.info("Studio cancellation requested.", kind=task["kind"], mode=control.mode,
                             completed=len(task["results"]), total=task["total"])
            return jsonify(ok=True, cancel_mode=control.mode,
                           phase=task["phase"] if task["finished"] else "cancelling")

    @app.route("/api/tasks/<task_id>", methods=["GET","POST"])
    def track(task_id):
        if not re.fullmatch(r"[a-f0-9]{32}", task_id):
            return jsonify(error="任务编号无效"), 400
        with lock:
            # Completed results are already in the gallery. Keep a short replay
            # window for tabs which detached while the job was in flight.
            prune()
            task = tasks.get(task_id)
            if request.method == "POST" and task is None:
                payload = request.get_json()
                kind = payload.get("kind")
                if kind not in ("generate", "random"):
                    return jsonify(error="不支持的任务类型"), 400
                try:
                    total = generation_count(kind, payload)
                except ValueError as exc:
                    return jsonify(error=str(exc)), 400
                task = start(task_id, kind, payload, total)
            if task is None:
                return jsonify(error="未找到任务，请查看图库。未重复提交。"), 404
            after = max(0, request.args.get("after", 0, type=int))
            mode = task["control"].mode
            phase = "cancelling" if mode and not task["finished"] else task["phase"]
            body = dict(kind=task["kind"], phase=phase, cancel_mode=mode, saving_only=task["saving_only"],
                        total=task["total"], current=task["current"],
                        step=task["step"], steps=task["steps"], error=task["error"],
                        elapsed=round((task["finished"] or monotonic()) - task["started"], 3),
                        completed=len(task["results"]), results=task["results"][after:])
        return jsonify(body), 200, {"Cache-Control":"no-store"}

    return active, legacy_results
