"""Offline regression suite for the queue, MCP and durable gallery references."""
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic, sleep
from unittest.mock import Mock, patch
import os
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "PromptStudio"))
from anima_studio import app_factory, performance
from anima_studio.config import load_config

TAB, SCOPE, BATCH, LAB = (c*32 for c in "abcd")
HEADER = {"X-Anima-Workspace": SCOPE}
AUTH = {"X-Anima-Studio":"queue"}
PROTO = {"Accept":"application/json, text/event-stream", "MCP-Protocol-Version":"2025-11-25"}


class Results(unittest.TestCase):
    def setUp(self):
        st=ExitStack()
        self.addCleanup(st.close)
        self.folder=Path(st.enter_context(TemporaryDirectory(prefix="test-results-",
            dir=Path(__file__).resolve().parents[1]/"Runtime")))
        self.tags=Mock()
        self.tags.escape_artist_tags.side_effect=lambda x:x
        self.tags.gallery_terms={}
        self.runs={}
        self.failed=False
        def lookup(key):
            if key not in self.runs:
                raise ValueError("removed")
            return self.runs[key]
        gallery=Mock()
        gallery.get_run.side_effect=lookup
        st.enter_context(patch.dict(os.environ,{"ANIMA_STUDIO_MCP_TOKEN":""}))
        st.enter_context(patch("requests.sessions.Session.request",side_effect=AssertionError("network")))
        st.enter_context(patch.object(app_factory, "RunLog"))
        st.enter_context(patch.object(app_factory, "GeneratedAssetStore",return_value=gallery))
        st.enter_context(patch.object(app_factory, "TagRepository",return_value=self.tags))
        st.enter_context(patch.object(app_factory.local_controls, "available",return_value=["example.safetensors"]))
        st.enter_context(patch.object(app_factory.GenerationService,"items",new=staticmethod(self.render)))
        st.enter_context(patch.object(performance,"snapshot",return_value=dict(ram_total=2**34,ram_free=2**29)))
        self.start()

    def start(self):
        app=app_factory.create_app(load_config())
        app.testing=True
        self.queue=app.extensions["studio_queue"]
        self.queue.open_store(self.folder)
        self.addCleanup(self.queue.close_store)
        self.client=app.test_client()

    def render(self,kind,payload,total,report):
        for i in range(1,total+1):
            if i==2 and self.failed:
                self.failed=False
                raise RuntimeError("CUDA out of memory")
            name="20251010-101010-fixture-"+str(len(self.runs))
            record=dict(name=name,index=i,final_prompt=payload.get("final_prompt",""),
                workflow=dict(id=payload.get("workflow_id","base"),seed=payload.get("seed")),
                image_size=dict(width=832,height=1024), sampling=dict(steps=payload.get("steps",20),cfg=payload.get("cfg")),
                metadata=dict(prompt_parts=dict(raw_prefix="fine"),tags=[dict(raw="lake",id="scene",name="Lake")]),
                comfyui=dict(timing=dict(execution_s=3+i,queue_s=2,stages_s=dict(sampling=3))),
                images=[dict(filename="a.png",asset_path=name+"/a.png")])
            self.runs[name]=record
            yield dict(record,saved=dict(dir="Outputs/Gallery/"+name,images=record["images"]))

    def tool(self,method,error=False,**params):
        body=dict(jsonrpc="2.0",id=1,method="tools/call",params=dict(name=method,arguments=params))
        resp=self.client.post("/mcp",json=body,headers=PROTO)
        self.assertEqual(resp.status_code,200,resp.json)
        result=resp.json["result"]
        self.assertEqual(result["isError"],error,str(result)[:450])
        return result["structuredContent"]

    def wait(self):
        limit=monotonic()+6
        while self.queue.active() and monotonic()<limit:
            sleep(.005)
        self.assertFalse(self.queue.active())

    def tab(self):
        state=dict(tags=[],workflow="base",prefix="fine",prompt="fine, lake",negative="blur",loras=[],
                   settings=dict(image_width=896,image_height=1152,cfg=4,steps=20,seed="42"),
                   submit_to_comfyui=True,can_watch_task=True)
        resp=self.client.post("/api/agent/sync",json=dict(client_id=TAB,result_scope=SCOPE,state=state,focused=True))
        self.assertEqual(resp.status_code,200,resp.json)
        events=self.client.get("/api/agent/events?client_id="+TAB,buffered=False)
        self.addCleanup(events.close)
        self.assertIn(b"connected",next(iter(events.response)))
        return events

    def feed(self,after=0,scope=SCOPE):
        resp=self.client.get("/api/tasks/results?after="+str(after),headers={"X-Anima-Workspace":scope})
        self.assertEqual(resp.status_code,200,resp.json)
        return resp.json

    def study(self):
        doc=self.tool("save_study",name="sandbox",changes=dict(workflow="custom",prompt="lake",seed="42",steps=20))
        return dict(workspace_id=doc["id"],revision=doc["revision"])

    def test_unacknowledged_tab_reload_and_restart(self):
        events=self.tab()
        batch=dict(client_id=TAB,revision=1,batch_id=BATCH,batch=dict(items=[dict(prompt="lake "+str(i)) for i in range(40)]))
        self.assertTrue(self.tool("submit_batch",**batch)["created"])
        events.close()
        self.wait()
        self.assertFalse(self.tool("submit_batch",**batch)["created"])
        head=self.feed()
        self.assertTrue(head["more"])
        self.assertEqual(len(head["items"]),24)
        rows=head["items"]+self.feed(head["after"])["items"]
        self.assertEqual([r["record"]["name"] for r in rows],list(self.runs))
        self.assertEqual(len(set(r["task_id"] for r in rows)),40)
        self.assertEqual(self.feed(scope=TAB)["items"],[])
        self.assertEqual(self.client.get("/api/tasks/results").status_code,403)
        self.assertEqual(self.feed(rows[-1]["seq"])["items"],[])
        self.assertTrue(self.queue.close_store())
        self.start()
        self.assertEqual(self.feed(),head)
        self.assertEqual(len(self.tool("batch_results",batch_id=BATCH)["items"]),40)
        with patch("anima_studio.tasks.REPLAY_SECONDS",-1):
            self.tool("submit_batch",**batch,error=True)
        self.assertFalse(self.queue.active())
        del self.runs[rows[0]["name"]]
        self.assertTrue(self.feed()["items"][0]["unavailable"])

    def test_web_plus_mcp_and_origin(self):
        self.tab()
        job=dict(kind="generate",count=1,submit_to_comfyui=True,final_prompt="fine, lake")
        response=self.client.post("/api/tasks/"+LAB,headers=HEADER,json=job)
        self.assertEqual(response.status_code,200,response.json)
        self.wait()
        saved=self.feed()["items"][0]
        self.assertEqual(saved["task_id"],LAB)
        trace=self.tool("trace_prompt",name=saved["name"])["items"]
        self.assertEqual(trace[0]["sources"],["前缀"])
        self.assertIn("Lake",trace[1]["sources"][0])
        self.assertEqual(self.tool("trace_prompt",client_id=TAB)["items"][0]["sources"],["前缀"])
        copied=self.tool("save_study",name="copy",from_tab=TAB)
        self.assertEqual(copied["state"]["prompt"],"fine, lake")
        self.assertEqual(self.client.get("/api/compare?trace="+saved["name"],headers=AUTH).json["items"],trace)

    def test_live_hint_never_locks_the_draft(self):
        stream=iter(self.tab().response)
        spec=dict(client_id=TAB,revision=1,batch=dict(items=[dict(prompt="lake")]))
        receipt=self.tool("submit_batch",batch_id=BATCH,**spec)
        self.wait()
        self.assertFalse(self.tool("get_workspace",client_id=TAB)["pending"])
        self.assertIn(receipt["tasks"][0]["id"].encode(),next(stream))
        self.assertIn(b"event: results\ndata: 1",next(stream))
        # No browser ACK. A second batch must still be admitted immediately.
        self.assertTrue(self.tool("submit_batch",batch_id=LAB,**spec)["created"])
        self.wait()
        self.assertEqual([r["seq"] for r in self.feed()["items"]],[1,2])

    def test_cancel_never_appears_as_failure(self):
        self.tool("control_queue",action="pause")
        receipt=self.tool("submit_study",**self.study(),batch_id=LAB)
        task=receipt["tasks"][0]["id"]
        self.tool("cancel_task",task_id=task,mode="all")
        self.assertFalse(self.tool("failed_tasks")["items"])
        self.tool("retry_failed",task_ids=[task],batch_id=BATCH,confirm=True,error=True)
        self.assertEqual(self.runs,{})

    def test_study_isolated_matrix_and_compare(self):
        target=self.study()
        self.assertEqual(len(self.tool("list_studies")["items"]),1)
        self.tool("save_study",workspace_id=target["workspace_id"],revision=9,changes=dict(cfg=2),error=True)
        spec=dict(**target,seeds=["42","43"],variants=[dict(name="A",cfg=3),dict(name="B",cfg=5)])
        test=self.tool("preview_study",**spec)
        self.assertEqual(test["image_count"],4)
        self.assertEqual([str(x["seed"]) for x in test["items"]],["42","42","43","43"])
        sweep=self.tool("preview_study",**target,seeds=["100"],sweep=dict(name="example.safetensors",weights=[.4,.8]))
        self.assertEqual([r["loras"][0]["strength_model"] for r in sweep["items"]],[.4,.8])
        self.assertFalse(self.runs)
        self.assertTrue(self.tool("submit_study",**spec,batch_id=LAB)["created"])
        self.wait()
        self.assertFalse(self.tool("submit_study",**spec,batch_id=LAB)["created"])
        self.assertFalse(self.feed()["items"])
        key=target["workspace_id"]
        by_workspace=self.tool("batch_results",workspace_id=key)
        self.assertEqual(len(by_workspace["items"]),4)
        self.assertEqual(by_workspace["compare_path"],"/compare?workspace="+key)
        self.assertEqual(self.tool("trace_prompt",workspace_id=key)["items"][0]["word"],"lake")
        result=self.tool("compare_runs",batch_id=LAB)
        self.assertEqual(self.tool("compare_runs",workspace_id=key)["items"],result["items"])
        self.assertEqual(self.client.get("/api/compare?workspace="+key,headers=AUTH).json["items"],result["items"])
        self.assertEqual(result["timings"]["B"],dict(n=2,median_s=4,p95_s=4))
        self.assertEqual(result["items"][3]["diff"]["changed"],["cfg"])
        self.assertEqual(self.client.get("/api/compare?batch="+LAB,headers=AUTH).json["items"],result["items"])
        self.assertEqual(self.client.get("/api/compare?batch="+LAB).status_code,403)
        self.tool("delete_study",**target)
        self.assertFalse(self.tool("list_studies")["items"])
        self.assertEqual(len(self.tool("batch_results",batch_id=LAB)["items"]),4)

    def test_atomic_edit(self):
        self.tool("control_queue",action="pause")
        self.tool("submit_study",**self.study(),batch_id=LAB,seeds=["22","23"])
        waiting=self.tool("list_queue")["items"]
        edits=[dict(task_id=r["id"],edit_id=r["edit_id"],changes=dict(steps=26)) for r in waiting]
        self.tool("edit_tasks",items=[edits[0],dict(edits[1],edit_id=TAB)],error=True)
        self.assertEqual([r["parameters"]["steps"] for r in self.tool("list_queue",include_parameters=True)["items"]],[20,20])
        self.tool("edit_tasks",items=edits)
        self.tool("edit_tasks",items=edits,error=True)
        self.tool("control_queue",action="resume")
        self.wait()
        self.assertEqual([r["sampling"]["steps"] for r in self.runs.values()],[26,26])

    def test_cli_without_browser(self):
        import studio_agent
        def rpc(method,**params):
            reply=self.client.post("/mcp",json=dict(jsonrpc="2.0",id=1,method=method,params=params),headers=PROTO)
            self.assertEqual(reply.status_code,200,reply.json)
            return reply.json["result"]
        with patch.object(studio_agent,"rpc",side_effect=rpc):
            call=studio_agent.call_tool
            draft=call("save_study",{"name":"garden","changes":{"prompt":"garden, sunlight","steps":20}})
            job=dict(workspace_id=draft["id"],revision=draft["revision"],seeds=["42","43"],
                     variants=[dict(name="A",cfg=3),dict(name="B",cfg=5)])
            self.assertEqual(call("preview_study",job)["image_count"],4)
            self.assertFalse(self.runs)
            self.assertTrue(call("submit_study",dict(job,batch_id=BATCH))["created"])
            self.wait()
            self.assertEqual(len(call("batch_results",dict(batch_id=BATCH))["items"]),4)
            self.assertEqual(call("compare_runs",dict(batch_id=BATCH))["compare_path"],"/compare?batch="+BATCH)

    def test_cached_results_not_benchmarked(self):
        from anima_studio.studio_lab import compare
        base=dict(workflow={"seed":0},images=[],metadata={},final_prompt="lake")
        gallery=Mock()
        gallery.get_run.side_effect=lambda name:dict(base,metadata=dict(comfyui=dict(timing=dict(
            execution_s=12 if name=="real" else .01,cached_sampler=name!="real"))))
        result=compare(gallery,self.queue.records,names=["cached","real"])
        self.assertEqual(list(result["timings"].values()),[dict(n=1,median_s=12,p95_s=12)])
        self.assertEqual(result["items"][1]["settings"]["seed"],"0")

    def test_failed_partial_and_retry(self):
        self.failed=True
        request=dict(**self.study(),batch_id=LAB,batch=dict(items=[dict(prompt="lake",count=3)]))
        self.tool("submit_study",**request)
        self.wait()
        job=self.tool("failed_tasks",batch_id=LAB)["items"][0]
        self.assertEqual(job["pending"],2)
        self.assertIn("显存",job["reason"])
        args=dict(task_ids=[job["task_id"]],batch_id=BATCH)
        self.tool("retry_failed",**args,confirm=False,error=True)
        self.assertTrue(self.tool("retry_failed",**args,confirm=True)["created"])
        self.wait()
        self.assertFalse(self.tool("retry_failed",**args,confirm=True)["created"])
        self.tool("retry_failed",task_ids=args["task_ids"],batch_id=SCOPE,confirm=True,error=True)
        self.assertEqual(len(self.runs),3)
        rows=self.tool("batch_results",batch_id=BATCH)["items"]
        self.assertEqual([r["parent"] for r in rows],[job["task_id"]]*2)
        stats=self.tool("performance")
        self.assertEqual(stats["policy"]["window"],1)
        self.assertEqual(len(stats["recent"]),3)
        self.assertEqual(self.client.get("/api/performance",headers=AUTH).json["recent"],stats["recent"])

    def test_measurement_and_policy(self):
        times=performance.NodeTimes({"1":{"class_type":"KSampler"},"2":{"class_type":"VAEDecodeTiled"}})
        times.enter("1",1)
        times.enter("2",4)
        times.enter(None,5.5)
        self.assertEqual(times.times,{"sampling":3,"vae_decode":1.5})
        self.assertEqual(performance.schedule({})["window"],3)
        self.assertEqual(performance.schedule({},2048**2)["window"],2)
        self.assertEqual(performance.schedule(dict(vram_total=2**34,vram_free=2**27))["window"],1)
        gpu=performance.Monitor()
        with patch.object(gpu,"gpu",return_value={"gpu_percent":32}) as read:
            self.assertEqual(gpu.read()["gpu_percent"],32)
            gpu.read()
            read.assert_called_once()


if __name__=="__main__":
    unittest.main()
