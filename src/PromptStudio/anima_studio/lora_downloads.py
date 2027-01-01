"""Studio's local LoRA download history. Workers alone receive credentials."""
import json
import os
import threading
from time import time
from uuid import uuid4


ACTIVE = frozenset(("pending", "downloading", "cancelling"))
FINISHED = frozenset(("completed", "failed", "cancelled"))
PUBLIC_FIELDS = frozenset((
    "id", "key", "name", "status", "total", "received", "speed", "stage", "used_auth",
    "filename", "error", "reason", "created_at", "completed_at", "failed_at", "cancelled_at",
))


def _end_time(row):
    for field in ("completed_at", "failed_at", "cancelled_at", "created_at"):
        if isinstance(row.get(field), (float, int)) and row[field] > 0:
            return row[field]
    return 0


class DownloadHistory:
    """Atomic v1 snapshots on admission, cancellation and completion, never on byte progress."""
    def __init__(self, path):
        self.path = path
        self._lock = threading.Lock()
        self._rows = {}
        self._stops = {}
        self._expires = float("inf")
        self._restore()

    def _restore(self):
        if not self.path.exists():
            return
        try:
            record = json.loads(self.path.read_bytes())
            if not isinstance(record, dict) or not isinstance(record.get("jobs"), dict):
                raise ValueError
        except ValueError:
            # Preserve an unreadable history for recovery before accepting new jobs.
            self.path.rename(self.path.with_suffix(f".{uuid4().hex}.invalid"))
            return
        if record.get("version", 1) != 1:
            raise ValueError("下载记录版本较新，已保留原文件。")
        now = int(time())
        for jid, raw in record["jobs"].items():
            if not isinstance(raw, dict) or not isinstance(raw.get("key"), str):
                continue
            # Discard old retry_payload and any opaque/nested fields.
            row = {k: v for k, v in raw.items() if k in PUBLIC_FIELDS and isinstance(v, (str, int, float))}
            row["id"] = jid
            if row.get("status") == "cancelling":
                row.update(status="cancelled", cancelled_at=now, error="已取消", speed=0)
            elif row.get("status") in ACTIVE:
                row.update(status="failed", failed_at=now, error="Studio 重启，下载中断。请重试。", speed=0)
            if row.get("status") in FINISHED and _end_time(row):
                self._rows[jid] = row
        self._trim(now)
        if self._rows != record["jobs"]:
            self._save()

    def _trim(self, now):
        history = [(jid, _end_time(row)) for jid, row in self._rows.items() if row["status"] in FINISHED]
        self._expires = float("inf")
        for rank, (jid, ended) in enumerate(sorted(reversed(history), key=lambda x: -x[1])):
            if rank >= 100 or ended + 86400 <= now:
                del self._rows[jid]
            else:
                self._expires = min(self._expires, ended + 86400)

    def _save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(f".{uuid4().hex}.tmp")
        try:
            with tmp.open("x", encoding="utf-8") as file:
                json.dump({"version": 1, "jobs": self._rows}, file, ensure_ascii=False, separators=(",", ":"))
            os.replace(tmp, self.path)
        finally:
            tmp.unlink(missing_ok=True)

    def snapshot(self, jid=None):
        with self._lock:
            if time() >= self._expires:
                self._trim(time())
                self._save()
            if jid is not None:
                return self._rows.get(jid, {"status": "not_found"}).copy()
            return {key: row.copy() for key, row in self._rows.items()}

    def active(self, key):
        with self._lock:
            return any(row["key"] == key and row["status"] in ACTIVE for row in self._rows.values())

    def enqueue(self, item, authorized):
        with self._lock:
            live = [r for r in self._rows.values() if r["status"] in ACTIVE]
            for row in live:
                if row["key"] == item["key"]:
                    return row.copy(), False
            if len(live) >= 6:
                raise ValueError("已有 6 项任务，请等待或取消部分任务。")
            jid = uuid4().hex
            row = dict(id=jid, key=item["key"], name=item["name"], total=item["size"],
                       status="pending", stage="等待直连", received=0, speed=0,
                       created_at=int(time()), used_auth=bool(authorized))
            previous = self._rows
            self._rows = {i: r for i, r in previous.items()
                          if r["key"] != item["key"] or r["status"] != "failed"}
            self._rows[jid] = row
            try:
                self._save()
            except OSError:
                self._rows = previous
                raise ValueError("无法保存下载记录，请检查磁盘空间和目录权限。") from None
            return row.copy(), True

    def claim(self, jid):
        with self._lock:
            row = self._rows.get(jid)
            if not row or row["status"] != "pending":
                return None
            row.update(status="downloading", stage="检查本地文件")
            self._stops[jid] = threading.Event()
            return self._stops[jid]

    def progress(self, jid, stage, *, received=None, total=None, speed=0):
        with self._lock:
            row = self._rows.get(jid)
            if row and row["status"] == "downloading":
                row.update(stage=stage, speed=speed)
                if received is not None:
                    row.update(received=received, total=total)

    def request_cancel(self, jid):
        with self._lock:
            row = self._rows.get(jid)
            if not row or row["status"] not in ACTIVE:
                return None
            if row["status"] == "pending":
                self._complete(row, "cancelled", error="已取消")
            elif row["status"] == "downloading":
                self._stops[jid].set()
                row.update(status="cancelling", stage="正在取消", speed=0)
                self._save()
            return row.copy()

    def _complete(self, row, status, **fields):
        now = int(time())
        self._stops.pop(row["id"], None)
        row.update(fields, status=status, speed=0)
        row[status + "_at"] = now
        self._trim(now)
        self._save()

    def finish(self, jid, *, filename=None, error="", reason=""):
        with self._lock:
            row = self._rows.get(jid)
            if not row or row["status"] not in ACTIVE:
                return
            if filename is not None:
                self._complete(row, "completed", filename=filename, received=row["total"], stage="已就绪")
            elif row["status"] == "cancelling":
                self._complete(row, "cancelled", error="已取消")
            else:
                self._complete(row, "failed", error=error, reason=reason)

    def dismiss(self, ids, failed_only=False):
        with self._lock:
            eligible = {"failed"} if failed_only else FINISHED
            remove = {i for i in ids if self._rows.get(i, {}).get("status") in eligible}
            if remove:
                for jid in remove:
                    del self._rows[jid]
                self._save()
            return len(remove)
