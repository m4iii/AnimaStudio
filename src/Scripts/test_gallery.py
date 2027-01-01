"""Only operate on a new, isolated gallery. The user gallery is never the test root."""
from base64 import b64decode
from io import BytesIO
from PIL import Image
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch
from zipfile import ZipFile, ZIP_STORED
import json
import stat
import sys

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"PromptStudio"))
from anima_studio.app_factory import create_app
from anima_studio.comfyui import ComfyUIClient
from anima_studio.config import load_config
from anima_studio.generated_assets import GeneratedAssetStore


def check(temp):
    cfg=load_config()
    gallery,trash,originals=(temp/n for n in ("Gallery","GalleryTrash","ComfyUI"))
    cfg["data"]["generated_dir"]=str(gallery)
    assert temp.parent==ROOT/"Runtime" and not any(temp.iterdir())
    originals.mkdir()
    app=create_app(cfg)
    client=app.test_client()
    headers={"X-Anima-Studio":"gallery"}

    def sample(i,legacy=False,source=None):
        folder=(trash if legacy else gallery)/f"20260101-1100{i:02d}-selected-local-test"
        folder.mkdir(parents=True)
        original=source or originals/f"Anima_base_{i:05d}_.png"
        if not source:
            original.write_bytes(b"test-original-"+str(i).encode())
        image=folder/("001-"+original.name)
        image.write_bytes(original.read_bytes())
        (folder/"prompt.txt").write_text("sample prompt",encoding="utf8")
        info=dict(created_at="2026-01-01T11:00:00",final_prompt="sample prompt",
                  saved_images=[dict(path=str(gallery/folder.name/image.name),filename=image.name,
                                source=dict(filename=original.name,type="output",subfolder=""))])
        (folder/"metadata.json").write_text(json.dumps(info),encoding="utf8")
        return folder,original

    def listing(legacy=False):
        reply=client.get("/api/generated",query_string={"trash":int(legacy),"page":10,"page_size":30})
        assert reply.status_code==200 and reply.json["page"]==1,reply.data[:200]
        assert reply.json["archive_available"] is True
        return reply.json

    def token(folder):
        row=next(r for r in listing(folder.parent==trash)["items"] if r["name"]==folder.name)
        return dict(name=row["name"],revision=row["revision"])

    def change(items,*,action="delete",status=200,**params):
        body=dict(items=items,trash=action=="restore")
        if action=="delete":
            body.update(confirm="permanent")
        reply=client.post("/api/generated/"+action,json={**body,**params},headers=headers)
        assert reply.status_code==status,(reply.status_code,reply.json,client.get("/api/logs").json["items"][:1])
        return reply.json

    one,orig1=sample(1)
    two,orig2=sample(2)
    # The first work only has a final prompt. The other has saved chips as
    # well. Counts span pages and distinguish whole tags from substrings.
    originals_meta={path:path.read_bytes() for path in (one/"metadata.json",two/"metadata.json")}
    for path, raw in originals_meta.items():
        meta=json.loads(raw)
        meta["final_prompt"]="(blue_sky:1.2), rain, blue sky"
        if path.parent==two:
            meta.update(final_prompt="blue sky, rainbow", selected_tags=["blue sky","cloud"],
                        tags=[dict(raw="cloud",name_zh="云朵")], negative_prompt="rain")
        path.write_text(json.dumps(meta),encoding="utf8")
    endpoint="/api/generated?timeline=1&tag_options=1&page_size=1"
    found=client.get(endpoint).json
    options={tag["value"]:tag for tag in found["tag_options"]}
    assert found["total"]==2 and len(found["items"])==1 and len(found["timeline"])==2
    assert options["blue sky"]["count"]==2 and options["rain"]["count"]==1
    assert options["cloud"]["zh"]=="云朵"
    match=client.get(endpoint+"&tag=Blue_SKY&tag=rain").json
    assert match["total"]==1 and match["timeline"][0]["name"]==one.name and not match["tag_options"]
    match=client.get(endpoint+"&tag=cloud").json
    assert {o["value"] for o in match["tag_options"]}=={"blue sky","rainbow"}
    assert client.get(endpoint+"&tag=cloud&tag=rain").json["total"]==0
    assert client.get(endpoint+"&tag=rain&tag=blue+sky&q=rainbow").json["total"]==0
    assert client.get(endpoint+"&tag=cloud&trash=1").json["tag_options"]==[]
    assert "tag_options" not in client.get("/api/generated?tag=rain").json
    # Favorites are references, scoped before pagination and tag suggestions.
    fav_url="/api/generated/favorites"
    fav_list=endpoint+"&favorites=1"
    fav_headers={**headers,"Origin":"http://localhost","Sec-Fetch-Site":"same-origin"}
    def favorites(names,on=True):
        result=client.post(fav_url,headers=fav_headers,json=dict(names=names,favorite=on))
        assert result.status_code==200,result.data
        return result.json["gallery_favorites"]
    assert client.get(fav_list).json["total"]==0
    assert client.get(fav_list+"&trash=1").status_code==400
    assert client.post(fav_url,headers=headers,json=dict(names=[one.name],favorite=True)).status_code==403
    for invalid in (["../test"],[1],[""],[],one.name):
        assert client.post(fav_url,headers=fav_headers,json=dict(names=invalid,favorite=True)).status_code==409
    before=token(one)
    saved_before={path:path.read_bytes() for path in originals_meta}
    assert favorites([one.name,one.name])==[one.name]
    assert token(one)==before
    assert GeneratedAssetStore(cfg,None).favorite_names()==[one.name]
    fav=client.get(fav_list).json
    assert fav["total"]==1 and fav["timeline"][0]["name"]==one.name
    assert {x["value"] for x in fav["tag_options"]}=={"blue sky","rain"}
    assert client.get(fav_list+"&tag=rain&tag=blue_sky").json["total"]==1
    assert client.get(fav_list+"&q=rainbow").json["total"]==0
    assert favorites([one.name,two.name])==sorted([one.name,two.name])
    assert client.get(fav_list+"&page=2").json["items"][0]["name"]==one.name
    assert favorites([one.name,two.name],False)==[]
    assert all(path.read_bytes()==raw for path,raw in saved_before.items())
    assert client.get(endpoint).json["total"]==2
    print("Gallery favorites: persist, whole selection, filtering, paging, revision safety and origin checks passed")
    for path, raw in originals_meta.items():
        path.write_bytes(raw)
    print("Gallery bilingual tag options, AND filters, exact matching, cache, paging and trash isolation passed")
    reveal = "/api/generated/reveal"
    local = {**headers, "Origin":"http://localhost", "Sec-Fetch-Site":"same-origin"}
    image = next(one.glob("*.png"))
    asset = one.name + "/" + image.name
    detail = client.get("/api/generated/record",query_string={"name":one.name}).json["item"]
    assert detail["name"]==one.name and detail["revision"]==token(one)["revision"]
    assert detail["images"][0]["asset_path"]==asset
    prompt_api="/api/generated/selection-prompts"
    assert client.post(prompt_api,headers=local,json={"items":[token(one)]}).json["prompts"]==["sample prompt"]
    assert client.post(prompt_api,headers=local,json={"items":[token(one),{"name":one.name,"revision":"stale"}]}).status_code==409
    assert client.post(prompt_api,json={"items":[token(one)]}).status_code==403
    for invalid in ("..",one.name+"/metadata.json","../"+one.name,"unknown"):
        assert client.get("/api/generated/record",query_string={"name":invalid}).status_code==404
    assert client.get("/api/generated/record",query_string={"name":one.name,"trash":"1"}).status_code==404
    with client.get("/generated-assets/"+asset) as response:
        assert response.data == image.read_bytes() and response.mimetype == "image/png"
    with patch("anima_studio.local_controls.subprocess.Popen") as launch:
        for hdr in (headers, {**local,"Origin":"https://example.org"}, {**local,"Sec-Fetch-Site":"cross-site"},
                    {**local,"X-Anima-Studio":"other"}):
            assert client.post(reveal,headers=hdr,json={"asset_path":asset}).status_code == 403
        assert client.post(reveal,headers=local,json={},environ_overrides={"REMOTE_ADDR":"192.0.2.1"}).status_code==403
        for invalid in [None, {}, 3, "", str(orig1), "../ComfyUI/photo.png", one.name+"/metadata.json",
                        one.name+"/../x.png", one.name+"/..\\x.png", asset+":suffix.png",
                        one.name+"/\0.png",one.name+"/absent.jpg"]:
            assert client.post(reveal,headers=local,json={"asset_path":invalid}).status_code == 400
        for invalid in [{"path":str(orig1)}, {"trash":"true"}, {"trash":True,"asset_path":asset}]:
            assert client.post(reveal,headers=local,json=invalid).status_code == 400
        launch.assert_not_called()
        assert client.post(reveal,headers=local,json={"trash":False}).json["ok"]
        assert launch.call_args.args[0][1:]==[str(gallery.resolve())]
        assert client.post(reveal,headers=local,json={"asset_path":asset}).json["ok"]
        assert launch.call_args.args[0][1:]==["/select,",str(image.resolve())]
        assert launch.call_args.kwargs["shell"] is False
        launch.side_effect = OSError("Unavailable")
        assert client.post(reveal,headers=local,json={"asset_path":asset}).status_code == 503
    print("Gallery folder, exact image selection, original bytes, scope and unavailable Explorer passed")
    info=two/"metadata.json"
    record=json.loads(info.read_text())
    record.update(workflow={"seed":"18446744073709551615","loras":[{"name":"Demo.safetensors"}]},
                  tags=[{"name_zh":"蓝色披风"}], workflow_graph={"private":True})
    info.write_text(json.dumps(record),encoding="utf8")
    original_payload=GeneratedAssetStore._run_payload
    with patch.object(GeneratedAssetStore,"_run_payload",autospec=True,side_effect=original_payload) as detail:
        for q in ("","sample prompt","demo.safetensors","蓝色披风","18446744073709551615"):
            page=client.get("/api/generated",query_string=dict(page=1,page_size=1,q=q)).json
            assert page["total"]==(2 if q in ("","sample prompt") else 1) and len(page["items"])==1
            assert detail.call_count==1 and "workflow_graph" not in page["items"][0]["metadata"]
            detail.reset_mock()
        record["workflow"]["loras"]=[]
        info.write_text(json.dumps(record),encoding="utf8")
        assert client.get("/api/generated?q=demo.safetensors").json["total"]==0 and not detail.called
    a,b=token(one),token(two)
    download="/api/generated/download"
    def archive(items,expected,legacy=False):
        with client.post(download,headers=local,json={"items":items,"trash":legacy}) as response:
            assert response.status_code==200, response.data[:160]
            assert response.mimetype=="application/zip" and response.cache_control.no_store
            assert response.headers["Content-Disposition"].startswith("attachment;")
            with ZipFile(BytesIO(response.data)) as bundle:
                assert bundle.testzip() is None
                assert len(bundle.namelist())==len(set(bundle.namelist()))==len(expected)
                assert all(Path(name).suffix==".png" for name in bundle.namelist())
                assert all(row.compress_type==ZIP_STORED for row in bundle.infolist())
                assert sorted(bundle.read(name) for name in bundle.namelist())==sorted(expected)
    for hdr in (headers,{**local,"Origin":"https://example.org"},{**local,"X-Anima-Studio":"other"}):
        assert client.post(download,headers=hdr,json={"items":[a,b]}).status_code==403
    for invalid in ({},{"items":[]},{"items":[a],"trash":"yes"},{"items":[a],"path":str(orig1)}):
        assert client.post(download,headers=local,json=invalid).status_code==400
    for invalid in ([a,a],[a,{**b,"revision":"stale"}],[a,{**b,"name":"../ComfyUI"}]):
        assert client.post(download,headers=local,json={"items":invalid}).status_code==409
    duplicate=two/image.name
    duplicate.write_bytes(b"same-filename-different-image")
    assert client.post(download,headers=local,json={"items":[a,b]}).status_code==409
    archive([token(two)],[orig2.read_bytes(),duplicate.read_bytes()])
    archive([a,token(two)],[orig1.read_bytes(),orig2.read_bytes(),duplicate.read_bytes()])
    duplicate.rename(temp/"same-filename.png")
    assert token(one)==a and token(two)==b
    print("ZIP of all selected originals, duplicate names, multiple images, revision and path checks passed")
    assert not listing(True)["items"] and not trash.exists()
    assert client.post("/api/generated/trash",json=a,headers=headers).status_code==404
    for hdr in ({},{**headers,"Sec-Fetch-Site":"cross-site"}):
        assert client.post("/api/generated/delete",json={"items":[a],"confirm":"permanent"},headers=hdr).status_code==403
    change([a],confirm=False,status=400)
    change([a],action="restore",trash=False,status=409)
    for bad in (None, [], [a,a], [a,{**b,"revision":"outdated"}]):
        change(bad,status=409)
    for invalid in [None,{},1,"..","../ComfyUI","..\\Gallery",one.name+"/sub",str(orig1),one.name+"::$DATA"]:
        change([a,{**b,"name":invalid}],status=409)
    extra=two/"keep-me.bin"
    extra.write_bytes(b"keep")
    change([a,b],status=409)
    change([a,token(two)],status=409)
    assert one.exists() and two.exists() and extra.read_bytes()==b"keep"
    extra.rename(temp/"keep-me.bin")
    assert change([a])==dict(ok=True,count=1,originals=0)
    assert not one.exists() and orig1.read_bytes()==b"test-original-1" and not trash.exists()
    change([a],status=409)

    three,orig3=sample(3)
    c=token(three)
    orig3.write_bytes(b"edited original")
    change([b,c],originals=True,status=409)
    assert two.exists() and three.exists() and orig2.exists() and orig3.read_bytes()==b"edited original"
    orig3.write_bytes(b"test-original-3")
    if sys.platform=="win32":
        orig3.chmod(stat.S_IREAD)
        try:
            change([b,c],originals=True,status=409)
            assert orig2.exists() and two.exists() and three.exists()
        finally:
            if orig3.exists():
                orig3.chmod(stat.S_IWRITE)
    shared,_=sample(4,legacy=True,source=orig2)
    change([b,c],originals=True,status=409)
    assert orig2.exists() and orig3.exists() and shared.exists()
    assert change([token(shared)],trash=True)["originals"]==0 and orig2.exists()
    assert change([b,c],originals=True)==dict(ok=True,count=2,originals=2)
    assert not any(p.exists() for p in (two,three,orig2,orig3))
    assert orig1.exists() and not listing()["items"] and not listing()["trash_count"]

    old1,orig5=sample(5,legacy=True)
    old2,orig6=sample(6,legacy=True)
    old3,orig7=sample(7,legacy=True)
    old4,orig8=sample(8,legacy=True)
    assert listing()["trash_count"]==4
    assert not client.get("/api/generated?q=sample").json["items"]
    assert client.get("/api/generated?trash=1&q=sample").json["total"]==4
    hit=listing(True)["items"][0]
    asset=hit["images"][0]["asset_path"]
    with client.get("/generated-trash/"+asset) as r:
        assert r.status_code==200 and r.data==(trash/asset).read_bytes()
    with patch("anima_studio.local_controls.subprocess.Popen") as launch:
        assert client.post(reveal,headers=local,json={"asset_path":asset,"trash":True}).json["ok"]
        assert launch.call_args.args[0][1:]==["/select,",str((trash/asset).resolve())]
    assert client.get("/generated-trash/"+old1.name+"/metadata.json").status_code==404
    assert client.get("/generated-trash/../ComfyUI/photo.png").status_code==404
    saved={x.name:x.read_bytes() for x in old1.iterdir()}
    pair=[token(old1),token(old2)]
    archive(pair,[orig5.read_bytes(),orig6.read_bytes()],legacy=True)
    clash=gallery/old2.name
    clash.mkdir()
    change(pair,action="restore",status=409)
    assert old1.exists() and old2.exists()
    clash.rename(temp/"conflict")
    assert change(pair,action="restore")["count"]==2
    assert {x.name:x.read_bytes() for x in (gallery/old1.name).iterdir()}==saved
    assert listing()["trash_count"]==2 and listing()["total"]==2
    assert change([token(old3),token(old4)],trash=True,originals=True)["originals"]==2
    assert not listing()["trash_count"] and not orig7.exists() and not orig8.exists()
    assert orig1.exists() and orig5.exists() and orig6.exists()
    with patch("anima_studio.gallery_previews.CACHE",temp/"cover-cache"):
        newer,_=sample(9)
        image=next(newer.glob("*.png"))
        Image.new("RGB",(760,380),"navy").save(image)
        info=newer/"metadata.json"
        doc=json.loads(info.read_text(encoding="utf8"))
        doc.update(created_at="2026-02-01T15:57:00",final_prompt="test-coast")
        info.write_text(json.dumps(doc),encoding="utf8")
        # File edit time must not move an old work to the front of the rail.
        (gallery/old1.name/"metadata.json").touch()
        page=client.get("/api/generated?timeline=1&page_size=1").json
        assert page["total"]==len(page["timeline"])==3 and len(page["items"])==1
        cover=page["timeline"][0]
        assert cover["name"]==newer.name and cover["created_at"]==doc["created_at"]
        assert set(cover)=={"name","created_at","asset_path","version"}
        assert page["items"][0]["images"][0]["preview_version"]==cover["version"]
        assert client.get("/api/generated?timeline=1&q=test-coast").json["timeline"]==[cover]
        assert "timeline" not in listing()
        url="/generated-assets/"+cover["asset_path"]+"?thumb="
        small=url+"small&v="+cover["version"]
        full=url+"card&v="+cover["version"]
        bad=small.replace(cover["asset_path"],"../ComfyUI/file.png")
        def previews(*paths):
            reply=client.post("/api/preview-batch",json={"paths":paths})
            assert reply.status_code==200 and reply.cache_control.no_store
            return reply.json["images"]
        before=token(newer)
        parts=previews(small,full,bad,small+"0",small.replace("assets","trash"))
        assert parts[2:]==[None]*3
        for src,size in zip(parts,[(144,72),(512,256)]):
            assert src.startswith("data:image/jpeg;base64,")
            with Image.open(BytesIO(b64decode(src.split(",")[1]))) as preview:
                assert preview.size==size and not preview.getexif()
        with patch("anima_studio.gallery_previews._encode",side_effect=AssertionError("cache miss")):
            assert previews(small,full)==parts[:2]
        assert token(newer)==before
        Image.new("RGB",(900,600),"white").save(image)
        assert previews(small,full)==[None,None]
        assert client.get("/api/generated?timeline=1").json["timeline"][0]["version"]!=cover["version"]
        extra=newer/"002-test.png"
        extra.write_bytes(image.read_bytes())
        doc["saved_images"].append({"path":str(extra),"filename":extra.name})
        info.write_text(json.dumps(doc),encoding="utf8")
        assert client.get("/api/generated?timeline=1").json["timeline"][0]["image_count"] == 2
        assert favorites([newer.name])==[newer.name]
        assert change([token(newer)])["count"]==1
        assert client.get(fav_list).json["gallery_favorites"]==[]
        assert previews(small,full)==[None,None] and not list((temp/"cover-cache").iterdir())
        print("Timeline, filtered order, preview sizes, stale versions, path checks and cache cleanup passed")
    print("Temporary gallery passed: single/batch permanent delete, originals opt-in, hash and shared references, legacy restore/purge, changed or extra files, conflicts, scope, search and preview.")


