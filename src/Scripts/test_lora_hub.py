"""Offline Studio integration. No production weights or launch settings are changed."""
import json
import io
import shutil
from pathlib import Path
import sys
import tempfile
import time
from unittest.mock import MagicMock, Mock, patch
import sqlite3

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"PromptStudio"))
from anima_studio import local_controls as controls
from anima_studio import civitai_previews as photos
from anima_studio import civitai_direct as direct
from anima_studio.civitai_credential import CredentialError
from anima_studio.comfyui import ComfyUIClient, generation_timing
from anima_studio.run_log import RunLog
from anima_studio.lora_hub import Hub, Artists, digest, records, DirectError
from anima_studio.civitai_direct import transfer_error
from anima_studio.app_factory import create_app
from anima_studio.config import load_config
from anima_studio.generated_assets import GeneratedAssetStore

MOCK_WEBP=b"RIFF\x0c\x00\x00\x00WEBPVP8Ltest"

def test_key_transport(tmp):
    secret="only_a_local_test_key"
    class Pipe(io.BytesIO):
        def close(self):
            self.sent=self.getvalue()
            super().close()
    pipe=Pipe()
    dest=tmp/"simulation"
    dest.write_bytes(b"test")
    process=MagicMock()
    process.__enter__.return_value=process
    process.wait.return_value=process.poll.return_value=0
    process.stdin=pipe
    process.stdout=io.BytesIO(json.dumps(dict(state="done",direct=True,path=str(dest),done=4)).encode())
    opts=dict(maximum=4,timeout=10,api_key=secret)
    with patch.object(direct,"check_route") as guard, patch.object(direct.subprocess,"Popen",return_value=process) as start:
        for url in ["https://image.civitai.com/api/download/models/123","https://civitai.red/api/v1/models",
                    "https://civitai.red/api/download/models/12?token=invalid","https://civitai.red.invalid/api/download/models/12"]:
            try: direct.fetch(url,tmp,**opts)
            except DirectError: pass
            else: raise AssertionError("credential sent to wrong endpoint")
        start.assert_not_called()
        assert direct.fetch("https://civitai.red/api/download/models/12?type=Model&format=SafeTensor",tmp,**opts)==dest
        guard.assert_called_once()
        assert secret not in repr(start.call_args)
        assert "--civitai-key-stdin" in start.call_args.args[0]
        assert pipe.sent==secret.encode()+b"\n" and pipe.closed
    print("Restricted download URL, route guard, stdin only and no key in argv or environment passed")

