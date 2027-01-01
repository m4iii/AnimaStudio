"""Exercise real Studio job routes with no model, file or network access to ComfyUI."""
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from tempfile import TemporaryDirectory
from threading import Event
from unittest.mock import patch, Mock
from uuid import uuid4
import sys, time, json

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"PromptStudio"))
from anima_studio import app_factory as factory
from anima_studio.config import load_config
from anima_studio.prompting import effective_prompt

def wait_for(client,path,phase):
    for _ in range(250):
        obj=client.get(path).get_json()
        if obj.get("phase")==phase:
            return obj
        time.sleep(.01)
    raise AssertionError(obj)

def test_fifo():
    from flask import Flask
    from anima_studio.tasks import register_tasks

    app=Flask(__name__)
    started, release, last = Event(), Event(), Event()
    seen=[]
    def execute(kind, payload, total, report):
        name=payload["final_prompt"]
        seen.append((kind,name,payload["seed"],total))
        report("running",1,20)
        if name=="first":
            started.set()
            assert release.wait(5)
        if name=="fails":
            raise ValueError("test failure")
        if name=="last":
            assert last.wait(5)
        for index in range(total):
            yield dict(final_prompt=name,index=index+1)

    active,_=register_tasks(app,execute,Mock())
    client=app.test_client()
    ids=[uuid4().hex for _ in range(4)]
    paths=["/api/tasks/"+i for i in ids]
    details="/api/tasks/prompts"
    header={"X-Anima-Studio":"queue"}
    def send(n,label):
        return client.post(paths[n]+"?queue=1",json=dict(
            kind="random" if n in (1,3) else "generate",count=2 if n==3 else 1,
            submit_to_comfyui=True,final_prompt=label,seed=str(n),image_width=832,image_height=1216,
            private_field="omit", loras=[{"name":"test", "private_field":"omit"}])).json
    try:
        send(0,"first")
        assert started.wait(3)
        send(1,"remove")
        send(2,"fails")
        snapshot=send(3,"last")
        assert snapshot["phase"]=="pending" and snapshot["elapsed"]==0
        assert [t["id"] for t in snapshot["queue"]]==ids
        assert [t["phase"] for t in active()]==["running","pending","pending","pending"]
        assert all("final_prompt" not in t and "payload" not in t for t in active())
        assert send(3,"changed")["number"]==snapshot["number"]
        assert client.get(details).status_code==403
        assert client.get(details,headers={**header,"Origin":"https://outside.invalid"}).status_code==403
        assert client.get(details,headers={**header,"Sec-Fetch-Site":"cross-site"}).status_code==403
        assert client.get(details,headers=header,environ_base={"REMOTE_ADDR":"192.0.2.1"}).status_code==403
        prompts=client.get(details,headers=header)
        assert prompts.headers["Cache-Control"]=="no-store" and b"omit" not in prompts.data
        assert [prompts.json["items"][key]["final_prompt"] for key in ids]==["first","remove","fails","last"]
        assert set(client.get(details+"?since=3",headers=header).json["items"])==set(ids[2:])
        assert client.post(paths[0]+"/cancel",json={"mode":"pending"}).status_code==409
        for _ in range(2):
            assert client.post(paths[1]+"/cancel",json={"mode":"pending"}).json["phase"]=="cancelled"
        assert client.get(paths[1]).json["results"]==[]
        assert ids[1] not in client.get(details,headers=header).json["items"]
        assert [t["id"] for t in app.test_client().get(paths[0]+"?after=0&queue=1").json["queue"]]==[ids[0],*ids[2:]]
        assert seen==[("generate","first","0",1)]
        release.set()
        assert wait_for(client,paths[0],"done")["completed"]==1
        assert wait_for(client,paths[2],"error")["error"]=="test failure"
        assert wait_for(client,paths[3],"running")["total"]==2
        assert client.post(paths[3]+"/cancel",json={"mode":"pending"}).status_code==409
        assert seen==[("generate","first","0",1),("generate","fails","2",1),("random","last","3",2)]
        last.set()
        assert wait_for(client,paths[3],"done")["completed"]==2
        assert not active()
        assert client.get(details,headers=header).json["items"]=={}
        assert [r["index"] for r in client.get(paths[3]+"?after=1&queue=1").json["results"]]==[2]
    finally:
        release.set()
        last.set()
    print("Studio FIFO, mixed modes, refresh, scoped removal, stable IDs, snapshot isolation and failure recovery passed")