def check_cache(temp):
    root=temp/"repeat"
    cfg={"data":{"generated_dir":str(root)}}
    store=GeneratedAssetStore(cfg,Mock())
    def save(n, data, seed="301", prompt="sample prompt", source="shared.png"):
        img={"type":"output","filename":source,"subfolder":""}
        payload=dict(submitted=True,prompt_id="request-"+str(n),images=[img],
                     timing={"execution_s":71.713 if n==1 else .001})
        with patch("anima_studio.generated_assets.requests.get",return_value=Mock(content=data,headers={})) as get:
            result=store.save_run(final_prompt=prompt,mode="raw",selected_tags=[],workflow_path="",
                                  workflow={"seed":seed},comfy_payload=payload)
            assert get.call_count==1
            return result
    first=save(1,b"first")
    original=next(root.iterdir())
    initial=(original/"metadata.json").read_bytes()
    assert save(2,b"first")["reused"] and len(list(root.iterdir()))==1
    store=GeneratedAssetStore(cfg,Mock())
    repeated=save(3,b"first")
    assert repeated["reused"] and repeated["images"]==first["images"]
    assert initial==(original/"metadata.json").read_bytes()
    assert not save(4,b"other").get("reused")  # same length, filename, prompt and seed
    assert not save(5,b"other",seed="302").get("reused")
    assert not save(6,b"other",seed="302",prompt="new").get("reused")
    assert not save(7,b"other",seed="302",prompt="new",source="new.png").get("reused")
    assert store.list_runs()["total"]==5
    # Simulate a cache copy created by an earlier build; leave both originals intact.
    legacy=root/"20260101-000000-selected-repeat"
    legacy.mkdir()
    doc=json.loads(initial)
    doc["created_at"]="2099-01-01T12:00:00"
    for image in doc["saved_images"]:
        dest=legacy/image["filename"]
        dest.write_bytes((original/image["filename"]).read_bytes())
        image.update(asset_path=legacy.name+"/"+dest.name,path=str(dest))
    (legacy/"metadata.json").write_text(json.dumps(doc),encoding="utf-8")
    (legacy/"prompt.txt").write_text(doc["final_prompt"],encoding="utf-8")
    timeline=store.list_runs(timeline=True,tag_options=True,page_size=1,page=2)
    assert timeline["total"]==len(timeline["timeline"])==5 and timeline["page_count"]==5
    assert legacy.name not in [r["name"] for r in timeline["timeline"]]
    assert store.list_runs(query="sample prompt")["total"]==3
    assert original.exists() and legacy.exists()
    assert save(8,b"first")["images"]==first["images"]
    extra=legacy/"unregistered.png"
    extra.write_bytes(b"extra")
    assert store.list_runs()["total"]==6
    extra.unlink()
    assert store.list_runs()["total"]==5
    dest.write_bytes(b"different")
    assert store.list_runs()["total"]==6
    print("Cache hits and historical duplicates collapsed; different bytes, seed, prompt and output remain separate.")

if __name__=="__main__":
    with TemporaryDirectory(dir=ROOT/"Runtime") as tmp, patch.object(ComfyUIClient,"status",return_value={"ok":True}):
        check(Path(tmp))
        check_cache(Path(tmp))
