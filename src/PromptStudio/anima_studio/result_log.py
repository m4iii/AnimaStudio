"""Result references, independent drafts and short-lived failure inputs in the queue DB.
The queue condition serializes SQLite access. Gallery and GPU I/O stay outside it.
"""
import json
import sqlite3
import time
from pathlib import PureWindowsPath
from uuid import uuid4

from .queue_store import encode_payload


SCHEMA = """
CREATE TABLE IF NOT EXISTS result_owners(
 task TEXT PRIMARY KEY, scope TEXT NOT NULL, batch TEXT, label TEXT, parent TEXT);
CREATE INDEX IF NOT EXISTS owner_batch ON result_owners(batch);
CREATE TABLE IF NOT EXISTS outputs(
 seq INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, task TEXT NOT NULL,
 batch TEXT, frame INTEGER NOT NULL, name TEXT, kind TEXT, stats TEXT NOT NULL, created REAL,
 UNIQUE(task,frame));
CREATE INDEX IF NOT EXISTS output_feed ON outputs(scope,seq);
CREATE INDEX IF NOT EXISTS output_batch ON outputs(batch,seq);
CREATE INDEX IF NOT EXISTS output_name ON outputs(name);
CREATE TABLE IF NOT EXISTS failed_inputs(
 task TEXT PRIMARY KEY, kind TEXT, pending INTEGER, data TEXT, reason TEXT, created REAL, retry TEXT);
CREATE TABLE IF NOT EXISTS studio_drafts(
 id TEXT PRIMARY KEY, name TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL);
"""


def install(db):
    db.executescript(SCHEMA)


def owners(db, tasks, batch):
    db.executemany("INSERT OR REPLACE INTO result_owners VALUES(?,?,?,?,?)", [
        (t["id"], t.get("scope", ""), batch, t.get("batch_row", {}).get("name"), t.get("parent"))
        for t in tasks])
    db.executemany("UPDATE failed_inputs SET retry=?,data=NULL WHERE task=?",
                   [(t["id"],t["parent"]) for t in tasks if t.get("parent")])


