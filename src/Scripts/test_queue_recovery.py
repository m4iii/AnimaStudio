"""Exercise the real queue and local journal with a fake generator and temporary files."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Event
from time import monotonic, sleep
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from flask import Flask

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "PromptStudio"))
from anima_studio.tasks import register_tasks, StudioError
from anima_studio.queue_store import QueueStore


def job(text, **changes):
    params = dict(kind="generate", count=1, submit_to_comfyui=True,
                  image_width=1024, image_height=1792, steps=27, cfg=4.5,
                  workflow_id="custom", seed=str(2**64-1), raw_prefix="clean",
                  negative_prompt="blurry", final_prompt="clean, "+text,
                  tags=[dict(raw=text, name=text, type="tag", extra={"label":"原始标签"})],
                  loras=[dict(name="a.safetensors", enabled=True, strength_model=.8),
                         dict(name="b.safetensors", enabled=False, strength_model=-.3)])
    params.update(changes)
    return params


class Recovery(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory(prefix="test-recovery-", dir=Path(__file__).resolve().parents[1]/"Runtime")
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        self.started, self.release = Event(), Event()
        self.seen = []
        self.app = None
        self.open()
        self.addCleanup(self.close)

    def execute(self, kind, payload, count, report):
        self.seen.append((kind, payload, count))
        report("running", 1, 20)
        self.started.set()
        if not self.release.wait(6):
            raise RuntimeError("test generator timeout")
        for index in range(count):
            report.control.check()
            yield dict(index=index)

    def open(self, folder=None):
        app = Flask(__name__)
        app.testing = True
        register_tasks(app, self.execute, Mock())
        queue = app.extensions["studio_queue"]
        queue.open_store(folder or self.dir)
        self.app, self.client, self.q = app, app.test_client(), queue

    def close(self):
        self.release.set()
        if self.app:
            self.wait(lambda: not self.q.status()["current_id"])
            self.q.close_store()
            self.app = None

    def wait(self, predicate):
        deadline = monotonic() + 6
        while monotonic() < deadline:
            if predicate():
                return
            sleep(.005)
        self.fail("timed out waiting for the test queue")

    def add(self, payload, key=None):
        key = key or uuid4().hex
        reply = self.client.post("/api/tasks/"+key, json=payload)
        self.assertEqual(reply.status_code, 200, reply.json)
        return key

    def edit(self, key, version, changes, status=200):
        reply = self.client.patch("/api/tasks/" + key, headers={"X-Anima-Studio":"queue"},
                                  json={"edit_id":version, "changes":changes})
        self.assertEqual(reply.status_code, status, reply.json)
        return reply.json

    def test_edit_in_place_receipt_reload_and_dispatch(self):
        self.q.control("pause")
        first = self.add(job("early"))
        batch = uuid4().hex
        items = [("rain", job("rain")), ("sun", job("sun"))]
        key = self.q.batch(batch, b"same", items)[0]["tasks"][0]["id"]
        old = self.q.inspect(key)
        patch = dict(count=2, image_width=768, image_height=1056, seed="18446744073709551614",
                     cfg=3.2, steps=33, final_prompt="clean, blue sky", negative_prompt=None)
        saved = self.edit(key, old["edit_id"], patch)
        self.assertEqual([saved["id"],saved["number"],saved["total"],saved["width"],saved["height"]],
                         [key,old["number"],2,768,1056])
        self.assertNotEqual(saved["edit_id"], old["edit_id"])
        params = saved["parameters"]
        self.assertNotIn("negative_prompt",params)
        self.assertEqual([tag["raw"] for tag in params["tags"]],["blue sky"])
        self.assertEqual(params["loras"], job("sky")["loras"])
        self.assertNotIn("parameters",self.q.active()[1])
        self.edit(key,old["edit_id"],dict(steps=99),409)
        self.assertEqual(self.q.batch(batch,b"same",items)[0]["image_count"],3)
        self.close()
        self.open()
        self.assertEqual(self.q.active()[0]["id"], first)
        self.assertEqual(self.q.inspect(key,include_parameters=True)["parameters"],params)
        self.assertEqual(self.q.batch(batch)[0]["tasks"][0]["count"],2)
        self.release.set()
        self.q.control("resume")
        self.wait(lambda: not self.q.active())
        self.assertEqual(self.seen, [("generate", job("early"), 1), ("generate", params, 2), ("generate", job("sun"), 1)])

    def test_edit_guards_and_random_trial(self):
        key = self.add(job("in progress"))
        self.assertTrue(self.started.wait(3))
        self.edit(key,self.q.inspect(key)["edit_id"],dict(cfg=1),409)
        params=job("night", kind="random", base_prompt="night", random_plan_seed="0"*24,
                   random_preview_edit={"original":"night","removed":[1]}, queue_preview="night, rain")
        item=self.add(params)
        version=self.q.inspect(item)["edit_id"]
        self.assertEqual(self.client.patch("/api/tasks/"+item, json={}).status_code,403)
        for changes in ({"steps":0}, {"count":0}, {"seed":str(2**64)}, {"use_llm":True}, {"api_key":"secret"},
                        {"loras":[{"name":"a","strength_model":11}]}, {"kind":"generate"}, {"cfg":None}):
            self.edit(item,version,changes,400)
        self.assertEqual(self.q.inspect(item,include_parameters=True)["parameters"],params)
        same=self.edit(item,version,dict(seed="0",steps=30))
        self.assertEqual(same["parameters"]["queue_preview"],"night, rain")
        newer=self.edit(item,same["edit_id"],dict(random_extra="morning", negative_prompt=""))
        self.assertEqual(newer["parameters"]["negative_prompt"],"")
        for key in ("random_preview_edit","queue_preview","random_plan_seed"):
            self.assertNotIn(key,newer["parameters"])
        self.q.cancel(item,"pending")
        self.edit(item,newer["edit_id"],dict(steps=2),409)

    def test_remove_trial_words_twice_keeps_original_indices(self):
        self.q.control("pause")
        preview = "lake,\n (sky, sun:1.2), fog，fog, aerial\\,view"
        item = self.add(job("lake",kind="random",base_prompt="lake",random_plan_seed="a"*24,queue_preview=preview))
        version = self.q.inspect(item)["edit_id"]
        for indices in [[], [False], [2, 2], [-1], [5], [0, 1, 2, 3, 4]]:
            self.edit(item,version,dict(preview_remove=indices),400)
        self.edit(item,version,dict(preview_remove=[0],random_extra="cloud"),400)
        first = self.edit(item,version,dict(preview_remove=[2],steps=31))
        self.assertEqual(first["parameters"]["queue_preview"],"lake,\n (sky, sun:1.2)，fog, aerial\\,view")
        second = self.edit(item,first["edit_id"],dict(preview_remove=[2,0]))
        params = second["parameters"]
        self.assertEqual(params["random_preview_edit"],{"original":preview, "removed":[0,2,3]})
        self.assertEqual(params["queue_preview"],"(sky, sun:1.2), aerial\\,view")
        self.assertNotIn("preview_remove",params)
        self.assertEqual((params["steps"],params["base_prompt"]),(31,"lake"))

    def test_failed_edit_never_replaces_original(self):
        self.q.control("pause")
        key=self.add(job("first"))
        with patch.object(QueueStore,"edit",side_effect=sqlite3.OperationalError("test")):
            self.edit(key,self.q.inspect(key)["edit_id"],dict(steps=45),503)
        self.assertEqual(self.q.inspect(key,include_parameters=True)["parameters"],job("first"))
        self.close()
        self.open()
        self.assertEqual(self.q.inspect(key,include_parameters=True)["parameters"],job("first"))

    def test_restart_during_web_job_preserves_whole_batch_and_random_payload(self):
        current = self.add(job("tree"))
        self.assertTrue(self.started.wait(3))
        spec = [(str(n), job("river "+str(n))) for n in range(40)]
        batch = uuid4().hex
        receipt, created = self.q.batch(batch, b"fingerprint", spec)
        self.assertTrue(created)
        original = [t["id"] for t in receipt["tasks"]]
        random = job("fields", kind="random", count=3, random_plan_seed="987654321",
                     action_parts=["upper"], clothing_parts=["shoes"], outfit={"feet":"boots"},
                     random_preview_edit={"add":["sky"]}, random_extra="morning")
        last = self.add(random)
        full = self.client.get("/api/tasks/queue?parameters=1", headers={"X-Anima-Studio":"queue"}).json
        self.assertEqual([row["parameters"] for row in full["items"]],
                         [job("tree")] + [p for _,p in spec] + [random])
        self.assertNotIn("parameters", self.q.status()["items"][0])
        state = self.q.control("prepare_restart")
        self.assertFalse(state["ready_for_restart"])
        self.assertEqual(state["current_id"], current)
        self.assertEqual(self.client.post("/api/tasks/"+uuid4().hex, json=job("extra")).status_code, 409)
        self.assertFalse(self.q.batch(batch, b"fingerprint", spec)[1])
        self.assertEqual(self.q.cancel(original[5], "pending")["phase"], "cancelled")
        self.release.set()
        self.wait(lambda: self.q.status()["ready_for_restart"])
        self.assertEqual(len(self.seen), 1)
        before = self.q.active()
        self.close()
        self.release.clear()
        self.started.clear()
        self.open()
        self.assertTrue(self.started.wait(3))
        identity = lambda jobs: [(t["id"], t["number"], t["kind"], t["total"]) for t in jobs]
        self.assertEqual(identity(self.q.active()), identity(before))
        self.assertEqual(self.q.inspect(current)["phase"], "done")
        self.assertEqual(self.q.inspect(original[5])["phase"], "cancelled")
        self.assertEqual(self.q.batch(batch)[0]["remaining"], 39)
        self.assertFalse(self.q.batch(batch, b"fingerprint", spec)[1])
        with self.assertRaises(StudioError):
            self.q.batch(batch, b"changed", spec)
        self.release.set()
        self.wait(lambda: not self.q.active())
        self.assertEqual(self.seen, [("generate",job("tree"),1)] +
                         [("generate", p, 1) for i, (_, p) in enumerate(spec) if i != 5] +
                         [("random", random, 3)])
        self.close()
        self.open()
        self.assertEqual(self.q.inspect(last)["completed"], 3)
        self.assertEqual(self.q.batch(batch)[0]["completed"], 39)
        self.assertEqual(self.q.batch(batch)[0]["tasks"][5]["phase"], "cancelled")
        self.assertFalse(self.q.batch(batch, b"fingerprint", spec)[1])
        self.add(random, last)
        self.assertFalse(self.q.active())
        self.assertEqual(self.q.inspect(self.add(job("end")))["number"], 43)
        self.wait(lambda: not self.q.active())
        self.assertEqual(len(self.seen), 42)

    def move(self, source, target, position="before", status=200):
        response = self.client.post("/api/tasks/queue", headers={"X-Anima-Studio":"queue"},
                                    json=dict(action="move", task_id=source, target_id=target, position=position))
        self.assertEqual(response.status_code, status, response.json)
        return response.json

    def test_move_across_batches_restart_append_and_dispatch_in_new_order(self):
        current = self.add(job("current"))
        self.assertTrue(self.started.wait(3))
        batch = uuid4().hex
        spec = [(str(n), job("river "+str(n))) for n in range(42)]
        initial, _ = self.q.batch(batch, b"same", spec)
        keys = [t["id"] for t in initial["tasks"]]
        last = self.add(job("cloud", count=2))
        moved = self.move(last, keys[0])
        self.assertEqual(moved["current_id"], current)
        self.assertEqual([row["id"] for row in moved["items"]], [current, last, *keys])
        self.assertNotIn("parameters", moved["items"][1])
        self.move(keys[0], keys[-1], "after")
        self.move(keys[0], keys[-1], "after")  # replaying the same drop is a no-op
        self.q.cancel(keys[1], "pending")
        extra = self.add(job("late arrival"))
        self.assertEqual([t["id"] for t in self.q.inspect(current, include_queue=True)["queue"]],
                         [current, last, *keys[2:], keys[0], extra])
        self.q.control("prepare_restart")
        self.move(last, extra, status=409)
        self.release.set()
        self.wait(lambda: self.q.status()["ready_for_restart"])
        self.close()
        self.open()
        self.wait(lambda: not self.q.active())
        self.assertEqual([t[1]["final_prompt"] for t in self.seen],
                         ["clean, current", "clean, cloud", *["clean, river "+str(i) for i in range(2,42)],
                          "clean, river 0", "clean, late arrival"])
        self.assertEqual(self.seen[1][2], 2)
        receipt, created = self.q.batch(batch, b"same", spec)
        self.assertFalse(created)
        self.assertEqual([t["id"] for t in receipt["tasks"]], keys)
        self.assertEqual([t["number"] for t in receipt["tasks"]], list(range(2,44)))

    def test_move_rejects_claimed_cancelled_and_invalid_targets(self):
        self.q.control("pause")
        a, b, c = [self.add(job(k)) for k in "abc"]
        self.move(b, a)
        self.q.control("resume")
        self.assertTrue(self.started.wait(3))
        self.assertEqual(self.q.status()["current_id"], b)
        self.move(b, c, status=409)
        self.move(c, b, status=409)
        self.move(a, a, status=400)
        self.move(a, c, "unknown", status=400)
        self.move([], c, status=400)
        self.q.cancel(a, "pending")
        self.move(c, a, status=409)
        self.assertEqual([t["id"] for t in self.q.active()], [b,c])

    def cancel_group(self, pending, current=None, status=200):
        reply = self.client.post("/api/tasks/queue", headers={"X-Anima-Studio":"queue"},
                                 json={"action":"cancel", "pending_ids":pending, "current_id":current})
        self.assertEqual(reply.status_code, status, reply.json)
        return reply.json

    def test_cancel_waiting_only_keeps_current_and_later_additions(self):
        current = self.add(job("first", count=2))
        self.assertTrue(self.started.wait(3))
        batch = uuid4().hex
        receipt, _ = self.q.batch(batch, b"fp", [(str(n), job(str(n))) for n in range(23)])
        ids = [row["id"] for row in receipt["tasks"]]
        late = self.add(job("added while confirming"))
        state = self.cancel_group(ids)
        self.assertEqual([row["id"] for row in state["items"]], [current,late])
        self.assertIsNone(state["items"][0]["cancel_mode"])
        self.assertEqual(self.q.batch(batch)[0]["remaining"], 0)
        self.release.set()
        self.wait(lambda:not self.q.active())
        self.assertEqual(self.q.inspect(current)["completed"], 2)
        self.assertEqual(self.q.inspect(late)["phase"], "done")
        self.assertEqual(len(self.seen), 2)
        self.close()
        self.open()
        self.assertFalse(self.q.active())
        for key in ids:
            self.assertEqual(self.q.inspect(key)["phase"], "cancelled")

    def test_stop_all_checks_snapshot_before_interrupting_current(self):
        current = self.add(job("first"))
        self.assertTrue(self.started.wait(3))
        a,b = [self.add(job(k)) for k in "ab"]
        body = {"action":"cancel", "pending_ids":[a,b], "current_id":current}
        self.assertEqual(self.client.post("/api/tasks/queue", json=body).status_code, 403)
        self.assertEqual(self.client.post("/api/tasks/queue", json=body, headers={
            "X-Anima-Studio":"queue","Origin":"https://outside.invalid"}).status_code, 403)
        self.cancel_group([a, a], current, 400)
        self.cancel_group([a, current], None, 409)
        self.cancel_group([a, uuid4().hex], current, 409)
        self.cancel_group([a,b], uuid4().hex, 409)
        self.assertEqual([row["id"] for row in self.q.active()], [current,a,b])
        self.assertIsNone(self.q.inspect(current)["cancel_mode"])
        state = self.cancel_group([a,b],current)
        self.assertEqual([row["id"] for row in state["items"]], [current])
        self.assertEqual(state["items"][0]["cancel_mode"], "all")
        self.release.set()
        self.wait(lambda:not self.q.active())
        self.assertEqual(len(self.seen), 1)
        for key in (current,a,b):
            self.assertEqual(self.q.inspect(key)["phase"], "cancelled")

    def test_failed_group_cancel_keeps_the_whole_queue(self):
        self.q.control("pause")
        ids = [self.add(job(k)) for k in "abc"]
        with patch.object(QueueStore, "_trim", side_effect=sqlite3.OperationalError("disk full")):
            self.cancel_group(ids, status=503)
        self.assertEqual([row["id"] for row in self.q.active()], ids)
        self.close()
        self.open()
        self.assertEqual([row["id"] for row in self.q.active()], ids)
        self.assertFalse(self.seen)

    def test_failed_move_does_not_publish_or_persist_a_new_order(self):
        self.q.control("pause")
        a, b = [self.add(job(k)) for k in "ab"]
        with patch.object(QueueStore, "reorder", side_effect=sqlite3.OperationalError("disk full")):
            self.move(b, a, status=503)
        self.assertEqual([t["id"] for t in self.q.active()], [a,b])
        self.close()
        self.open()
        self.assertEqual([t["id"] for t in self.q.active()], [a,b])

    def test_export_is_local_and_pause_survives_restart(self):
        url = "/api/tasks/queue"
        hdr = {"X-Anima-Studio":"queue"}
        self.assertEqual(self.client.get(url).status_code, 403)
        self.assertEqual(self.client.post(url, headers={**hdr,"Origin":"https://invalid.example"},
                                          json={"action":"pause"}).status_code, 403)
        self.assertEqual(self.client.post(url, headers=hdr, json={"action":"export","path":"anything"}).status_code, 400)
        self.assertEqual(self.client.post(url, headers=hdr, json={"action":"pause"}).json["mode"], "paused")
        payload = job("private prompt", seed=None)
        key = self.add(payload)
        route = "/api/tasks/"+key
        self.assertNotIn("parameters", self.client.get(route).json)
        self.assertEqual(self.client.get(route+"?parameters=1").status_code, 403)
        self.assertEqual(self.client.get(route+"?parameters=1", headers=hdr).json["parameters"], payload)
        response = self.client.post(url, headers=hdr, json={"action":"export"})
        self.assertEqual(response.status_code, 200)
        self.assertNotIn(b"private prompt", response.data)
        self.assertNotIn(b"private prompt", self.client.get(url,headers=hdr).data)
        backup = self.dir/"exports"/response.json["backup"]
        db = sqlite3.connect(backup)
        try:
            self.assertEqual(json.loads(db.execute("SELECT payload FROM jobs").fetchone()[0]), payload)
        finally:
            db.close()
        self.close()
        self.open()
        self.assertFalse(self.seen)
        self.assertEqual(self.q.status()["mode"], "paused")
        self.q.control("resume")
        self.wait(lambda: not self.q.active())
        self.assertEqual(self.q.inspect(key)["phase"], "done")
        self.assertIsNone(self.q.inspect(key, include_parameters=True)["parameters"])
        self.assertEqual(self.seen, [("generate", payload, 1)])
        self.close()
        db = sqlite3.connect(self.dir/"queue.sqlite3")
        try:
            self.assertIsNone(db.execute("SELECT payload FROM jobs").fetchone()[0])
        finally:
            db.close()

    def test_interrupted_claim_is_never_blindly_replayed(self):
        first = self.add(job("bridge"))
        self.assertTrue(self.started.wait(3))
        next_id = self.add(job("mountain"))
        backup = self.dir/"exports"/self.q.control("export")["backup"]
        self.release.set()
        self.wait(lambda: not self.q.active())
        self.close()
        # A backup of a claimed request has the same on-disk state as a process
        # killed before receiving the ComfyUI acknowledgement.
        copy = self.dir/"isolated"
        copy.mkdir()
        (copy/"queue.sqlite3").write_bytes(backup.read_bytes())
        self.seen.clear()
        self.open(copy)
        self.assertEqual(self.q.status()["unconfirmed_id"], first)
        self.assertEqual(self.q.status()["mode"], "paused")
        for action, args in (("resume",{}), ("prepare_restart",{}), ("skip_unconfirmed",{"task_id":next_id})):
            with self.assertRaises(StudioError):
                self.q.control(action, **args)
        with self.assertRaises(StudioError):
            self.q.cancel(first, "all")
        self.q.control("skip_unconfirmed", task_id=first)
        self.assertFalse(self.seen)
        self.q.control("resume")
        self.wait(lambda: not self.q.active())
        self.assertEqual(self.seen, [("generate", job("mountain"), 1)])
        self.assertEqual(self.q.inspect(first)["phase"], "error")

    def test_transaction_rejects_invalid_data_without_accepting_the_first_row(self):
        batch = uuid4().hex
        with self.assertRaises(StudioError):
            self.q.batch(batch, b"fp", [("ok",job("ok")),("bad",job("bad",extra={"api_key":"omit"}))])
        self.assertEqual(self.q.batch(batch), (None, False))
        self.assertFalse(self.q.active())
        self.close()
        self.open()
        self.assertFalse(self.q.active())
        self.assertFalse(self.seen)
        self.assertEqual(self.q.inspect(self.add(job("first")))["number"], 1)

    def test_failed_claim_does_not_start_or_lose_the_job(self):
        with patch.object(QueueStore, "transition", side_effect=sqlite3.OperationalError("disk full")):
            key = self.add(job("sky"))
            self.wait(lambda: self.q.status()["mode"]=="storage_error")
        self.assertFalse(self.seen)
        self.assertFalse(self.q.status()["ready_for_restart"])
        self.close()
        self.open()
        self.wait(lambda: not self.q.active())
        self.assertEqual(self.q.inspect(key)["phase"], "done")
        self.assertEqual(len(self.seen), 1)

    def test_cancelled_independent_jobs_never_reappear_on_restart_or_late_post(self):
        self.q.control("pause")
        keys = [self.add(job(str(n))) for n in range(43)]
        for key in reversed(keys):
            self.q.cancel(key, "pending")
        self.assertEqual(self.q.control("prepare_restart")["items"], [])
        self.close()
        self.open()
        for key in keys:
            self.add(job("late retry"), key)
            self.assertEqual(self.q.inspect(key)["phase"], "cancelled")
        self.assertFalse(self.q.active())
        self.assertFalse(self.seen)

    def test_abrupt_child_exit_requires_decision_before_retry(self):
        self.close()
        key = uuid4().hex
        # Only this disposable child exits. It uses an isolated journal, a
        # Flask test client and a fake worker with no network or model access.
        script = """
from test_queue_recovery import Flask, Mock, register_tasks, job, Event, os, sys
def generate(*args):
    os._exit(23)
app=Flask('crash-test')
register_tasks(app, generate, Mock())
app.extensions['studio_queue'].open_store(sys.argv[1])
app.test_client().post('/api/tasks/'+sys.argv[2], json=job('sky'))
Event().wait(8)
"""
        result = subprocess.run([sys.executable,"-B","-X","utf8","-c",script,str(self.dir),key],
                                cwd=Path(__file__).parent, timeout=16,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        self.assertEqual(result.returncode, 23)
        self.open()
        self.assertEqual(self.q.status()["unconfirmed_id"], key)
        self.assertEqual(self.q.inspect(key,include_parameters=True)["parameters"], job("sky"))
        self.q.control("retry_unconfirmed", task_id=key)
        self.assertFalse(self.seen)
        self.q.control("resume")
        self.wait(lambda: not self.q.active())
        self.assertEqual(self.seen, [("generate", job("sky"), 1)])
        self.assertEqual(self.q.inspect(key)["phase"], "done")


if __name__ == "__main__":
    unittest.main()