def test_stop(kind, total, mode, *, pending=False, in_flight=False, escalate=False):
    # Simulate the ComfyUI API, including an unrelated prompt on the same server.
    # No image data or real queue is touched.
    started, release, cleared = Event(), Event(), Event()
    submitted, removed, interrupts, saved = [], [], [], []
    current = "mine1" if total == 1 or in_flight else "mine2"
    url = "/api/tasks/" + uuid4().hex
    config = load_config()
    config["comfyui"].update(base_url="http://127.0.0.1:8188", poll_interval_seconds=.005, timeout_seconds=5)

    def response(payload):
        return Mock(ok=True, json=lambda:payload)

    def gate():
        started.set()
        assert release.wait(8)

    def post(path, json, **kwargs):
        if path.endswith("/prompt"):
            assert json["extra_data"]["anima_studio_step_boundary"] is True
            pid = "mine" + str(len(submitted)+1)
            submitted.append(pid)
            if in_flight:
                gate()
            return response({"prompt_id":pid})
        if path.endswith("/queue"):
            assert set(json)=={"delete"} and set(json["delete"])<=set(submitted)
            removed.extend(json["delete"])
            return response({})
        assert path.endswith("/interrupt") and json=={"prompt_id":current} and not pending
        interrupts.append(current)
        return response({})

    def get(path, **kwargs):
        if path.endswith("/queue"):
            cleared.set()
            return response({"queue_running":[[0,"other" if pending else current]],
                             "queue_pending":[[6,"unrelated"]]})
        assert "/history/" in path
        pid = path.rsplit("/",1)[-1]
        if pid == current and not removed:
            gate()
            return response({})
        if pid in interrupts:
            return response({pid:{"status":{"status_str":"error","messages":[["execution_interrupted",{}]]}}})
        if pid in removed and (pid != current or pending or escalate):
            return response({})
        return response({pid:{"outputs":{"9":{"images":[{"filename":"test.png"}]}}}})

    with patch.object(factory, "TagRepository") as tags, patch.object(factory,"RunLog"), \
         patch.object(factory.WorkflowService,"write_prompt",return_value=({},"demo",{"id":"base"})), \
         patch.object(factory.GeneratedAssetStore,"save_run",side_effect=lambda **kw:saved.append(kw["comfy_payload"]["prompt_id"])), \
         patch.object(factory.ComfyUIClient,"status",return_value={"ok":True}), \
         patch("websocket.create_connection",side_effect=OSError()), \
         patch("anima_studio.comfyui.requests.post",side_effect=post), \
         patch("anima_studio.comfyui.requests.get",side_effect=get):
        tags.return_value.catalog.side_effect=dict
        tags.return_value.random_tags.return_value=[{"type":"scene","name":"lake","raw":"lake"}]
        tags.return_value.escape_artist_tags.side_effect=lambda text:text
        app=factory.create_app(config)
        c=app.test_client()
        job={"kind":kind,"count":total,"submit_to_comfyui":True,"final_prompt":"lake"}
        assert c.post(url,json=job).status_code==200
        assert started.wait(4), c.get(url).json
        try:
            c=app.test_client()  # A reloaded page controls only the saved Studio ID.
            assert c.get("/api/catalog").json["task_cancellation"]
            assert c.post(url+"/cancel",json={"mode":"all","prompt_id":"other"}).status_code==400
            assert c.post(url+"/cancel",json={"mode":"all"},headers={"Origin":"https://example.org"}).status_code==403
            assert c.post("/api/tasks/"+uuid4().hex+"/cancel",json={"mode":"all"}).status_code==404
            if total==1:
                assert c.post(url+"/cancel",json={"mode":"remaining"}).status_code==400
            for _ in range(2):
                assert c.post(url+"/cancel",json={"mode":mode}).json["cancel_mode"]==mode
            assert c.get(url).json["phase"]=="cancelling"
        finally:
            release.set()
        if escalate:
            assert cleared.wait(3)
            assert c.post(url+"/cancel",json={"mode":"all"}).json["cancel_mode"]=="all"
            assert c.post(url+"/cancel",json={"mode":"remaining"}).json["cancel_mode"]=="all"
        finished=wait_for(c,url,"cancelled")
        assert not c.get("/api/catalog").json["active_tasks"]
        assert c.get(url+"?after="+str(len(saved))).json["results"]==[]
        assert c.post(url,json=job).json==finished
        assert c.post(url+"/cancel",json={"mode":"all"}).json["phase"]=="cancelled"
        # One ticket finished. At most three more may be outstanding even for 100 frames.
        assert len(submitted)==(1 if in_flight else min(2,total) if kind=="random" else min(total,4))
        assert sorted(removed)==sorted(submitted[submitted.index(current):])
        assert interrupts==([current] if not pending and (mode=="all" or escalate) else [])
        assert saved==(["mine1"] if current=="mine2" else [])+([current] if mode=="remaining" and not escalate and not pending else [])
        assert [r["comfyui"]["prompt_id"] for r in finished["results"]]==saved
        assert finished["completed"]==len(saved) and not finished["error"]