class ResultLog:
    def __init__(self, lock):
        self.lock = lock
        self.db = sqlite3.connect(":memory:", check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        install(self.db)
        self.latest = {}
        self.on_saved = None

    def attach(self, db):
        self.db.close()
        self.db = db
        self.latest.clear()
        self.trim()

    def trim(self):
        with self.db:
            self.db.execute("DELETE FROM failed_inputs WHERE created<?", (time.time()-7*86400,))
            self.db.execute("""DELETE FROM result_owners WHERE task NOT IN (SELECT id FROM jobs)
                AND task NOT IN (SELECT task FROM outputs) AND task NOT IN (SELECT task FROM failed_inputs)""")

    def owner(self, task):
        row = self.db.execute("SELECT * FROM result_owners WHERE task=?", (task,)).fetchone()
        return dict(row) if row else {}

    def batch_saved(self, batch_id):
        return self.db.execute("SELECT 1 FROM outputs WHERE batch=? LIMIT 1",(batch_id,)).fetchone() is not None

    def sequence(self, scope):
        with self.lock:
            if scope not in self.latest:
                self.latest[scope] = self.db.execute(
                    "SELECT coalesce(max(seq),0) FROM outputs WHERE scope=?", (scope,)).fetchone()[0]
            return self.latest[scope]

    def save(self, task, item, index):
        if not isinstance(item, dict):
            return
        saved = item.get("saved") or {}
        name = PureWindowsPath(saved["dir"]).name if saved.get("dir") else item.get("name")
        images = saved.get("images") or item.get("images") or []
        if images and isinstance(images[0], dict) and images[0].get("asset_path"):
            name = PureWindowsPath(images[0]["asset_path"]).parent.name or name
        if not name:
            return
        scope = task.get("scope", "")
        timing = (item.get("comfyui") or {}).get("timing") or {}
        stats = {"timing":timing, "size":item.get("image_size"), "sampling":item.get("sampling"),
                 "workflow":(item.get("workflow") or {}).get("id"), "reused":bool(saved.get("reused")),
                 "images":len(images), "saving_only":task["saving_only"]}
        frame = item.get("index") or index
        previous = self.sequence(scope)
        with self.db:
            cursor = self.db.execute("""INSERT OR IGNORE INTO outputs
              (scope,task,batch,frame,name,kind,stats,created) VALUES(?,?,?,?,?,?,?,?)""",
              (scope,task["id"],task.get("batch_id"),frame,name,task["kind"],encode_payload(stats),time.time()))
        if cursor.rowcount:
            self.latest[scope] = cursor.lastrowid
            item['studio_seq'] = cursor.lastrowid
            item['studio_prev'] = previous

    def feed(self, *, scope=None, batch=None, after=0, limit=40, newest=False):
        with self.lock:
            where, args = ["o.seq>?"], [after]
            for key,value in (("scope",scope), ("batch",batch)):
                if value is not None:
                    where.append("o."+key+"=?")
                    args.append(value)
            sql = """SELECT o.seq,o.task AS task_id,o.batch AS batch_id,o.frame,o.name,o.kind,
                     o.stats,o.created,r.label,r.parent FROM outputs o
                     JOIN result_owners r ON r.task=o.task WHERE """ + " AND ".join(where)
            sql += (" ORDER BY o.seq DESC" if newest else " ORDER BY o.seq") + " LIMIT ?"
            rows = [dict(r) for r in self.db.execute(sql, [*args,limit+1])]
        items = rows[:limit]
        for row in items:
            row.update(json.loads(row.pop("stats")))
        return dict(items=items,more=len(rows)>limit,after=items[-1]["seq"] if items else after)

    def failure(self, task, reason):
        missing = task["total"] - len(task["results"]) - task.get("previous",0)
        if missing <= 0:
            return
        payload = dict(task["payload"],count=missing)
        # A partially completed random job must not replay the already used first trial.
        if task["kind"]=="random" and task["results"]:
            for k in ("random_preview_edit","random_plan_seed","queue_preview"):
                payload.pop(k,None)
        with self.db:
            self.db.execute("DELETE FROM failed_inputs WHERE created<?",(time.time()-7*86400,))
            self.db.execute("INSERT OR REPLACE INTO failed_inputs VALUES(?,?,?,?,?,?,NULL)",
                (task["id"],task["kind"],missing,encode_payload(payload),reason,time.time()))

    def failed(self, batch_id=None, limit=50):
        with self.lock:
            rows = self.db.execute("""SELECT f.task AS task_id,f.kind,f.pending,f.reason,f.created,f.retry,
                r.batch AS batch_id,r.label FROM failed_inputs f JOIN result_owners r ON f.task=r.task
                WHERE f.created>=? AND (? IS NULL OR r.batch=?) ORDER BY f.created DESC LIMIT ?""",
                (time.time()-7*86400,batch_id,batch_id,limit)).fetchall()
            return [dict(r) for r in rows]

    def by_name(self, name):
        with self.lock:
            row = self.db.execute("""SELECT o.task AS task_id,o.batch AS batch_id,r.label,o.stats
                FROM outputs o JOIN result_owners r ON r.task=o.task
                WHERE o.name=? ORDER BY o.seq LIMIT 1""",(name,)).fetchone()
        return dict(task_id=row["task_id"],batch_id=row["batch_id"],label=row["label"],
                    **json.loads(row["stats"])) if row else {}

    def retry_payloads(self, ids):
        items = []
        for key in ids:
            row = self.db.execute("SELECT * FROM failed_inputs WHERE task=? AND created>=?",
                                  (key,time.time()-7*86400)).fetchone()
            if not row or row["retry"] or not row["data"]:
                raise ValueError("仅能补交近七天未补交的失败项，取消、未确认和已成功的任务不会重跑")
            owner = self.owner(key)
            items.append((owner["scope"], owner["label"] or key[:8],row["kind"],json.loads(row["data"])))
        return items

    def drafts(self):
        with self.lock:
            return [dict(row) for row in self.db.execute("SELECT id,name,revision FROM studio_drafts ORDER BY rowid")]

    def draft(self, key, revision=None):
        with self.lock:
            row = self.db.execute("SELECT * FROM studio_drafts WHERE id=?", (key,)).fetchone()
            if not row:
                raise ValueError("未找到独立工作区")
            if revision is not None and row["revision"]!=revision:
                raise ValueError("工作区已更新，请重新读取")
            return dict(id=key,name=row["name"],revision=row["revision"],state=json.loads(row["data"]))

    def write(self, name, state, key=None, revision=None):
        text = encode_payload(state)
        if not 1<=len(name.strip())<=80 or len(text.encode())>512*1024:
            raise ValueError("工作区名称或内容超限")
        with self.lock, self.db:
            if key:
                self.draft(key,revision)
                self.db.execute("UPDATE studio_drafts SET name=?,data=?,revision=revision+1 WHERE id=?",
                                (name,text,key))
            else:
                key = uuid4().hex
                self.db.execute("INSERT INTO studio_drafts VALUES (?,?,1,?)",(key,name,text))
            return self.draft(key)

    def drop(self, key, revision):
        with self.lock, self.db:
            self.draft(key,revision)
            self.db.execute("DELETE FROM studio_drafts WHERE id=?", (key,))
            return dict(deleted=key)
