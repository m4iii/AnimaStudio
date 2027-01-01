import json
import time
from urllib.parse import urlencode, urlsplit
from uuid import uuid4

import requests

from .tasks import TaskCancelled, TaskProgress
from .performance import NodeTimes


def generation_timing(history, elapsed=None):
    """ComfyUI stamps events in milliseconds. Client elapsed includes polling."""
    timing = {}
    if elapsed is not None:
        timing["elapsed_s"] = round(elapsed, 3)
    events = {}
    for kind, details in history.get("status", {}).get("messages", []):
        stamp = details.get("timestamp") if isinstance(details, dict) else None
        if isinstance(stamp, int) and stamp > 0:
            events[kind] = stamp
    start, finish = events.get("execution_start"), events.get("execution_success")
    if start and finish and finish >= start:
        timing["execution_s"] = (finish-start) / 1000
        payload = history.get("prompt") or []
        if len(payload)>3 and isinstance(payload[3], dict):
            created = payload[3].get("create_time")
            if isinstance(created, int) and 0 < created <= start:
                timing["queue_s"] = (start-created) / 1000
    return timing


def comfyui_base_url(config):
    endpoint = (config.get("comfyui") or {}).get("base_url")
    return (endpoint or "http://127.0.0.1:8188").rstrip("/")


def image_parameters(image):
    """Keep the local preview URL and ComfyUI's /view parameters in sync."""
    return dict(filename=image.get("filename", ""), type=image.get("type", "output"),
                subfolder=image.get("subfolder", ""))