def test_manager(tmp):
    assert transfer_error("服务器返回 HTTP 401，请检查链接").reason=="auth"
    assert transfer_error("服务器返回 HTTP 403，请检查链接").reason=="forbidden"
    assert transfer_error("TLS connection handshake failed").reason=="tls"
    assert transfer_error("file 40120").reason=="network"
    # This fixture exercises the parser without real model weights.
    file=tmp/"fixture.safetensors"
    header=json.dumps({"blocks.0.q.lora_A.weight":{"shape":[2,4]},
                       "blocks.0.q.lora_B.weight":{"shape":[8,2]}}).encode()
    file.write_bytes(len(header).to_bytes(8,"little")+header+bytes(1024*1024))
    sha=digest(file)
    artists=[dict(type="artist",id="a",name="example one"),dict(type="artist",id="b",name="example")]
    sample=dict(type="image",nsfwLevel=1,url="https://image.civitai.com/p/12345678-90ab-cdef-1234-fedcba987654/450.jpg")
    def model(version=12,base="Anima",checksum=sha):
        weight=dict(id=14,name="sample.safetensors",type="Model",hashes={"SHA256":checksum},
                    sizeKB=file.stat().st_size/1024,downloadUrl=f"https://civitai.com/api/download/models/{version}")
        return dict(id=11,name="Example One - Artist Style",type="LORA",tags=["style"],modelVersions=[
            dict(id=version,baseModel=base,files=[weight],images=[sample],trainedWords=["@example_one"])])
    labels=Artists(artists)
    bad=model()
    bad["modelVersions"][0]["files"][0]["downloadUrl"]="https://example.org/api/download/models/12"
    assert not list(records([model(base="Krea 2"),model(base="AnimaXL"),bad,model(checksum="not-a-hash")],labels))
    assert list(records([model()],labels))[0]["artists"]=={"a":"触发词完全匹配"}
    assert not labels.matches("example onee",[],[])
    calls=[]
    def transport(url,folder,**kwargs):
        calls.append(url)
        dest=Path(folder)/"file"
        if "/api/v1/models" in url:
            dest.write_text(json.dumps({"items":[model(),model(base="SDXL"),model(13,checksum="0"*64),
                                                  model(15,checksum="f"*64)]}),encoding="utf8")
        elif url.startswith("https://image."):
            dest.write_bytes(MOCK_WEBP)
        elif url.endswith("/15"):
            kwargs["cancel"].wait(4)
            raise DirectError("cancelled")
        else:
            kwargs["notify"](64,0,12)
            shutil.copyfile(file,dest)
        return dest

    library=tmp/"library"
    with patch.object(controls,"LORAS",library),patch.object(ComfyUIClient,"status",return_value={"ok":True}):
        credential=Mock()
        secrets={}
        credential.saved.side_effect=lambda: bool(secrets)
        credential.load.side_effect=lambda: secrets.get("key")
        credential.save.side_effect=lambda key: secrets.update(key=key)
        credential.delete.side_effect=secrets.clear
        with patch("anima_studio.lora_hub.CivitaiCredential",return_value=credential):
            app=create_app(load_config())
        fallback=Mock(side_effect=AssertionError("Unexpected proxy request"))
        manager=Hub(artists,root=tmp/"hub",loras=library,transport=transport,photo_fallback=fallback)
        app.extensions["studio_loras"]=manager
        client=app.test_client()
        def post(path,code=200,**kw):
            r=client.post("/api/loras/"+path,json=kw,headers={"X-Anima-Studio":"loras"})
            assert r.status_code==code,(r.status_code,r.data[:200])
            return r.json
        def wait(job):
            for _ in range(250):
                status=manager.jobs.snapshot(job["id"])
                if status["status"] in {"completed","failed","cancelled"}:
                    return status
                time.sleep(.04)
            raise AssertionError("worker timeout")
        try:
            assert client.post("/api/loras/jobs",json={"key":"12-14"}).status_code==403
            post("jobs",400,key="https://example.org")
            assert len(post("search",artist="a")["items"])==3
            assert len(post("search",artist="a")["items"])==3
            assert len(calls)==1
            assert client.get("/api/loras/catalog?artist=b").json["items"]==[]
            hit=client.get("/api/loras/catalog?artist=a").json["items"][0]
            with client.get(hit["preview"]) as r:
                assert r.status_code==200 and r.content_type=="image/webp"
                assert r.headers['X-Anima-Preview-Source']=="direct"
            with client.get(hit["preview"]) as r:
                assert r.data==MOCK_WEBP and r.headers['X-Anima-Preview-Source']=="cache"
            fallback.assert_not_called()
            assert len(calls)==2
            def fail_direct(*args,**kwargs):
                raise DirectError("Direct failed")
            with patch.object(manager,"fetch",side_effect=fail_direct) as attempted:
                post("search",503,q="new search",refresh=True)
                failure=wait(post("jobs",key="12-14"))
                assert failure["status"]=="failed" and "Direct failed" in failure["error"]
                assert len(attempted.call_args_list)==2
                assert "/api/v1/models" in attempted.call_args_list[0].args[0]
                assert "/api/download/models/12" in attempted.call_args_list[1].args[0]
                fallback.assert_not_called()
            media=manager.lookup(hit["key"])["media"]
            cached=manager.photos/(media+".img")
            cached.write_bytes(b"truncated")
            routes=[]
            def no_direct(url,folder,**kw):
                routes.append(url)
                raise DirectError("timeout")
            def image_only(image_id,folder,*,alternate):
                assert image_id==media
                routes.append("proxy backup" if alternate else "proxy image")
                path=Path(folder)/"from-clash"
                path.write_bytes(MOCK_WEBP)
                return path
            with patch.object(manager,"fetch",side_effect=no_direct), patch.object(manager,"photo_fallback",side_effect=image_only):
                with client.get(hit["preview"]) as r:
                    assert r.status_code==200 and r.headers["X-Anima-Preview-Source"]=="clash"
                with client.get(hit["preview"]+"&retry=1") as r:
                    assert r.data==MOCK_WEBP and r.headers["X-Anima-Preview-Source"]=="cache"
                assert routes==[*photos.preview_urls(media),"proxy image"]
                assert manager.catalog(artist="a")[0]["preview_cached"]
            cached.write_bytes(b"stale")
            with patch.object(manager,"fetch",side_effect=fail_direct) as d, patch.object(manager,"photo_fallback",side_effect=fail_direct) as f:
                assert client.get(hit["preview"]).status_code==503
                assert client.get(hit["preview"]).status_code==503
                assert d.call_count==f.call_count==2
                assert cached.read_bytes()==b"stale"
            with client.get(hit["preview"]+"&retry=1") as r:
                assert r.status_code==200 and r.headers["X-Anima-Preview-Source"]=="direct"
            fallback.assert_not_called()
            print("Cache, repair, DIRECT before Clash, retry and search/model failure isolation passed")
            # Searches omit higher-rated images. Retain a verified local association
            # for the same file only; a different file must not inherit it.
            check=model(19)
            check["modelVersions"][0]["images"]=[]
            manager.ingest({},dict(items=[check]))
            review=manager.lookup("19-14")
            review.update(media=media,preview_level=4,preview_minor=False,preview_reviewed=True)
            with sqlite3.connect(manager.db) as con:
                con.execute("UPDATE files SET data=? WHERE key=?",(json.dumps(review),"19-14"))
            con.close()
            manager.ingest({},dict(items=[check]))
            assert manager.lookup("19-14")["media"]==media
            assert manager.lookup("19-14")["preview_level"]==4
            check["modelVersions"][0]["files"][0]["hashes"]["SHA256"]="9"*64
            manager.ingest({},dict(items=[check]))
            assert not manager.lookup("19-14")["media"]
            print("Reviewed image survives same-file refresh and stays scoped to one version and digest")
            cancelled=post("jobs",key="15-14")
            assert post("jobs",key="15-14")["id"]==cancelled["id"]
            assert post("jobs/dismiss",ids=[cancelled["id"]])["removed"]==0
            post("jobs/dismiss",400,ids=[])
            post("jobs/dismiss",400,ids=["../jobs.json"])
            post("jobs/"+cancelled["id"]+"/cancel")
            assert wait(cancelled)["status"]=="cancelled"
            invalid=wait(post("jobs",key="13-14"))
            assert "SHA-256" in invalid["error"],invalid
            assert controls.available()==[]
            again=wait(post("jobs",key="13-14"))
            assert again["status"]=="failed"
            assert manager.jobs.snapshot(invalid["id"])["status"]=="not_found"
            assert post("jobs/dismiss",ids=[again["id"],cancelled["id"]],failedOnly=True)["removed"]==1
            assert manager.jobs.snapshot(cancelled["id"])["status"]=="cancelled"
            assert post("jobs/dismiss",ids=[cancelled["id"]])["removed"]==1
            assert manager.jobs.snapshot(cancelled["id"])["status"]=="not_found"
            token="only_a_local_test_key"
            protected="/api/loras/jobs/authorized"
            headers={"X-Anima-Studio":"loras","Origin":"http://localhost","Sec-Fetch-Site":"same-origin"}
            body=dict(key="12-14",apiKey=token)
            vault="/api/loras/credential"
            stored=dict(key="12-14",useSaved=True)
            def manage(action,code=200,**kwargs):
                r=client.post(vault,headers=headers,json=dict(action=action,**kwargs))
                assert r.status_code==code and r.cache_control.no_store
                assert token not in r.get_data(as_text=True)
                if code==200:
                    assert r.json==dict(saved=bool(secrets))
                return r.json
            for extra in ({"Origin":"https://example.org"},{"Sec-Fetch-Site":"cross-site"},{"X-Anima-Studio":""}):
                assert client.post(protected,json=body,headers={**headers,**extra}).status_code==403
                assert client.post(vault,json=dict(action="delete"),headers={**headers,**extra}).status_code==403
            assert client.post(vault,json=dict(action="status"),headers={"X-Anima-Studio":"loras"}).status_code==403
            assert client.post(vault,json=dict(action="status"),headers=headers,environ_overrides={"REMOTE_ADDR":"10.0.0.1"}).status_code==403
            assert client.get(vault,headers=headers).status_code==405
            assert not credential.mock_calls
            assert not manage("status")["saved"]
            manage("load",400)
            manage("save",400,apiKey="bad key")
            with patch.object(credential,"save",side_effect=CredentialError("模拟保存失败")):
                manage("save",503,apiKey=token)
            assert not secrets
            manage("save",apiKey=token)
            assert manage("status")["saved"] and secrets["key"]==token
            manage("save",apiKey=token+"2")
            assert secrets["key"]==token+"2"
            manage("save",400,apiKey=None)
            assert secrets["key"]==token+"2"
            assert client.post(protected,json={**stored,"apiKey":token},headers=headers).status_code==400
            manage("delete")
            assert not manage("status")["saved"]
            assert client.post(protected,json=stored,headers=headers).status_code==409
            print("Local-only credential management, replacement, deletion, errors and no secret readback passed")
            assert client.post(protected,json=body,headers=headers,environ_overrides={"REMOTE_ADDR":"10.0.0.1"}).status_code==403
            assert client.post(protected,json={**body,"apiKey":"wrong\nvalue"},headers=headers).status_code==400
            with patch.object(manager,"fetch",side_effect=DirectError("HTTP 401 "+token,"auth")) as refused:
                denied=wait(client.post(protected,json=body,headers=headers).json)
                assert denied["reason"]=="auth" and denied["used_auth"] and token not in str(denied)
                assert refused.call_args.kwargs["api_key"]==token
            assert token not in (manager.root/"jobs.json").read_text(encoding="utf8")
            assert not secrets
            manage("save",apiKey=token)
            with patch.object(manager,"fetch",wraps=transport) as authorized:
                response=client.post(protected,json=stored,headers=headers)
                assert response.status_code==200 and response.cache_control.no_store
                done=wait(response.json)
                assert authorized.call_args.kwargs["api_key"]==token
            manage("delete")
            assert manager.jobs.snapshot(denied["id"])["status"]=="not_found"
            assert token not in (manager.root/"jobs.json").read_text(encoding="utf8")
            assert token not in str(client.get("/api/loras/jobs").json)
            fallback.assert_not_called()
            print("Local authorization, refusal, retry, dispatch and credential-free history passed")
            assert done["status"]=="completed",done
            name=done["filename"]
            assert (library/name).with_suffix(".json").is_file()
            assert client.get("/api/loras").json["items"]==[name]
            info=client.get("/api/loras/catalog").json["local_details"][name]
            assert info["path"]==str((library/name).resolve())
            sha=digest(library/name)
            photos_dir=manager.root/"local"
            photos_dir.mkdir()
            shot=photos_dir/(sha+".img")
            shot.write_bytes(MOCK_WEBP)
            (photos_dir/(sha+".json")).write_text(json.dumps(dict(sha=sha,photo_sha=digest(shot),
                preview_level=1,model_id=11,version_id=12,name="Example",version="v1")))
            info=client.get("/api/loras/catalog").json["local_details"][name]
            assert info["preview_cached"] and info["name"]=="Example"
            with client.get(info["preview"]) as example:
                assert example.data==MOCK_WEBP and example.mimetype=="image/webp"
            shot.write_bytes(b"invalid")
            assert client.get(info["preview"]).status_code==404
            assert client.get("/api/loras/local-preview/invalid").status_code==404
            with patch.object(controls.subprocess,"Popen") as launch:
                path="/api/loras/reveal"
                assert client.post(path,headers={**headers,"Origin":"https://example.org"},json=dict(filename=name)).status_code==403
                for badname in ["../file.safetensors",str(library/name),"no.txt",None,{}]:
                    assert client.post(path,headers=headers,json={"filename":badname}).status_code==400
                launch.assert_not_called()
                assert client.post(path,headers=headers,json=dict(filename=name)).status_code==200
                assert launch.call_args.args[0][1:]==["/select,",str((library/name).resolve())]
                assert launch.call_args.kwargs.get("shell") is False
            print("Verified local image mapping, full paths, reveal confinement and no arbitrary shell/paths")
            before=len(calls)
            assert wait(post("jobs",key="12-14"))["filename"]==name and len(calls)==before
            assert post("jobs/dismiss",ids=[done["id"]])["removed"]==1
            assert (library/name).is_file() and digest(library/name)==sha
            headers={"X-Anima-Studio":"loras","Content-Type":"application/octet-stream"}
            upload="/api/loras/import/12-14"
            assert client.put(upload,data=b"test").status_code==403
            assert client.put(upload,headers={**headers,"Origin":"https://example.org"},data=b"test").status_code==403
            assert client.put(upload,headers=headers,data=b"test").status_code==400
            assert client.put("/api/loras/import/13-14",headers=headers,data=file.read_bytes()).status_code==400
            assert client.put(upload,headers=headers,data=file.read_bytes()).json["filename"]==name
            assert digest(library/name)==sha and len(calls)==before
            print("Single/bulk history removal, active-job protection, retry, origin, hash and import passed")
            wf=json.loads((ROOT/"Workflows/custom.json").read_bytes())
            controls.bind_loras(wf,"custom",[dict(name=name,enabled=True,strength_model=.7)])
            assert wf["27"]["class_type"]=="LoraLoaderModelOnly"
            assert wf["27"]["inputs"]==dict(model=["23",0],lora_name=str(Path(name)),strength_model=.7)
            assert wf["24"]["inputs"]["model"]==["27",0]
        finally:
            manager.pool.shutdown(wait=True)
    print("Anima filtering, exact matches, cache, cancel, digest, installation, reuse and workflow binding passed")


