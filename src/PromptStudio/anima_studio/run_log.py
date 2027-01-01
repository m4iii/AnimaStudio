from collections import deque
from datetime import datetime, timezone
import json
from threading import Lock
import traceback


class RunLog:
    """Keep recent events in memory and append completed timings to disk."""

    def __init__(self, max_items=300, timing_log=None):
        self._items = deque((), maxlen=max_items)
        self._timing_log = timing_log
        self._lock = Lock()
        self.timings = {}
        if timing_log and timing_log.is_file():
            with timing_log.open(encoding="utf8", errors="replace") as f:
                for line in f:
                    try:
                        entry = json.loads(line)
                        details = entry["details"]
                        self.timings[details["prompt_id"]] = details["timing"]
                        self._items.appendleft(entry)
                    except (ValueError, KeyError, TypeError):
                        continue

    def add(self, level, message, **details):
        entry = dict(
            time=datetime.now(tz=timezone.utc).isoformat(),
            message=message,
            level=level,
            details=details,
        )
        with self._lock:
            self._items.appendleft(entry)
            if details.get("timing") and details.get("prompt_id"):
                self.timings[details["prompt_id"]] = details["timing"]
                if self._timing_log:
                    try:
                        with self._timing_log.open("a", encoding="utf8") as f:
                            f.write(json.dumps(entry, ensure_ascii=False)+"\n")
                    except OSError:
                        # A read-only log folder must not prevent saving the image.
                        pass
        return entry

    def info(self, message, **details):
        return self.add(level="info", message=message, **details)

    def error(self, message, exc=None, **details):
        if exc is not None:
            details.update(error=str(exc), traceback="".join(traceback.format_exception(exc)))
        return self.add(level="error", message=message, **details)

    def list(self, limit=100):
        with self._lock:
            return list(self._items)[:limit]
