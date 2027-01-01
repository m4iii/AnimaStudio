"""Offline Studio SSE regression. Real queue and MCP with a temporary database and a fake worker."""
import json
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from time import monotonic
import unittest
from unittest.mock import patch

import test_studio_results as fixture
from test_studio_results import AUTH, BATCH, HEADER, LAB, TAB


class QueueEvents(unittest.TestCase):
    setUp = fixture.Results.setUp
    start = fixture.Results.start
    tab = fixture.Results.tab
    feed = fixture.Results.feed
    study = fixture.Results.study
    wait = fixture.Results.wait
    tool = fixture.Results.tool

    def render(self, kind, payload, total, report):
        if hasattr(self, "before_render"):
            self.before_render(report)
        yield from fixture.Results.render(self, kind, payload, total, report)

    def subscribe(self, key=TAB):
        if key == TAB:
            self.tab().close()
        else:
            response = self.client.post("/api/agent/sync", json=dict(
                client_id=key, result_scope=key, state=dict(tags=[])))
            self.assertEqual(response.status_code, 200)
        response = self.client.get("/api/agent/events?client_id="+key+"&queue=1", buffered=False)
        self.addCleanup(response.close)
        it = iter(response.response)
        self.assertIn(b"connected", next(it))
        return it

    def frame(self, stream, name="queue"):
        data = next(stream)
        self.assertTrue(data.startswith(f"event: {name}\ndata: ".encode()), data[:140])
        body = data.split(b"data: ", 1)[1]
        for private in (b"final_prompt", b"parameters", b"loras", b"scope", b"payload", b"results", b"seed"):
            self.assertNotIn(private, body)
        return json.loads(body)

    def test_two_idle_pages_and_atomic_mutations(self):
        a, b = self.subscribe(), self.subscribe("e"*32)
        head = self.frame(a)
        self.assertEqual(head, self.frame(b))
        self.assertEqual(head["items"], [])
        def both(size):
            nonlocal head
            frame = self.frame(a)
            self.assertEqual(frame["revision"], head["revision"] + 1)
            self.assertEqual(frame, self.frame(b))
            self.assertEqual(len(frame["items"]), size)
            head = frame
            return frame["items"]
        self.tool("control_queue", action="pause")
        both(0)
        self.assertEqual(head["mode"], "paused")
        self.queue.control("pause")
        spec = dict(**self.study(), batch_id=LAB, seeds=[str(i) for i in range(100)])
        self.assertTrue(self.tool("submit_study", **spec)["created"])
        rows = both(100)
        ids = [row["id"] for row in rows]
        self.assertFalse(self.tool("submit_study", **spec)["created"])
        changes = [dict(task_id=r["id"], edit_id=r["edit_id"], changes=dict(steps=26)) for r in rows]
        self.tool("edit_tasks", items=changes[:-1]+[dict(changes[-1], edit_id=TAB)], error=True)
        self.tool("cancel_tasks", pending_ids=[ids[0], LAB], error=True)
        self.assertEqual(head["revision"], self.queue.events.revision)
        self.tool("edit_tasks", items=changes)
        self.assertTrue(all(x["edit_id"] != y["edit_id"] for x, y in zip(rows, both(100))))
        self.tool("edit_tasks", items=changes, error=True)
        self.tool("move_task", task_id=ids[-1], target_id=ids[0], position="before")
        self.assertEqual(both(100)[0]["id"], ids[-1])
        self.queue.move(ids[-1], ids[0], "before")
        self.tool("cancel_tasks", pending_ids=ids[:80])
        self.assertEqual(both(20)[0]["id"], ids[-1])
        reply = self.client.post("/api/tasks/queue", headers=AUTH,
            json=dict(action="cancel", pending_ids=ids[80:], current_id=None))
        self.assertEqual(reply.status_code, 200)
        both(0)
        self.tool("control_queue", action="resume")
        both(0)
        self.assertEqual(head["mode"], "running")
        self.assertFalse(self.runs)

    def test_commit_wakes_a_sleeping_stream_before_heartbeat(self):
        self.queue.control("pause")
        stream = self.subscribe()
        previous = self.frame(stream)
        sleeping = Event()
        condition = self.queue.events.changed
        wait = condition.wait
        def observe(timeout):
            sleeping.set()
            return wait(timeout)
        with patch.object(condition, "wait", side_effect=observe), ThreadPoolExecutor(1) as pool:
            future = pool.submit(self.frame, stream)
            self.assertTrue(sleeping.wait(2))
            self.tool("submit_study", **self.study(), batch_id=LAB, seeds=["1","2"])
            snapshot = future.result(timeout=2)
        self.assertEqual(snapshot["revision"], previous["revision"]+1)
        self.assertEqual(len(snapshot["items"]), 2)
        self.assertTrue(all(r["external"] for r in snapshot["items"]))

    def test_browser_and_tab_batch_reconnect_without_ack(self):
        self.queue.control("pause")
        stream = self.subscribe()
        old = self.frame(stream)["revision"]
        body = dict(kind="generate", count=1, submit_to_comfyui=True, final_prompt="lake")
        for _ in range(2):
            reply = self.client.post("/api/tasks/"+LAB, headers=HEADER, json=body)
            self.assertEqual(reply.status_code, 200)
        self.assertEqual(self.frame(stream)["items"][0]["id"], LAB)
        spec = dict(client_id=TAB, revision=1, batch_id=BATCH,
                    batch=dict(items=[dict(prompt="lake "+str(i)) for i in range(40)]))
        self.assertTrue(self.tool("submit_batch", **spec)["created"])
        snapshot = self.frame(stream)
        self.assertEqual(snapshot["revision"], old+2)
        self.assertEqual(len(snapshot["items"]), 41)
        self.assertFalse(self.tool("get_workspace", client_id=TAB)["pending"])
        self.client.post("/api/tasks/"+LAB+"/cancel", json=dict(mode="pending"))
        self.assertEqual(len(self.frame(stream)["items"]), 40)
        # Several commits while a client is unavailable should cost a single snapshot.
        self.queue.cancel_many([x["id"] for x in self.queue.active()[:-1]])
        self.queue.control("resume")
        self.wait()
        other = self.subscribe("e"*32)
        self.assertEqual(self.frame(other)["items"], [])
        fresh = self.subscribe()
        new = self.frame(fresh)
        self.assertEqual(new["last_finished"], snapshot["items"][-1]["id"])
        self.assertEqual(new["items"], [])
        self.assertEqual(self.frame(fresh, "results"), 1)
        self.assertEqual(len(self.feed()["items"]), 1)
        self.assertEqual(self.feed(scope="e"*32)["items"], [])
        with self.assertRaises(StopIteration):
            next(stream)

    def test_progress_is_bounded_and_terminal_is_immediate(self):
        entered, release = Event(), Event()
        reports = []
        def worker(report):
            reports.append(report)
            entered.set()
            release.wait(5)
            report.control.check()
        stream = self.subscribe()
        self.frame(stream)
        with patch.object(self, "before_render", new=worker, create=True):
            try:
                self.tool("submit_study", **self.study(), batch_id=LAB, seeds=["1", "2", "3"])
                self.assertTrue(entered.wait(2))
                initial = self.frame(stream)
                report = reports[0]
                before = self.queue.events.progress_seq
                for step in range(1, 1001):
                    report("running", step, 1000, 1)
                report("running", 1000, 1000, 1)
                self.assertEqual(self.queue.events.progress_seq, before+1000)
                progress = self.frame(stream, "queue-progress")
                self.assertNotIn("items", progress)
                self.assertEqual(progress["item"]["step"], 1000)
                self.assertEqual(progress["revision"], initial["revision"])
                since = monotonic()
                report("waiting")
                self.assertEqual(self.frame(stream, "queue-progress")["item"]["phase"], "waiting")
                self.assertGreaterEqual(monotonic()-since, .15)
                ids = [r["id"] for r in initial["items"]]
                self.tool("cancel_tasks", pending_ids=ids[1:], current_id=ids[0])
                stopping = self.frame(stream)
                self.assertEqual(stopping["revision"], initial["revision"]+1)
                self.assertEqual([i["phase"] for i in stopping["items"]], ["cancelling"])
            finally:
                release.set()
                self.wait()
        self.assertEqual(self.frame(stream)["items"], [])

    def test_cli_to_isolated_study_and_private_receipts(self):
        import studio_agent
        def rpc(method, **params):
            data = dict(jsonrpc="2.0", id=1, method=method, params=params)
            return self.client.post("/mcp", json=data, headers=fixture.PROTO).json["result"]
        stream = self.subscribe()
        self.queue.control("pause")
        self.frame(stream)
        with patch.object(studio_agent, "rpc", side_effect=rpc):
            receipt = studio_agent.call_tool("submit_study", dict(**self.study(), batch_id=LAB, seeds=["1","2"]))
            self.assertEqual(len(self.frame(stream)["items"]), 2)
            studio_agent.call_tool("cancel_tasks", dict(pending_ids=[receipt["tasks"][0]["id"]]))
            self.assertEqual(len(self.frame(stream)["items"]), 1)
            studio_agent.call_tool("control_queue", dict(action="resume"))
            self.wait()
        last = self.frame(stream)
        self.assertEqual(last["items"], [])
        reply = self.client.get("/api/tasks/"+last["last_finished"]+"?watch=1", headers=HEADER)
        self.assertTrue(reply.json["external"])
        self.assertEqual(reply.json["results"], [])
        self.assertNotIn("queue", reply.json)
        self.assertFalse(self.feed()["items"])


if __name__ == "__main__":
    unittest.main()