def test_stop_after_image_progress():
    """Verify the second image on both queue transports without using ComfyUI."""
    from flask import Flask
    from anima_studio.tasks import register_tasks

    ready, release = Event(), Event()
    reports = []
    now = [100.0]

    def execute(kind, payload, total, report):
        report("running", 30, 30, 1)
        now[0] += 60
        yield {"index": 1}
        now[0] += 12
        report("running", 9, 30, 2)
        reports.append(report)
        ready.set()
        assert release.wait(5)
        yield {"index": 2}
        report.control.check()
        raise AssertionError("the third image must not start")

    app = Flask(__name__)
    register_tasks(app, execute, Mock())
    client = app.test_client()
    queue = app.extensions["studio_queue"]
    path = "/api/tasks/" + uuid4().hex
    with patch("anima_studio.tasks.monotonic", side_effect=lambda: now[0]):
        try:
            client.post(path, json=dict(kind="generate", count=3, submit_to_comfyui=True, final_prompt="lake"))
            assert ready.wait(3)
            assert client.post(path+"/cancel", json={"mode": "remaining"}).status_code == 200
            row = queue.stream_state(True, "")["items"][0]
            assert row["elapsed"] == 72 and row["total"] == 3 and row["completed"] == 1
            assert row["image_progress"] == dict(step=9, steps=30, elapsed=12)
            now[0] += 10
            reports[0]("running", 24, 30)
            partial = queue.stream_state(False, "")["item"]["image_progress"]
            assert partial == dict(step=24, steps=30, elapsed=22)
            reports[0]("running")
            assert client.get(path+"?queue=1").json["queue"][0]["image_progress"] == partial
        finally:
            release.set()
        receipt = wait_for(client, path, "cancelled")
        assert receipt["completed"] == 2 and receipt["total"] == 3
        assert "image_progress" not in receipt