def test_only_images(tmp):
    media="12345678-90ab-cdef-1234-fedcba987654"
    blob="https://blobs-b2.civitai.com/file/blobs-managed-public/"+"A"*26+".webp"
    def response(status,location="",size=len(MOCK_WEBP)):
        reply=MagicMock()
        reply.__enter__.return_value=reply
        reply.status=status
        reply.length=size
        reply.read.side_effect=[MOCK_WEBP,b""]
        reply.getheader.side_effect=lambda key,default="": {"Location":location,"Content-Type":"image/webp"}.get(key,default)
        return reply

    def blocked(function):
        try:
            function()
        except (ValueError,DirectError):
            return
        raise AssertionError("Expected a rejected request")

    with patch.object(photos,"clash_port",return_value=7897), patch.object(photos.http.client,"HTTPSConnection") as connect:
        for key in (None,"","https://civitai.red/api/download/models/1",media+"/extra",media+"?"):
            blocked(lambda: photos.clash_thumbnail(key,tmp))
        connect.assert_not_called()
        for item in ("https://civitai.red/api/download/models/1",blob+"?url=elsewhere",
                     blob.replace(".webp",".safetensors"),blob.replace("civitai.com","example.org")):
            connect.reset_mock()
            connect.return_value.getresponse.return_value=response(301,item)
            blocked(lambda: photos.clash_thumbnail(media,tmp))
            assert connect.call_count==1 and not (tmp/"preview.part").exists()
        connect.return_value.getresponse.return_value=response(200,size=photos.MAX_PHOTO+1)
        blocked(lambda: photos.clash_thumbnail(media,tmp))
        assert not (tmp/"preview.part").exists()
        connect.reset_mock()
        connect.return_value.getresponse.side_effect=[response(301,blob),response(200)]
        assert photos.clash_thumbnail(media,tmp).read_bytes()==MOCK_WEBP
        assert [call.args for call in connect.call_args_list]==[("127.0.0.1",7897)]*2
        assert [call.args for call in connect.return_value.set_tunnel.call_args_list]==[
            ("image.civitai.com",443),("blobs-b2.civitai.com",443)]
    print("Thumbnail-only Clash scope, allowed CDN redirect, size checks and rejected model links passed")