class ComfyUIClient:
    """Submit each graph once and observe its completion by prompt ID."""

    def __init__(self, config, log):
        self.config, self.log = config, log

    def status(self):
        url = self._base_url()
        result = {"base_url": url, "ok": False}
        try:
            result["ok"] = requests.get(url + "/system_stats", timeout=3).ok
        except requests.RequestException as error:
            result["error"] = str(error)
        return result

    def generate(self, workflow, report=None):
        ticket = self.submit(workflow, report) if report else self.submit(workflow, tracked=False)
        return self.collect(ticket, report)

    def submit(self, workflow, report=None, *, tracked=True):
        """Queue once, independently of how long earlier prompts take."""
        control = report.control if isinstance(report, TaskProgress) else None
        if control:
            control.check()
        comfy_config = self.config.get("comfyui", {})
        base_url = self._base_url()
        payload = {
            "prompt": workflow,
            "client_id": uuid4().hex if tracked else comfy_config.get("client_id", "anima-ui"),
        }
        if control:
            payload["extra_data"] = {"anima_studio_step_boundary": True}

        self.log.info("Submitting workflow to ComfyUI.", url=f"{base_url}/prompt")
        started = time.monotonic()
        response = requests.post(f"{base_url}/prompt", json=payload, timeout=30)
        if not response.ok:
            raise RuntimeError(f"ComfyUI 拒绝工作流：{response.text[:900]}")
        response.raise_for_status()
        prompt_id = response.json().get("prompt_id")
        if not isinstance(prompt_id, str) or not prompt_id.strip():
            raise ValueError("ComfyUI did not return prompt_id.")
        if control:
            # Record even an acknowledgement that raced a cancellation request.
            control.prompt_ids.add(prompt_id)
            control.node_times[prompt_id] = NodeTimes(workflow)
        self.log.info("ComfyUI prompt submitted.", prompt_id=prompt_id)
        return prompt_id, payload["client_id"], started

    def collect(self, ticket, report=None):
        prompt_id, client_id, started = ticket
        control = report.control if isinstance(report, TaskProgress) else None
        settings = self.config.get("comfyui") or {}
        base_url = self._base_url()
        timeout = float(settings.get("timeout_seconds", 300))
        interval = float(settings.get("poll_interval_seconds", 1))
        try:
            if report:
                report("queued")
                history = self._wait_for_history(base_url, prompt_id, timeout, interval, report, client_id)
            else:
                history = self._wait_for_history(base_url, prompt_id, timeout, interval)
        finally:
            if control:
                control.prompt_ids.discard(prompt_id)
                observed = control.node_times.pop(prompt_id, None)
        if history.get("status", {}).get("status_str") == "error":
            for kind, details in reversed(history["status"].get("messages", [])):
                if kind == "execution_interrupted" and control and control.mode:
                    raise TaskCancelled()
                if kind == "execution_error":
                    raise RuntimeError(f'{details.get("node_type")}: {details.get("exception_message")}')
            if control and prompt_id in control.interrupted:
                raise TaskCancelled()
            raise RuntimeError(f"ComfyUI 运行失败或中断：{prompt_id}")
        images = self._extract_images(history)
        if not images:
            if control and prompt_id in control.interrupted:
                raise TaskCancelled()
            raise RuntimeError(f"ComfyUI 没有返回图片：{prompt_id}")
        timing = generation_timing(history, time.monotonic()-started)
        if control and observed and observed.times:
            timing["stages_s"] = observed.times
        if control and observed:
            cached=[n for event,d in history.get("status",{}).get("messages",[])
                    if event=="execution_cached" and isinstance(d,dict) for n in (d.get("nodes") or [])]
            if any(observed.nodes.get(str(n))=="sampling" for n in cached):
                timing["cached_sampler"]=True
        if control and control.adaptive:
            timing["dispatch_window"] = control.window
            timing["hardware_before"] = control.last_sample
        self.log.info("ComfyUI generation finished.", prompt_id=prompt_id, image_count=len(images), timing=timing)
        return {"submitted": True, "prompt_id": prompt_id, "images": images, "timing": timing}

    def _stop_prompts(self, base_url, control):
        # ComfyUI's delete operation only affects pending entries. Check for
        # a transition to running after deletion, before issuing any interrupt.
        owned = control.prompt_ids
        if not owned or (control.pruned and control.mode == "remaining"):
            return
        if not control.pruned:
            response = requests.post(f"{base_url}/queue", json={"delete": sorted(owned)}, timeout=5)
            response.raise_for_status()
        response = requests.get(f"{base_url}/queue", timeout=5)
        response.raise_for_status()
        queue = response.json()
        running = owned.intersection(row[1] for row in queue["queue_running"])
        pending = owned.intersection(row[1] for row in queue["queue_pending"])
        control.pruned = not pending
        control.detached.update(owned - running - pending)
        if control.mode == "all":
            for target in running - control.interrupted:
                # This installation supports prompt_id. Never send a global interrupt.
                response = requests.post(f"{base_url}/interrupt", json={"prompt_id": target}, timeout=5)
                response.raise_for_status()
                control.interrupted.add(target)
                self.log.info("ComfyUI interrupt acknowledged.", prompt_id=target)

    def _wait_for_history(self, base_url, prompt_id, timeout, interval, report=None, client_id=None):
        # Only history determines completion. A missing progress channel must
        # never restart a prompt or lose a finished job.
        deadline = time.monotonic() + timeout
        ws = None
        control = report.control if isinstance(report, TaskProgress) else None
        if report and not (control and control.mode) and urlsplit(base_url).hostname in ("localhost", "127.0.0.1"):
            try:
                from websocket import create_connection
                url = base_url.replace("http://", "ws://").replace("https://", "wss://")
                ws = create_connection(url + "/ws?clientId=" + client_id, timeout=2,
                                       suppress_origin=True, http_no_proxy=["localhost", "127.0.0.1"])
            except Exception:
                report("waiting")
        try:
            while time.monotonic() < deadline:
                if control and control.mode and prompt_id not in control.detached:
                    self._stop_prompts(base_url, control)
                response = requests.get(f"{base_url}/history/{prompt_id}", timeout=30)
                response.raise_for_status()
                data = response.json()
                if prompt_id in data:
                    return data[prompt_id]
                if control and prompt_id in control.detached:
                    # Removed queue entries have no history. A completed entry
                    # crossing the stop boundary has already been returned above.
                    raise TaskCancelled()
                delay = min(interval, 0.15) if control and control.mode == "all" else interval
                if not ws:
                    if control:
                        control.wake.wait(delay)
                        control.wake.clear()
                    else:
                        time.sleep(delay)
                    continue
                from websocket import WebSocketTimeoutException
                until = time.monotonic() + delay
                try:
                    while time.monotonic() < until:
                        if control and control.wake.is_set():
                            control.wake.clear()
                            break
                        remaining = max(0.01, until-time.monotonic())
                        ws.settimeout(min(0.15, remaining) if control else remaining)
                        try:
                            msg = ws.recv()
                        except WebSocketTimeoutException:
                            continue
                        if not msg:
                            raise ConnectionError("Progress channel closed")
                        if not isinstance(msg, str):
                            continue
                        event = json.loads(msg)
                        info = event.get("data") or {}
                        if info.get("prompt_id") != prompt_id:
                            continue
                        if control and event.get("type")=="executing" and "node" in info:
                            observed=control.node_times.get(prompt_id)
                            if observed:
                                observed.enter(info["node"],time.monotonic())
                        # ComfyUI sends the null-node event after task_done has
                        # written history. Wake this ticket immediately, but let
                        # the normal history lookup validate the actual result.
                        if event.get("type") == "executing" and "node" in info and info["node"] is None:
                            break
                        if event.get("type") == "progress":
                            report("running", info["value"], info["max"])
                        elif event.get("type") in ("execution_start", "executing"):
                            report("running")
                except Exception:
                    ws.shutdown()
                    ws = None
                    report("waiting")
            raise TimeoutError(f"Timed out waiting for ComfyUI prompt_id {prompt_id}.")
        finally:
            if ws:
                ws.shutdown()

    @staticmethod
    def _extract_images(history):
        def with_preview(entry):
            query = urlencode(image_parameters(entry))
            return dict(entry, url="/api/comfy-image?" + query)

        outputs = history.get("outputs") or {}
        return [with_preview(entry)
                for node in outputs.values() if isinstance(node, dict)
                for entry in node.get("images") or () if isinstance(entry, dict)]

    def _base_url(self):
        return comfyui_base_url(self.config)