def run():
    test_fifo()
    test_stop_after_image_progress()
    test_stop("generate",1,"all")
    test_stop("generate",4,"remaining")
    test_stop("generate",4,"all")
    test_stop("generate",4,"all",pending=True)
    test_stop("generate",100,"all",pending=True)
    test_stop("generate",4,"all",in_flight=True)
    test_stop("random",4,"all")
    test_stop("random",4,"remaining")
    test_stop("random",4,"remaining",escalate=True)
    print("Scoped manual/random cancellation, in-flight acknowledgement, remaining, escalation, replay and unrelated queue isolation passed")
    assert effective_prompt("sky, (LONG_HAIR:1.4), very long hair, rain", "long hair, (rain:0.7)")=="sky, very long hair"
    assert effective_prompt("rain，rainbow\n(sky:1.4), blue sky", "rain, sky")=="rainbow, blue sky"
    assert effective_prompt("1boy, 3boys, 6+boys, 1girl", "1boy, multiple boys")=="1girl"
    assert effective_prompt("rain, (rain:1.1)", "rain")==""
    with patch.object(factory,"TagRepository") as tags, patch.object(factory,"RunLog"), \
         patch.object(factory.WorkflowService,"write_prompt",return_value=({},"demo",{"id":"base"})), \
         patch.object(factory.GeneratedAssetStore,"save_run",return_value={"dir":"demo"}), \
         patch.object(factory.ComfyUIClient,"generate") as generate:
        tags.return_value.escape_artist_tags.side_effect=lambda s:s
        tags.return_value.random_tags.return_value=[{"name":"lake","raw":"lake","type":"scene"}]
        app=factory.create_app(load_config())
        for kind,n in (("generate",1),("random",3)):
            gate=Event()
            count=[]
            def handle(workflow,report):
                count.append(True)
                if len(count)==n:
                    report("running",12,28)
                    assert gate.wait(10)
                return {"prompt_id":str(len(count)), "submitted":True, "images":[]}
            generate.side_effect=handle
            base="/api/tasks/"+uuid4().hex
            payload={"kind":kind,"submit_to_comfyui":True,"count":n,"final_prompt":"lake","raw_prefix":"safe"}
            c=app.test_client()
            assert c.get(base).status_code==404
            assert c.post(base,json=payload).status_code==200
            r=wait_for(c,base,"running")
            assert r["step"]==12 and r["steps"]==28 and r["completed"]==n-1, r
            c=app.test_client()
            assert c.post(base,json=payload).status_code==200
            assert c.get(base+"?after="+str(n-1)).json["results"]==[]
            gate.set()
            result=wait_for(c,base,"done")
            assert result["completed"]==n==len(count)
            assert result["elapsed"]>=r["elapsed"]
            assert c.get(base+"?after="+str(n-1)).json["results"]==result["results"][-1:]
            assert result["results"][0]["metadata"]["prompt_parts"]["raw_prefix"]=="safe"
            assert c.get(base).json==result
        base="/api/tasks/"+uuid4().hex
        generate.side_effect=[{"submitted":True,"images":[]},ValueError("stopped")]
        c.post(base,json=payload)
        failed=wait_for(c,base,"error")
        assert failed["completed"]==1 and failed["error"]=="stopped"
        assert c.post("/api/tasks/invalid",json=payload).status_code==400
        print("Manual and batch: refresh, idempotence, elapsed time, partial replay and failure passed")
    with patch("websocket.create_connection") as ws, patch("anima_studio.comfyui.requests.get") as http:
        http.return_value.json.side_effect=[{},{"mine":{"ready":True}}]
        ws.return_value.recv.side_effect=[json.dumps({"type":"progress","data":{"prompt_id":pid,"value":5,"max":10}}) for pid in ("other","mine")]+[ConnectionError()]
        report=Mock()
        got=factory.ComfyUIClient({},Mock())._wait_for_history("http://127.0.0.1:8188","mine",1,.1,report,"demo")
        assert got["ready"] and report.call_args_list[0].args==("running",5,10) and report.call_count==2
        print("Isolated sampling progress and history fallback passed")

    with patch("websocket.create_connection") as ws, patch("anima_studio.comfyui.requests.get") as http:
        # A different job's completion must not wake ours. A missed history
        # lookup must keep waiting, even after our terminal event.
        http.return_value.json.side_effect=[{}, {}, {"mine":{"ready":True}}]
        messages = [
            ("executing", {"prompt_id":"other","node":None}),
            ("executing", {"prompt_id":"mine","node":"20"}),
            ("execution_success", {"prompt_id":"mine"}),
            ("executing", {"prompt_id":"mine","node":None}),
        ]
        polls=[]
        def receive():
            polls.append(http.call_count)
            if not messages:
                raise ConnectionError()
            kind, info=messages.pop(0)
            return json.dumps({"type":kind,"data":info})
        ws.return_value.recv.side_effect=receive
        got=factory.ComfyUIClient({},Mock())._wait_for_history("http://127.0.0.1:8188","mine",2,1,Mock(),"demo")
        assert got["ready"] and polls==[1,1,1,1,2] and http.call_count==3
        print("Completion wakes only the matching history lookup and keeps the polling fallback")

    with TemporaryDirectory(dir=Path(__file__).resolve().parents[1]/"Runtime") as temp, \
         patch.object(factory, "TagRepository") as repo, patch.object(factory,"RunLog"), \
         patch.object(factory.ComfyUIClient, "status", return_value={"ok":True}), \
         patch.object(factory.ComfyUIClient, "submit") as submit, \
         patch.object(factory.ComfyUIClient, "collect") as collect, \
         patch("anima_studio.local_controls.available",return_value=["A.safetensors","B.safetensors"]):
        config=load_config()
        for option in config["workflow"]["options"]:
            option["output"]=str(Path(temp)/(option["id"]+".json"))
        config["data"]["generated_dir"]=str(Path(temp)/"outputs")
        repo.return_value.catalog.side_effect=dict
        repo.return_value.escape_artist_tags.side_effect=lambda s:s
        app=factory.create_app(config)
        c=app.test_client()
        pending=[]
        gate=Event()
        def put(graph, tracked=True):
            pending.append(graph)
            return len(pending)
        def take(ticket,report):
            if ticket==1:
                assert len(pending)==3
                report("running",3,22)
                assert gate.wait(10)
            return {"submitted":True,"prompt_id":str(ticket),"images":[]}
        submit.side_effect=put
        collect.side_effect=take
        stack=[dict(name="A.safetensors",strength_model=0.45,enabled=True),
               dict(name="B.safetensors",strength_model=-0.1,enabled=False)]
        payload=dict(kind="generate",submit_to_comfyui=True,workflow_id="custom",count=3,
                     final_prompt="lake, sun",loras=stack,steps=22,cfg=3.5,image_width=768,image_height=1152)
        url="/api/tasks/"+uuid4().hex
        for value in [0,-1,1.2,True,101,"3"]:
            assert c.post(url,json={**payload,"count":value}).status_code==400
        assert c.post(url,json=payload).status_code==200
        wait_for(c,url,"running")
        active=c.get("/api/catalog").json["active_tasks"]
        assert len(active)==1 and active[0]["total"]==3 and url.endswith(active[0]["id"])
        assert c.post(url,json=payload).status_code==200 and submit.call_count==3
        gate.set()
        done=wait_for(c,url,"done")
        assert done["total"]==done["completed"]==3
        assert [r["index"] for r in done["results"]]==[1,2,3]
        assert len({r["workflow"]["seed"] for r in done["results"]})==3
        for f in (Path(temp)/"outputs").glob("*/metadata.json"):
            data=json.loads(f.read_bytes())
            wf=data["workflow"]
            assert wf["loras"]==stack and "negative_prompt" in wf
            assert wf["components"]["sampler_name"] and wf["count"]==3
            assert data["workflow_graph"]==pending[int(data["comfyui"]["prompt_id"])-1]
        assert not c.get("/api/catalog").json["active_tasks"]
        url="/api/tasks/"+uuid4().hex
        collect.side_effect=lambda ticket, report: (_ for _ in ()).throw(ValueError("item2")) if ticket==5 else take(ticket,report)
        locked={**payload,"seed":"18446744073709551615","negative_prompt":""}
        assert c.post(url,json=locked).status_code==200
        partial=wait_for(c,url,"error")
        assert [r["index"] for r in partial["results"]]==[1,3] and "item2" in partial["error"]
        assert all(r["workflow"]["seed"]==locked["seed"] and r["workflow"]["negative_prompt"]=="" for r in partial["results"])
        with ThreadPoolExecutor(1) as pool:
            gate.clear()
            started=Event()
            def legacy(ticket,report):
                started.set()
                assert gate.wait(10)
                return take(ticket,report)
            collect.side_effect=legacy
            original=pool.submit(app.test_client().post, "/api/generate", json={**payload,"count":1})
            assert started.wait(3)
            entry=c.get("/api/catalog").json["active_tasks"][0]
            assert entry["kind"]=="generate" and entry["total"]==1
            gate.set()
            resumed=wait_for(c,"/api/tasks/"+entry["id"],"done")
            assert original.result().json["comfyui"]==resumed["results"][0]["comfyui"]
        assert len(pending)==7
        entry={"id":"sky","type":"scene","name":"Sky","raw":"lake, rain, trees"}
        demo=dict(tags=[entry],final_prompt="sun, lake, trees, glow",positive_source="sun, lake, rain, trees, glow",
                  negative_prompt="rain",raw_prefix="sun",extra_direction="glow",workflow_id="base",submit_to_comfyui=False)
        from anima_studio.workspace import clean_settings
        from anima_studio.local_controls import normalize_setting,parse_seed
        limits=c.get("/api/catalog").json["generation_limits"]
        assert limits["max_seed"]==str(2**64-1)
        for key,(lo,hi) in limits["bounds"].items():
            for value in (lo,hi):
                assert normalize_setting(key,value)==clean_settings({key:value})[key]==value
            for value in (lo-1,hi+1,True,float("nan")):
                for fn in (lambda:normalize_setting(key,value),lambda:clean_settings({key:value})):
                    try: fn()
                    except ValueError: pass
                    else: raise AssertionError((key,value))
        assert parse_seed("0")==0 and parse_seed(limits["max_seed"])==2**64-1
        for route in ("/api/random-batch","/api/random-batch-stream","/api/tasks/"+uuid4().hex):
            for value in (-1,0,True,1.25,"wrong"):
                assert c.post(route,json=dict(demo,kind="random",count=value)).status_code==400
        demo.update(seed="0",cfg=0,steps=11)
        manual=c.post("/api/generate",json=demo).json
        assert manual["final_prompt"]==demo["final_prompt"] and manual["tags"]==[entry]
        assert manual["prompt_parts"]["positive_source"]==demo["positive_source"]
        body=dict(demo,final_prompt=demo["positive_source"])
        assert c.post("/api/prepare-prompt",json=body).json["final_prompt"]==demo["final_prompt"]
        repo.return_value.random_tags.return_value=[entry]
        batch=c.post("/api/random-batch",json=dict(demo,count=2)).json["results"]
        assert len(batch)==2 and all(r["final_prompt"]==demo["final_prompt"] for r in batch)
        assert all(r["prompt_parts"]["positive_source"]==demo["positive_source"] and r["tags"]==[entry] for r in batch)
        streamed=[json.loads(line) for line in c.post("/api/random-batch-stream",json=demo).data.splitlines()]
        assert streamed[-1]["type"]=="done"
        job="/api/tasks/"+uuid4().hex
        assert c.post(job,json=dict(demo,kind="random")).status_code==200
        replay=wait_for(c,job,"done")["results"][0]
        for other,count in [(batch[0],2),(batch[1],2),(streamed[0]["result"],1),(replay,1)]:
            assert other["workflow"]==dict(manual["workflow"],count=count)
            for key in ("sampling","image_size","selected_tags","prompt_parts","final_prompt"):
                assert other[key]==manual[key],key
        assert manual["workflow"]["seed"]=="0" and manual["sampling"]["cfg"]==0
        assert c.post("/api/generate",json=dict(demo,positive_source="rain",final_prompt="")).json["final_prompt"]==""
        assert len(pending)==7
        print("Negative exclusion, full metadata, empty effective prompt and random work passed")
        print("Manual queue, true fan-out, random/fixed seeds, partial failure, saved graph, LoRA metadata and legacy refresh passed")

if __name__=="__main__":
    run()