def test_timing(tmp):
    log_file=tmp/"test-timing.jsonl"
    log=RunLog(timing_log=log_file)
    history={"status":{"messages":[["execution_start",{"timestamp":10050}],["execution_success",{"timestamp":13951}]]},
             "prompt":[0,"test",{},{"create_time":10000}],"outputs":{"20":{"images":[{"filename":"test.png"}]}}}
    assert generation_timing({})=={}
    assert generation_timing(history)=={"queue_s":.05,"execution_s":3.901}
    api=ComfyUIClient({},log)
    with patch("anima_studio.comfyui.requests.post",return_value=Mock(ok=True,json=lambda:{"prompt_id":"test"})), \
         patch.object(api,"_wait_for_history",return_value=history):
        result=api.generate({})
    assert log.list()[0]["details"]["timing"]["execution_s"]==3.901
    saved=RunLog(timing_log=log_file)
    assert saved.list()[0]["details"]["timing"]==result["timing"]
    store=GeneratedAssetStore({"data":{"generated_dir":str(tmp/"gallery")}},saved)
    result["images"]=[]
    store.save_run(final_prompt="",mode="raw",selected_tags=[],workflow_path="",comfy_payload=result)
    assert store.list_runs()["items"][0]["metadata"]["comfyui"]["timing"]==result["timing"]
    print("Queue / execution separation, log persistence and generated metadata passed")


