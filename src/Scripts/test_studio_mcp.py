"""Exercise a private Flask app, fake GPU and synthetic tab. Never contact the running Studio."""
from contextlib import ExitStack
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from threading import Event, Thread
from time import monotonic
import unittest
from unittest.mock import Mock, patch

from flask import Flask
from werkzeug.serving import make_server
import studio_agent

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "PromptStudio"))
from anima_studio import app_factory, studio_mcp
from anima_studio.config import load_config
from anima_studio.workspace import MAX_BODY

ACCEPT = {"Accept": "application/json, text/event-stream"}
LEGACY = {**ACCEPT, "MCP-Protocol-Version": "2025-11-25"}
KEY = "c"*32
BATCH = "b"*32
TARGET = dict(client_id=KEY, revision=1)


def message(method, **params):
    return dict(jsonrpc="2.0", id=0, method=method, params=params)


class StudioMCP(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.stack = ExitStack()
        cls.addClassCleanup(cls.stack.close)
        cls.stack.enter_context(patch.dict(os.environ, {"ANIMA_STUDIO_MCP_TOKEN": ""}))
        cls.stack.enter_context(patch("requests.sessions.Session.request", side_effect=AssertionError("network")))
        cls.stack.enter_context(patch.object(app_factory, "RunLog"))
        cls.stack.enter_context(patch.object(app_factory.local_controls, "available", return_value=["example.safetensors"]))

    def setUp(self):
        self.release, self.started, self.seen = Event(), Event(), []
        self.tags, self.gallery = Mock(), Mock()
        self.tags.escape_artist_tags.side_effect = lambda value: value
        self.tags.gallery_terms = {}

        def execute(kind, payload, total, report):
            self.seen.append(payload)
            report("running", 1, 20)
            self.started.set()
            if not self.release.wait(5):
                raise RuntimeError("worker timeout")
            for i in range(total):
                yield dict(index=i, workflow={"seed":payload.get("seed"), "private":"redact-me"},
                           saved={"images":[{"path":"example.png"}]}, final_prompt=payload["final_prompt"])

        with patch.object(app_factory, "TagRepository", return_value=self.tags), \
             patch.object(app_factory, "GeneratedAssetStore", return_value=self.gallery), \
             patch.object(app_factory.GenerationService, "items", new=staticmethod(execute)):
            self.app = app_factory.create_app(load_config())
        self.app.testing = True
        self.client = self.app.test_client()
        self.state = dict(tags=[], workflow="custom", prefix="fine", negative="blur", prompt="original",
                          settings=dict(image_width=896, image_height=1152, cfg=4, steps=20, seed="42"),
                          loras=[dict(name="example.safetensors", enabled=True, strength_model=0.8)],
                          mix=dict(locked=["legs"], counts={"artist":1}, enabled=["artist"]),
                          submit_to_comfyui=True, can_watch_task=True)
        self.addCleanup(self.drain)

    def drain(self):
        self.release.set()
        deadline = monotonic()+5
        while self.app.extensions["studio_queue"].active() and monotonic() < deadline:
            Event().wait(.005)
        self.assertFalse(self.app.extensions["studio_queue"].active())

    def attach(self):
        data = dict(client_id=KEY, state=self.state, focused=True)
        self.assertEqual(self.client.post("/api/agent/sync", json=data).status_code, 200)
        events = self.client.get("/api/agent/events?client_id="+KEY, buffered=False)
        self.addCleanup(events.close)
        self.stream = iter(events.response)
        self.assertIn(b"connected", next(self.stream))

    def tool(self, name, *, failure=False, **args):
        response = self.client.post("/mcp", headers=LEGACY, json=message("tools/call", name=name, arguments=args))
        self.assertEqual(response.status_code, 200)
        self.assertNotIn(b"redact-me", response.data)
        result = response.json["result"]
        self.assertEqual(result["isError"], failure, result)
        self.assertEqual(json.loads(result["content"][0]["text"]), result["structuredContent"])
        return result["structuredContent"]

    def test_legacy_over_real_loopback_in_test_process(self):
        # Ephemeral port, in-process server. No access to Studio's configured listener.
        with make_server("127.0.0.1", 0, self.app) as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            def post(body, headers):
                client = HTTPConnection("127.0.0.1", server.server_port, timeout=3)
                try:
                    client.request("POST", "/mcp", json.dumps(body), {**headers, "Content-Type":"application/json"})
                    response = client.getresponse()
                    self.assertEqual(response.getheader("Cache-Control"), "no-store")
                    return response.status, response.read()
                finally:
                    client.close()
            try:
                init = message("initialize", protocolVersion="2025-11-25", capabilities={},
                               clientInfo={"name":"offline", "version":"1"})
                status, data = post(init, ACCEPT)
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(data)["result"]["protocolVersion"], "2025-11-25")
                self.assertEqual(post(dict(jsonrpc="2.0", method="notifications/initialized"), LEGACY), (202,b""))
                tools = json.loads(post(message("tools/list"), LEGACY)[1])["result"]["tools"]
                names = {entry["name"] for entry in tools}
                self.assertEqual(len(names), len(tools))
                self.assertTrue({"edit_batch","update_editor","move_task","submit_batch","search_library",
                                 "gallery_action","lora_action","generate_current","preview_current"} <= names)
                self.assertIn("control_queue", {entry["name"] for entry in tools})
                self.assertTrue(all(item["inputSchema"]["type"]=="object" for item in tools))
                data = post(message("tools/call", name="list_queue", arguments={}), LEGACY)[1]
                status = json.loads(data)["result"]["structuredContent"]
                self.assertEqual(status["items"], [])
                self.assertFalse(status["persistent"])
            finally:
                server.shutdown()
                thread.join(3)

    def test_modern_discovery_call_and_header_checks(self):
        v = "2026-07-28"
        meta = {"io.modelcontextprotocol/protocolVersion":v,
                "io.modelcontextprotocol/clientInfo":{"name":"offline","version":"1"},
                "io.modelcontextprotocol/clientCapabilities":{}}
        headers = {**ACCEPT, "MCP-Protocol-Version":v, "Mcp-Method":"server/discover"}
        result = self.client.post("/mcp", headers=headers, json=message("server/discover",_meta=meta)).json["result"]
        self.assertIn(v, result["supportedVersions"])
        self.assertEqual(result["resultType"], "complete")
        call = message("tools/call", name="list_queue", arguments={}, _meta=meta)
        headers.update({"Mcp-Method":"tools/call","Mcp-Name":"cancel_task"})
        invalid = self.client.post("/mcp", headers=headers, json=call)
        self.assertEqual((invalid.status_code, invalid.json["error"]["code"]), (400,-32020))
        headers["Mcp-Name"]="list_queue"
        self.assertEqual(self.client.post("/mcp", headers=headers, json=call).json["result"]["resultType"], "complete")
        headers["MCP-Protocol-Version"] = meta["io.modelcontextprotocol/protocolVersion"] = "2099-01-01"
        self.assertEqual(self.client.post("/mcp",headers=headers,json=call).json["error"]["code"], -32022)

    def test_local_bounds_and_explicit_tools_only(self):
        body = message("tools/list")
        for headers in ({"Origin":"https://invalid.example"}, {"Host":"not-studio.local"},
                        {"Sec-Fetch-Site":"cross-site"}, {"Origin":"null"}):
            self.assertEqual(self.client.post("/mcp", json=body, headers=headers).status_code, 403)
        self.assertEqual(self.client.post("/mcp", json=body, environ_base={"REMOTE_ADDR":"192.0.2.1"}).status_code, 403)
        self.assertEqual(self.client.post("/mcp", data="{}", content_type="text/plain").status_code, 415)
        self.assertEqual(self.client.post("/mcp", data="{", content_type="application/json").json["error"]["code"], -32700)
        self.assertEqual(self.client.post("/mcp", json=message("ping", text="x"*MAX_BODY)).status_code, 413)
        self.assertEqual(self.client.get("/mcp").status_code, 405)
        self.assertEqual(self.client.delete("/mcp").status_code, 405)
        for name in ("read_key", "run_command", "download_lora", "http_request", "delete_gallery"):
            response = self.client.post("/mcp", json=message("tools/call", name=name))
            self.assertEqual(response.json["error"]["code"], -32602)
        self.tool("list_queue", failure=True, key="redact-me")
        self.assertFalse(self.seen)

    def test_optional_auth_is_mcp_only(self):
        app = Flask(__name__)
        app.extensions.update(studio_workspace=Mock(), studio_queue=Mock())
        with patch.dict(os.environ, {"ANIMA_STUDIO_MCP_TOKEN":"redact-me"}):
            studio_mcp.register_mcp(app, Mock(), Mock(), Mock())
        client = app.test_client()
        self.assertEqual(client.post("/mcp",json=message("ping")).status_code, 401)
        reply = client.post("/mcp",json=message("ping"),headers={"Authorization":"Bearer redact-me"})
        self.assertEqual(reply.status_code, 200)
        self.assertNotIn(b"redact-me", reply.data)

    def test_cli_bulk_revision_and_one_ack(self):
        self.state["editor_api"]=2
        self.attach()
        with TemporaryDirectory() as folder, make_server("127.0.0.1", 0, self.app, threaded=True) as server:
            config = Path(folder)/"PromptStudio/config.json"
            config.parent.mkdir()
            config.write_text(json.dumps(dict(server=dict(port=server.server_port))), "utf8")
            thread=Thread(target=server.serve_forever,daemon=True)
            thread.start()
            try:
                with patch.object(studio_agent, "ROOT", Path(folder)), ThreadPoolExecutor(1) as executor:
                    args=dict(edits=[dict(action="add",words=["sample "+str(n)]) for n in range(40)]
                              +[dict(action="configure",fixed="all")],
                              editor=dict(negative="noise",manual_count=2,steps=23))
                    call=executor.submit(studio_agent.call_tool,"edit_batch",args,KEY[:6])
                    event=json.loads(next(self.stream).decode().removeprefix("data: "))
                    self.assertEqual(event["operation"],"edit_batch")
                    public=self.tool("get_workspace")
                    self.assertEqual(public["state"]["tags"],[])
                    prepared=event["arguments"]
                    self.assertEqual(len(prepared["add"]),40)
                    self.assertEqual(prepared["patch"]["fixed"],[t["id"] for t in prepared["add"]])
                    self.state.update(tags=prepared["add"], fixed=prepared["patch"]["fixed"],undo_depth=1)
                    delta=dict(tags=self.state["tags"],fixed=self.state["fixed"],undo_depth=1)
                    self.client.post("/api/agent/sync",json=dict(client_id=KEY,base_revision=1,delta=delta,
                                     ack=event["id"],result=dict(tag_count=40)))
                    reply=call.result(timeout=3)
                    self.assertEqual((reply["revision"],reply["result"]["tag_count"]),(2,40))
                    self.assertEqual(self.tool("update_editor",**TARGET,steps=18,failure=True)["status"],409)
                    self.assertFalse(self.tool("get_workspace")["pending"])
            finally:
                server.shutdown()
                thread.join(2)

    def test_delta_sync_rejects_stale_base_and_keeps_unchanged_fields(self):
        self.attach()
        def sync(rev,**patch):
            return self.client.post("/api/agent/sync",json=dict(client_id=KEY,base_revision=rev,delta=patch))
        self.assertEqual(sync(1,extra="local").json["revision"],2)
        self.assertEqual(sync(1,extra="late").status_code,409)
        self.assertEqual(sync(2).json["revision"],2)
        self.assertEqual(sync(2,fixed=["no-such-tag"]).status_code,400)
        after=self.tool("get_workspace")
        self.assertEqual(after["state"]["extra"],"local")
        self.assertEqual(after["state"]["settings"],self.state["settings"])
        self.assertEqual(after["state"]["prompt"],self.state["prompt"])

    def test_invalid_last_change_never_published(self):
        self.state["editor_api"]=2
        self.attach()
        for step in [dict(action="remove",ids=["missing"]),dict(action="watch_task"),
                     dict(action="configure",batch_count=-1),dict(action="undo")]:
            result=self.tool("edit_batch",**TARGET,edits=[dict(action="add",words=["test"]),step],failure=True)
            self.assertEqual(result["status"],400)
        for args in (dict(apiKey="hidden"),dict(seed=2),dict(loras=[dict(name="x",strength_model=30)])):
            self.assertEqual(self.tool("update_editor",**TARGET,**args,failure=True)["status"],400)
        self.assertEqual(self.tool("get_workspace")["revision"],1)
        self.assertFalse(self.tool("get_workspace")["pending"])

    def test_stale_editor_and_unsuccessful_ack(self):
        self.attach()
        self.assertEqual(self.tool("update_editor",**TARGET,extra="new",failure=True)["status"],409)
        self.state["editor_api"]=2
        self.client.post("/api/agent/sync",json=dict(client_id=KEY,state=self.state))
        with ThreadPoolExecutor(1) as executor:
            op=executor.submit(self.tool,"update_editor",client_id=KEY,revision=2,extra="new",failure=True)
            event=json.loads(next(self.stream).decode().removeprefix("data: "))
            self.client.post("/api/agent/sync",json=dict(client_id=KEY,state=self.state,ack=event["id"],error="draft changed"))
            self.assertEqual(op.result(timeout=2)["status"],409)
        self.assertEqual(self.tool("get_workspace")["revision"],2)
        self.assertFalse(self.tool("get_workspace")["pending"])

    def test_mixed_profiles_are_checked_before_enqueue(self):
        self.attach()
        first=dict(prompt="forest",seed="42")
        other=dict(prompt="ocean",seed="42",workflow_id="base",steps=17,image_width=1152,
                   image_height=896,cfg=3.5,prefix="fine lines",negative_prompt="noise")
        data=dict(items=[first,other])
        preview=self.tool("preview_batch",**TARGET,batch=data)["items"]
        self.assertEqual(preview[0]["loras"],self.state["loras"])
        self.assertEqual(preview[1]["loras"],[])
        self.assertEqual(preview[1]["negative_prompt"],"noise")
        self.assertEqual(preview[1]["image_width"],1152)
        self.assertEqual(preview[1]["steps"],17)
        self.assertIn("fine lines",preview[1]["final_prompt"])
        other.update(workflow_id="custom",loras=[dict(name="missing.safetensors")])
        self.tool("submit_batch",**TARGET,batch_id=BATCH,batch=data,failure=True)
        self.assertEqual(self.seen,[])
        self.assertFalse(self.tool("list_queue")["items"])

    def test_pending_move_by_id(self):
        self.attach()
        self.tool("control_queue",action="pause")
        try:
            ids=["a"*32,"b"*32,"d"*32]
            for key in ids:
                self.assertEqual(self.client.post("/api/tasks/"+key,json=dict(kind="generate",final_prompt="sky")).status_code,200)
            self.tool("move_task",task_id=ids[2],target_id=ids[0],position="before")
            self.assertEqual([t["id"] for t in self.tool("list_queue")["items"]],[ids[2],*ids[:2]])
            self.tool("move_task",task_id=ids[2],target_id=ids[1],position="after")
            self.assertEqual([t["id"] for t in self.tool("list_queue")["items"]],ids)
        finally:
            for item in self.tool("list_queue")["items"]:
                self.tool("cancel_task",task_id=item["id"],mode="pending")
            self.tool("control_queue",action="resume")

    def test_edit_and_ack_use_browser_revision(self):
        self.state["settings"]["key"] = "redact-me"
        self.state["tags"] = [dict(type="tag",id="one",raw="sky",secret="redact-me")]
        self.attach()
        self.assertEqual(self.tool("list_workspaces")["active"], KEY)
        state = self.tool("get_workspace")["state"]
        self.assertEqual(state["mix"]["locked"], ["legs"])
        change = self.tool("edit_workspace", action="settings", settings={"steps":30}, **TARGET)
        event = json.loads(next(self.stream).decode().removeprefix("data: "))
        self.assertEqual(event["id"], change["id"])
        self.assertEqual(event["settings"], {"steps":30})
        self.state["settings"]["steps"]=30
        self.client.post("/api/agent/sync",json=dict(client_id=KEY,state=self.state,ack=event["id"]))
        snapshot = self.tool("get_workspace")
        self.assertEqual(snapshot["revision"], 2)
        self.assertTrue(snapshot["last_result"]["applied"])
        error = self.tool("edit_workspace", action="settings", settings={"steps":20}, failure=True, **TARGET)
        self.assertEqual(error["status"], 409)
        self.assertFalse(self.seen)

    def test_preview_shared_queue_retry_cancel_and_result(self):
        self.attach()
        batch = {"items":[dict(prompt="sky, blur",seed="18446744073709551615"),dict(prompt="sun")]}
        preview = self.tool("preview_batch", batch=batch, **TARGET)
        self.assertEqual(preview["items"][0]["final_prompt"], "fine, sky")
        self.assertFalse(self.tool("list_queue")["items"])
        self.assertFalse(self.seen)
        receipt = self.tool("submit_batch", batch_id=BATCH, batch=batch, **TARGET)
        self.assertTrue(self.started.wait(2))
        ids = [t["id"] for t in receipt["tasks"]]
        watch = json.loads(next(self.stream).decode().removeprefix("data: "))
        self.assertEqual((watch["action"],watch["task_id"]), ("watch_task",ids[0]))
        self.assertEqual(self.seen[0]["loras"], self.state["loras"])
        self.assertEqual(self.seen[0]["seed"], batch["items"][0]["seed"])
        via_http = self.client.post("/api/agent/batches/"+BATCH, json=dict(**TARGET,batch=batch))
        self.assertEqual(via_http.status_code, 200)
        self.assertEqual([t["id"] for t in via_http.json["tasks"]], ids)
        self.assertFalse(self.tool("submit_batch", batch_id=BATCH, batch=batch, **TARGET)["created"])
        self.assertEqual(self.tool("get_task", task_id=ids[1])["prompt"]["final_prompt"], "fine, sun")
        self.assertNotIn("parameters", self.tool("get_task", task_id=ids[0]))
        self.assertEqual(self.tool("get_task", task_id=ids[0], include_parameters=True)["parameters"], self.seen[0])
        full = self.tool("list_queue", include_parameters=True)["items"]
        self.assertEqual([t["id"] for t in full], ids)
        self.assertEqual(full[0]["parameters"], self.seen[0])
        self.assertEqual(full[1]["parameters"]["final_prompt"], "fine, sun")
        self.assertEqual(self.tool("cancel_task", mode="pending", task_id=ids[0], failure=True)["status"],409)
        self.assertEqual(self.tool("cancel_task", mode="pending", task_id=ids[1])["phase"],"cancelled")
        self.assertEqual(self.client.get("/api/tasks/"+ids[1]).json["phase"], "cancelled")
        self.drain()
        self.assertEqual(self.tool("get_batch",batch_id=BATCH)["remaining"], 0)
        self.assertEqual(self.tool("get_task",task_id=ids[0])["results"][0]["images"][0]["path"],"example.png")
        self.assertEqual(len(self.seen), 1)

    def test_mcp_and_http_share_pause_and_restart_barrier(self):
        queue = self.app.extensions["studio_queue"]
        with TemporaryDirectory(dir=Path(__file__).resolve().parents[1]/"Runtime") as folder:
            queue.open_store(folder)
            try:
                self.assertTrue(self.tool("list_queue")["persistent"])
                self.assertEqual(self.tool("control_queue", action="pause")["mode"], "paused")
                key = "d"*32
                path = "/api/tasks/"+key
                self.assertEqual(self.client.post(path, json=dict(kind="generate",final_prompt="garden")).status_code, 200)
                status = self.client.get("/api/tasks/queue",headers={"X-Anima-Studio":"queue"}).json
                self.assertEqual(self.tool("list_queue"), status)
                self.assertEqual(status["items"][0]["id"], key)
                self.assertFalse(self.seen)
                self.assertTrue(self.tool("control_queue",action="prepare_restart")["ready_for_restart"])
                self.assertTrue(self.tool("control_queue",action="export")["backup"].endswith(".sqlite3"))
                self.tool("control_queue",action="resume")
                self.assertTrue(self.started.wait(2))
                self.assertFalse(self.tool("control_queue",action="prepare_restart")["ready_for_restart"])
                self.release.set()
                self.drain()
                self.assertTrue(self.tool("list_queue")["ready_for_restart"])
            finally:
                self.release.set()
                self.drain()
                queue.close_store()

    def test_web_job_is_not_interrupted_by_discovery_or_client_disconnect(self):
        tid = "d"*32
        original = dict(kind="generate", final_prompt="manual", submit_to_comfyui=True)
        self.client.post("/api/tasks/"+tid,json=original)
        self.assertTrue(self.started.wait(2))
        self.client.post("/mcp",json=message("tools/list"))
        self.client.post("/mcp",json=dict(jsonrpc="2.0",method="notifications/cancelled",params={"requestId":tid}))
        no_id = message("tools/call", name="cancel_task", arguments=dict(task_id=tid,mode="all"))
        del no_id["id"]
        self.assertEqual(self.client.post("/mcp",json=no_id).status_code,400)
        self.assertEqual(self.tool("list_queue")["items"][0]["id"],tid)
        self.assertIsNone(self.tool("get_task",task_id=tid)["cancel_mode"])
        self.drain()
        self.assertEqual(self.client.get("/api/tasks/"+tid).json["phase"],"done")

    def test_model_tag_and_gallery_queries_return_public_fields(self):
        self.tags.query.return_value=dict(items=[dict(name="sea",id="1",raw="sea",private="redact-me")])
        self.gallery.list_runs.return_value=dict(items=[dict(name="run",workflow={"seed":"0","token":"redact-me"},
                                                            images=[{"asset_path":"test.png","source":"redact-me"}])])
        self.assertEqual(self.tool("search_tags",q="海")["items"][0]["name"], "sea")
        self.assertEqual(self.tool("search_gallery",q="sea")["items"][0]["images"],[{"asset_path":"test.png"}])
        self.assertEqual(self.tool("list_models")["loras"],["example.safetensors"])
        self.assertFalse(self.seen)


if __name__ == "__main__":
    unittest.main()
