"""Local queue journal. All calls are serialized by the Studio queue lock."""
import json
import os
from pathlib import Path
import re
import sqlite3
from time import time
from uuid import uuid4


class QueueStorageError(Exception):
    pass


def encode_payload(payload):
    # Credentials belong to the process or the credential manager, never to a job.
    def check(value):
        if isinstance(value, dict):
            for key, item in value.items():
                normalized = re.sub(r"[^a-z0-9]", "", key.lower())
                if (normalized in {"headers", "authorization", "cookie", "cookies", "credentials"} or
                        normalized.endswith(("apikey", "password", "secret", "token", "privatekey"))):
                    raise ValueError("请勿将密钥或登录凭据放入生成任务")
                check(item)
        elif isinstance(value, list):
            for item in value:
                check(item)
    check(payload)
    return json.dumps(payload, allow_nan=False, separators=(",", ":"))


class QueueStore:
    """The DB owns dispatch rights. A claimed job cannot become pending on its own."""

    def __init__(self, folder, replay_seconds, replay_limit):
        self.folder = Path(folder)
        self.folder.mkdir(parents=True, exist_ok=True)
        self.seconds, self.limit = replay_seconds, replay_limit
        self.db = sqlite3.connect(self.folder / "queue.sqlite3", timeout=1, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        try:
            self.db.execute("PRAGMA locking_mode=EXCLUSIVE")
            self.db.execute("PRAGMA synchronous=FULL")
            self.db.execute("PRAGMA secure_delete=ON")
            if self.db.execute("PRAGMA user_version").fetchone()[0] not in (0, 1):
                raise QueueStorageError("队列格式需要更高版本的 Studio")
            self.db.executescript("""
                BEGIN EXCLUSIVE;
                CREATE TABLE IF NOT EXISTS state(
                    key INTEGER PRIMARY KEY CHECK(key=1), serial INTEGER NOT NULL, mode TEXT NOT NULL);
                INSERT OR IGNORE INTO state VALUES(1, 0, 'running');
                CREATE TABLE IF NOT EXISTS jobs(
                    number INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, kind TEXT NOT NULL,
                    total INTEGER NOT NULL, width INTEGER, height INTEGER, saving_only INTEGER NOT NULL,
                    payload TEXT, phase TEXT NOT NULL, completed INTEGER NOT NULL DEFAULT 0, ended REAL,
                    batch_id TEXT, batch_name TEXT, fingerprint BLOB);
                CREATE INDEX IF NOT EXISTS queue_batch ON jobs(batch_id);
                CREATE TABLE IF NOT EXISTS queue_order(
                    task_id TEXT PRIMARY KEY, position INTEGER NOT NULL);
                PRAGMA user_version=1;
                COMMIT;
            """)
            from .result_log import install
            install(self.db)
        except Exception:
            self.db.close()
            raise

    def close(self):
        self.db.close()

    def _trim(self):
        # Keep the entire receipt while any sibling is waiting. Finished rows
        # contain only the receipt, never the original prompt or generated data.
        cutoff = time() - self.seconds
        # Older clients submit one independent ID per prompt. A bulk removal
        # can exceed the 32 in-memory responses in a fraction of a second.
        self.db.execute("DELETE FROM jobs WHERE batch_id IS NULL AND ended < ?", (cutoff,))
        self.db.execute("""
            DELETE FROM jobs WHERE batch_id IN (
                SELECT batch_id FROM jobs WHERE batch_id IS NOT NULL GROUP BY batch_id
                HAVING COUNT(*)=COUNT(ended) AND MAX(ended) < ?
                UNION ALL SELECT batch_id FROM (
                    SELECT batch_id FROM jobs WHERE batch_id IS NOT NULL GROUP BY batch_id
                    HAVING COUNT(*)=COUNT(ended) ORDER BY MAX(ended) DESC LIMIT -1 OFFSET ?))
        """, (cutoff, self.limit))

    def load(self):
        with self.db:
            self._trim()
            # A shutdown between dispatch and acknowledgement is ambiguous.
            # Never send that request again without an explicit decision.
            self.db.execute("UPDATE jobs SET phase='unconfirmed' WHERE phase='running'")
            self.db.execute("""UPDATE state SET mode=CASE
                WHEN EXISTS(SELECT 1 FROM jobs WHERE phase='unconfirmed') THEN 'paused'
                WHEN mode='restart' THEN 'running' ELSE mode END""")
            serial, mode = self.db.execute("SELECT serial,mode FROM state").fetchone()
            # A newly accepted task has no position yet and follows the saved
            # line, in acceptance order. A claimed job must always stay first.
            rows = self.db.execute("""
                SELECT j.* FROM jobs j LEFT JOIN queue_order q ON q.task_id=j.id
                WHERE j.ended IS NULL OR j.batch_id IS NOT NULL
                ORDER BY j.phase!='unconfirmed', q.position IS NULL, q.position, j.number
            """)
            return serial, mode, list(rows)

    def receipt(self, task_id):
        return self.db.execute("SELECT * FROM jobs WHERE id=? AND ended IS NOT NULL", (task_id,)).fetchone()

    def add(self, tasks, batch_id, fingerprint):
        tasks = list(tasks)
        for t in tasks:
            for key in ("width", "height"):
                value = t[key]
                if value is not None and (type(value) not in (str, int, float) or
                                          type(value) is int and not -(2**63) <= value < 2**63):
                    raise ValueError("图像尺寸类型错误")
        values = [(t["number"], t["id"], t["kind"], t["total"], t["width"], t["height"],
                   int(t["saving_only"]), encode_payload(t["payload"]), batch_id,
                   t.get("batch_row", {}).get("name"), fingerprint) for t in tasks]
        with self.db:
            if batch_id is not None:
                # The dispatcher checked its receipt cache under the queue
                # lock. Do not merge a reused, expired ID with its old rows.
                self.db.execute("DELETE FROM jobs WHERE batch_id=? AND ended IS NOT NULL", (batch_id,))
            self.db.executemany("""INSERT INTO jobs
                (number,id,kind,total,width,height,saving_only,payload,batch_id,batch_name,fingerprint,phase)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,'pending')""", values)
            self.db.execute("UPDATE state SET serial=?", (values[-1][0],))
            from .result_log import owners
            owners(self.db, tasks, batch_id)

    def edit(self, task_id, payload, total):
        self.edit_many([(task_id,payload,total)])

    def edit_many(self, changes):
        with self.db:
            for task_id, payload, total in changes:
                cursor = self.db.execute("""UPDATE jobs SET payload=?, total=?, width=?, height=?, saving_only=?
                    WHERE id=? AND phase='pending' AND ended IS NULL AND completed=0""",
                    (encode_payload(payload), total, payload.get("image_width"), payload.get("image_height"),
                     int(not payload.get("submit_to_comfyui")), task_id))
                if cursor.rowcount != 1:
                    raise QueueStorageError("待修改任务的存储状态已变化")

    def set_mode(self, mode):
        with self.db:
            self.db.execute("UPDATE state SET mode=?", (mode,))

    def reorder(self, ids):
        # One transaction for the whole line. Submission numbers and batch
        # receipts remain stable even after reordering across batches.
        with self.db:
            self.db.execute("DELETE FROM queue_order")
            self.db.executemany("INSERT INTO queue_order(position,task_id) VALUES(?,?)", enumerate(ids))

    def transition(self, task_id, old, new):
        with self.db:
            if self.db.execute("UPDATE jobs SET phase=? WHERE id=? AND phase=? AND ended IS NULL",
                               (new, task_id, old)).rowcount != 1:
                raise QueueStorageError("任务状态已变化，已停止派发")

    def progress(self, task_id, completed):
        with self.db:
            self.db.execute("UPDATE jobs SET completed=? WHERE id=? AND phase='running'", (completed, task_id))

    def finish(self, task_id, phase, completed):
        with self.db:
            if self.db.execute("""UPDATE jobs SET payload=NULL, phase=?, completed=?, ended=?
                    WHERE id=? AND ended IS NULL""", (phase, completed, time(), task_id)).rowcount != 1:
                raise QueueStorageError("任务回执无法确认，已停止派发")
            self.db.execute("DELETE FROM queue_order WHERE task_id=?", (task_id,))
            self._trim()

    def cancel_pending(self, ids):
        # Retain receipts for replay, discarding all waiting payloads in one commit.
        with self.db:
            now = time()
            updated = self.db.executemany(
                """UPDATE jobs SET payload=NULL, phase='cancelled', ended=?
                   WHERE id=? AND phase='pending' AND ended IS NULL""", ((now, key) for key in ids))
            if updated.rowcount != len(ids):
                raise QueueStorageError("排队任务状态已变化，未取消")
            self.db.executemany("DELETE FROM queue_order WHERE task_id=?", ((key,) for key in ids))
            self._trim()

    def export(self):
        # SQLite online backup produces a consistent, standalone file. Never
        # accept a path from HTTP or return queued payloads to the caller.
        directory = self.folder / "exports"
        directory.mkdir(exist_ok=True)
        target = directory / (uuid4().hex + ".sqlite3")
        tmp = target.with_suffix(".tmp")
        try:
            dest = sqlite3.connect(tmp)
            try:
                self.db.backup(dest)
                if dest.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                    raise QueueStorageError("队列备份校验失败")
            finally:
                dest.close()
            os.replace(tmp, target)
        finally:
            tmp.unlink(missing_ok=True)
        return target.name