def test_prompt_parts(tmp):
    cfg=load_config()
    cfg['data']['generated_dir']=str(tmp/"drafts")
    with patch.object(ComfyUIClient,"status",return_value={"ok":True}), \
         patch("anima_studio.app_factory.WorkflowService.write_prompt") as writer:
        writer.return_value=({},'fixture.json',dict(id="fixture",negative_prompt="grain"))
        client=create_app(cfg).test_client()
        draft=dict(raw_prefix="prefix",extra_direction="mountains",final_prompt="hand edited prompt",
                   negative_prompt="grain",tags=[dict(id="1",name="Coat",type="clothing",raw="coat, blue")],
                   submit_to_comfyui=False)
        result=client.post('/api/generate',json=draft)
        assert result.status_code==200,result.data[:100]
        assert writer.call_args.kwargs['controls']['negative_prompt']=="grain"
        saved=client.get('/api/generated').json["items"][0]
        assert saved["metadata"]["prompt_parts"]=={"raw_prefix":"prefix","extra_direction":"mountains"}
        assert saved['metadata']['tags'][0]['raw']=='coat, blue'
        assert saved['final_prompt']=='hand edited prompt'
        assert saved['workflow']['negative_prompt']=='grain'
    print("Manual prompt components, compound tag and negative text round trip passed")


if __name__=="__main__":
    with tempfile.TemporaryDirectory(dir=ROOT/"Runtime") as temp:
        test_key_transport(Path(temp))
        test_only_images(Path(temp))
        test_prompt_parts(Path(temp))
        with patch.object(controls,"base_shapes",return_value={"blocks.0.q":[8,4]}):
            test_manager(Path(temp))
        test_timing(Path(temp))
