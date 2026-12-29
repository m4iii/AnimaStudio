"""Studio adapter for the local Anima Tools LoRA manager and its ComfyUI loader."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from functools import lru_cache
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import tempfile
import threading
import time
import unicodedata
from urllib.parse import urlencode, urlsplit, parse_qsl
import uuid

from flask import jsonify, request, send_file

from . import local_controls as controls
from .civitai_credential import CivitaiCredential, CredentialError
from .civitai_direct import DirectError, checked_api_key, fetch
from .civitai_previews import UUID, clash_thumbnail, download_thumbnail, image_mime, preview_urls

UPSTREAM = controls.TOOLS / "lora_manager/backend"
DATA = controls.ROOT / "Datasets/Civitai"
SITE = "https://civitai.red"
TYPES = {"style","artist","any"}
SORTS = {"downloads":"Most Downloaded", "newest":"Newest", "rating":"Highest Rated"}
HASH = re.compile(r"[0-9a-f]{64}")
GENERIC = set("abstract anime anima artist artwork art artists anime manga illustration painting digital watercolor sketch ink color colour style styles concept character girl woman man boy game design light dark line realistic detail detailer fantasy original model base lora pastel cute black red blue white green pink quality highres".split())


def upstream(name):
    # Load the two standalone backend modules. Importing the plugin entry point
    # would register a second ComfyUI server and its unguarded network client.
    spec = importlib.util.spec_from_file_location("anima_manager_"+name, UPSTREAM/(name+".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def clean(value,n=160):
    return " ".join(str(value or "").split())[:n]


def norm(value):
    text = unicodedata.normalize("NFKC", clean(value)).casefold()
    return re.sub(r"[\s_]+"," ",text.replace("\\","").strip(" @,，")).strip()


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


@lru_cache(maxsize=512)
def installed_digest(path,size,updated):
    return digest(path)


class Artists:
    """Unique source labels only. Keep discriminators in parentheses intact."""
    def __init__(self,tags):
        self.names, self.ids = {}, {}
        for t in tags:
            if t.get("type")!="artist":
                continue
            name = norm(t["name"])
            self.names[t["id"]] = t["name"]
            self.ids[name] = None if name in self.ids else t["id"]

    def matches(self, title, tags, words):
        title = norm(title)
        found = {}
        def add(label,reason,explicit=False):
            token=norm(label)
            artist=self.ids.get(token)
            if not artist or token in GENERIC or token.isnumeric() or len(token)<(2 if explicit else 4):
                return
            if not explicit and not re.search(r"(?<![\w])"+re.escape(token)+r"(?![\w])",title):
                return
            found.setdefault(artist,reason)

        for word in words:
            for part in re.split(r"[,，]",word):
                part=part.strip()
                if part.startswith("@"):
                    add(part,"触发词完全匹配",True)
                else:
                    add(re.sub(r"\s+(art )?style$","",norm(part)),"标题与触发词匹配")
        for tag in tags:
            add(tag,"标题与标签匹配")
        # Split only at real title delimiters. Never infer a match from the
        # uploader's user name, free-text descriptions or partial keywords.
        for chunk in re.split(r"[/|【】\[\]《》,，·]| - ",title):
            chunk=re.sub(r"^(?:artist style|artist|style|by)\s*[:：]?\s+","",chunk.strip())
            chunk=re.sub(r"\s+(?:artist style|art style|style|anima|lora)$","",chunk)
            add(chunk,"标题名称匹配")
        return found


def image_id(images):
    for img in images or []:
        if not isinstance(img,dict) or img.get("type")!="image" or img.get("minor") or img.get("nsfwLevel")!=1:
            continue
        url=urlsplit(str(img.get("url") or ""))
        match=UUID.search(url.path)
        if url.scheme=="https" and url.netloc in {"image.civitai.com","image-b2.civitai.com","imagecache.civitai.com"} and match:
            return match[1].lower()
    return ""


def records(items,artists):
    for model in items:
        if not isinstance(model,dict) or model.get("type")!="LORA" or model.get("nsfw") or model.get("mode"):
            continue
        if model.get("availability","Public")!="Public" or not str(model.get("id")).isdigit():
            continue
        title=clean(model.get("name"))
        tags=[clean(t,80) for t in (model.get("tags") or []) if isinstance(t,str)][:80]
        for ver in model.get("modelVersions") or []:
            if not isinstance(ver,dict) or norm(ver.get("baseModel"))!="anima" or not str(ver.get("id")).isdigit():
                continue
            if ver.get("availability","Public")!="Public" or ver.get("paidAccess"):
                continue
            vid=int(ver["id"])
            words=[clean(w,320) for w in ver.get("trainedWords") or [] if isinstance(w,str)][:20]
            for f in ver.get("files") or []:
                if not isinstance(f,dict) or f.get("type")!="Model" or not str(f.get("id")).isdigit():
                    continue
                if not str(f.get("name")).lower().endswith(".safetensors"):
                    continue
                if any(f.get(k) in ("Danger","Error","Infected") for k in ("pickleScanResult","virusScanResult")):
                    continue
                sha=str((f.get("hashes") or {}).get("SHA256","")).lower()
                if not HASH.fullmatch(sha):
                    continue
                url=urlsplit(str(f.get("downloadUrl") or ver.get("downloadUrl") or ""))
                expected="/api/download/models/"+str(vid)
                if url.scheme!="https" or url.hostname not in ("civitai.red","civitai.com") or url.path!=expected:
                    continue
                attrs={k:v for k,v in parse_qsl(url.query) if k in ("type","format","size","fp") and re.fullmatch(r"[\w .-]{1,40}",v)}
                url=SITE+expected+("?"+urlencode(attrs) if attrs else "")
                size=int(float(f.get("sizeKB") or 0)*1024)
                if not 0<size<=2*1024**3:
                    continue
                mid=int(model["id"])
                yield dict(key=f"{vid}-{int(f['id'])}", model_id=mid, version_id=vid, name=title,
                           version=clean(ver.get("name"),80), creator=clean((model.get("creator") or {}).get("username"),80),
                           tags=tags, words=words, base="Anima", sha=sha, size=size,
                           media=image_id(ver.get("images")), download=url,
                           page=f"{SITE}/models/{mid}?modelVersionId={vid}",
                           downloads=int((model.get("stats") or {}).get("downloadCount") or 0),
                           artists=artists.matches(title,tags,words))
                break


class Hub:
    def __init__(self,tags,root=DATA,loras=controls.LORAS,transport=fetch,*,photo_fallback=None):
        self.root,self.loras,self.fetch=root,loras,transport
        self.photo_fallback=photo_fallback
        self.db=root/"catalog.sqlite3"
        self.photos=root/"images"
        self.photos.mkdir(parents=True,exist_ok=True)
        self.artists=Artists(tags)
        self.library=upstream("library").LibraryIndex(ttl_seconds=30)
        self.jobs=upstream("downloads").DownloadJobStore(str(root/"jobs.json"))
        self.pool=ThreadPoolExecutor(max_workers=2,thread_name_prefix="AnimaLoRA")
        self.lock=threading.RLock()
        self.stripes=[threading.Lock() for _ in range(29)]
        self.search_slots=threading.BoundedSemaphore(2)
        self.photo_slots=threading.BoundedSemaphore(3)
        self.photo_failed={}
        with closing(sqlite3.connect(self.db)) as con:
            con.executescript("""
                CREATE TABLE IF NOT EXISTS files (key TEXT PRIMARY KEY, data TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS matches (artist TEXT, file TEXT, PRIMARY KEY(artist,file));
                CREATE TABLE IF NOT EXISTS queries (token TEXT PRIMARY KEY, result TEXT, added INTEGER);
            """)

    def installed(self,force=False,names=None):
        def scan():
            result={}
            for name in (controls.available() if names is None else names):
                path=self.loras/name
                if path.is_file():
                    stat=path.stat()
                    result[installed_digest(path,stat.st_size,stat.st_mtime_ns)]=name
            return result
        return self.library.get(scan,force=force)

    def lookup(self,key):
        with closing(sqlite3.connect(self.db)) as con:
            row=con.execute("SELECT data FROM files WHERE key=?",(key,)).fetchone()
        if not row:
            raise ValueError("请先刷新搜索结果。")
        return json.loads(row[0])

    def local_path(self,name):
        # Explorer accepts only a file from the fresh, compatible local inventory.
        if not isinstance(name,str) or name not in controls.available():
            raise ValueError("未找到这份 LoRA，请刷新已安装列表。")
        path=(self.loras/name).resolve()
        if not path.is_relative_to(self.loras.resolve()) or path.suffix.lower()!=".safetensors" or not path.is_file():
            raise ValueError("LoRA 文件不在当前模型目录内。")
        return path

    def local_photo(self,sha):
        if not HASH.fullmatch(sha):
            raise ValueError("无效的本地样图。")
        folder=self.root/"local"
        meta=folder/(sha+".json")
        photo=folder/(sha+".img")
        if not all(p.is_file() and p.resolve().parent==folder.resolve() for p in (meta,photo)):
            raise ValueError("没有匹配的样图。")
        info=json.loads(meta.read_bytes())
        kind=image_mime(photo)
        if (not isinstance(info,dict) or info.get("sha")!=sha or info.get("photo_sha")!=digest(photo)
                or not all(type(info.get(k)) is int and info[k]>0 for k in ("model_id","version_id","preview_level"))):
            raise ValueError("本地样图与记录不一致。")
        return photo,kind,info

    def local_details(self,names):
        result={}
        for name in names:
            path=(self.loras/name).resolve()
            if not path.is_relative_to(self.loras.resolve()) or not path.is_file():
                continue
            try:
                stat=path.stat()
                sha=installed_digest(path,stat.st_size,stat.st_mtime_ns)
                detail=result[name]=dict(path=str(path),size=stat.st_size)
                if not (self.root/"local"/(sha+".json")).is_file():
                    continue
                _,_,info=self.local_photo(sha)
                mid,vid=info["model_id"],info["version_id"]
                detail.update(name=clean(info.get("name")) or name,version=clean(info.get("version"),80),
                              preview=f"/api/loras/local-preview/{sha}?v={info['photo_sha'][:16]}",
                              preview_cached=True,preview_level=info["preview_level"],
                              page=f"{SITE}/models/{mid}?modelVersionId={vid}",
                              download=f"{SITE}/api/download/models/{vid}")
            except (ValueError,OSError):
                continue
        return result

    def catalog(self,artist="",keys=None):
        if artist and artist not in self.artists.names:
            raise ValueError("无对应画师。")
        with closing(sqlite3.connect(self.db)) as con:
            if artist:
                rows=con.execute("SELECT data FROM files JOIN matches ON file=key WHERE artist=?",(artist,))
            elif keys is None:
                rows=con.execute("SELECT data FROM files ORDER BY rowid DESC")
            else:
                index={k:data for k,data in con.execute("SELECT key,data FROM files WHERE key IN ("+",".join("?" for _ in keys)+")",keys)}
                rows=[(index[k],) for k in keys if k in index]
            items=[json.loads(d) for (d,) in rows]
        installed=self.installed()
        for item in items:
            item["installed"]=installed.get(item["sha"],"")
            item["reason"]=item["artists"].get(artist,"")
            item["names"]=[self.artists.names[x] for x in item.pop("artists") if x in self.artists.names]
            media=item.pop("media")
            item["preview"]="/api/loras/preview/"+item["key"]+"?v="+media if media else ""
            item["preview_cached"]=bool(media and (self.photos/(media+".img")).is_file())
        return items

    @staticmethod
    def params(text="",scope="style",sort="downloads",cursor=""):
        if scope not in TYPES or sort not in SORTS or len(text)>96 or len(cursor)>150:
            raise ValueError("无效的搜索条件。")
        p=dict(limit=60,types="LORA",sort=SORTS[sort],period="AllTime",nsfw="false",primaryFileOnly="true",baseModels="Anima")
        if scope=="style":
            p["tag"]="style"
        if text:
            p["query"]=text
        elif scope=="artist":
            p["query"]="artist"
        if cursor:
            p["cursor"]=cursor
        return p

    def ingest(self,params,payload):
        if not isinstance(payload,dict) or not isinstance(payload.get("items"),list):
            raise DirectError("Civitai 返回了无效数据。")
        items=list(records(payload["items"],self.artists))
        cursor=clean((payload.get("metadata") or {}).get("nextCursor"),150)
        if cursor==params.get("cursor"):
            cursor=""
        result=dict(keys=list(dict.fromkeys(it["key"] for it in items)),cursor=cursor)
        with closing(sqlite3.connect(self.db)) as con, con:
            for it in items:
                # A list search may omit a cover verified on the version endpoint.
                # Never carry it across a different model, version or file hash.
                if not it["media"]:
                    current=con.execute("SELECT data FROM files WHERE key=?",(it["key"],)).fetchone()
                    old=json.loads(current[0]) if current else {}
                    if (old.get("preview_reviewed") and old.get("media") and
                            all(it[k]==old.get(k) for k in ("model_id","version_id","sha"))):
                        for field in ("media","preview_level","preview_minor","preview_reviewed"):
                            it[field]=old[field]
                con.execute("INSERT OR REPLACE INTO files VALUES(?,?)",(it["key"],json.dumps(it,ensure_ascii=False)))
                con.execute("DELETE FROM matches WHERE file=?",(it["key"],))
                con.executemany("INSERT OR IGNORE INTO matches VALUES(?,?)",[(a,it["key"]) for a in it["artists"]])
            con.execute("INSERT OR REPLACE INTO queries VALUES(?,?,?)",
                        (urlencode(params),json.dumps(result),int(time.time())))
        return result

    def search(self,body):
        artist=clean(body.get("artist"))
        text=clean(body.get("q"))
        scope=body.get("scope","any")
        if artist:
            if artist not in self.artists.names:
                raise ValueError("画师 ID 无效。")
            text=self.artists.names[artist]
            scope="any"
        params=self.params(text,scope,body.get("sort","downloads"),clean(body.get("cursor"),180))
        token=urlencode(params)
        with self.stripes[hash(token)%len(self.stripes)]:
            with closing(sqlite3.connect(self.db)) as con:
                cached=con.execute("SELECT result,added FROM queries WHERE token=?",(token,)).fetchone()
            result=json.loads(cached[0]) if cached else None
            err=""
            fresh=cached and cached[1]>time.time()-21600
            if not fresh or body.get("refresh") is True:
                try:
                    with self.search_slots, tempfile.TemporaryDirectory(dir=self.root) as tmp:
                        src=self.fetch(SITE+"/api/v1/models?"+token,tmp,maximum=20*1024**2,timeout=45)
                        result=self.ingest(params,json.loads(src.read_bytes()))
                except (DirectError,OSError,ValueError) as ex:
                    if not result:
                        raise DirectError(str(ex) if isinstance(ex,DirectError) else "无法读取 Civitai 搜索结果。") from None
                    err="当前直连不可用，已显示本地缓存。"
            items=self.catalog(artist=artist,keys=result["keys"])
            if scope=="artist":
                items=[i for i in items if i["names"] or re.search(r"artist|画师",i["name"],re.I)
                       or any(norm(t) in {"artist","artists","artist style"} for t in i["tags"])]
            return dict(items=items,cursor=result["cursor"],notice=err,query=text)

    def preview(self,key,retry=False):
        media=self.lookup(key)["media"]
        if not isinstance(media,str) or not UUID.fullmatch("/"+media+"/"):
            raise ValueError("无公开预览图。")
        image=self.photos/(media+".img")
        # Both the manager and the artist view share this cache and per-image lock.
        with self.stripes[hash(media)%len(self.stripes)]:
            if image.is_file():
                try:
                    return image,image_mime(image),"cache"
                except ValueError:
                    pass  # Repair an incomplete cache entry on a successful fetch.
            until,reason=self.photo_failed.get(media,(0,""))
            if not retry and time.monotonic()<until:
                raise DirectError(reason)
            try:
                with self.photo_slots:
                    kind,source=download_thumbnail(media,image,self.fetch,self.photo_fallback)
            except DirectError as exc:
                self.photo_failed[media]=(time.monotonic()+120,str(exc))
                raise
            except OSError:
                raise DirectError("样图读写失败，请检查本地缓存目录和网络。") from None
            self.photo_failed.pop(media,None)
            return image,kind,source

    def start(self,key,*,api_key=None):
        item=self.lookup(key)
        if api_key is not None:
            checked_api_key(api_key)
            if (item.get("base")!="Anima" or str(item["version_id"])!=key.split("-")[0] or
                    item["download"].split("?",1)[0]!=SITE+"/api/download/models/"+str(item["version_id"])):
                raise ValueError("授权下载地址与所选版本不符，请刷新列表。")
        with self.lock:
            previous=self.jobs.snapshot()
            for job in previous.values():
                if job["key"]==key and job["status"] in {"pending","downloading","cancelling"}:
                    return job
            jid=uuid.uuid4().hex
            job=dict(id=jid,key=key,name=item["name"],status="pending",total=item["size"],
                     created_at=int(time.time()),received=0,speed=0,stage="等待直连",used_auth=api_key is not None)
            if not self.jobs.add_if_capacity(job,{"key":key},max_active=6):
                raise ValueError("已有 6 项任务，请等待或取消部分任务。")
            # Job snapshots and retry_payload are persisted. Only the worker gets the credential.
            self.pool.submit(self.worker,jid,item,api_key)
            # A retry supersedes only older failures for this exact version/file.
            self.jobs.remove_finished_many([i for i,j in previous.items()
                                            if j["key"]==key and j["status"]=="failed"])
            return job

    def dismiss(self,ids,failed_only):
        if (not isinstance(ids,list) or not 1<=len(ids)<=150 or
                any(not isinstance(i,str) or not re.fullmatch("[0-9a-f]{32}",i) for i in ids)):
            raise ValueError("请选择要移除的下载记录。")
        with self.lock:
            snapshot=self.jobs.snapshot()
            states={"failed"} if failed_only else {"failed","completed","cancelled"}
            selected=[i for i in ids if snapshot.get(i,{}).get("status") in states]
            return self.jobs.remove_finished_many(selected)

    def import_file(self,key,stream,length):
        item=self.lookup(key)
        # Use only the local catalog as a trust anchor. Do not accept paths,
        # filenames, digests, model identifiers or download URLs from the file.
        if not length or length>2*1024**3 or abs(length-item["size"])>65536:
            raise ValueError("文件大小与所选版本不符，请在原页选择相同的 Anima 版本。")
        if any(j["key"]==key and j["status"] in {"pending","downloading","cancelling"}
               for j in self.jobs.snapshot().values()):
            raise ValueError("该文件正在下载，请先等待或取消。")
        try:
            with tempfile.TemporaryDirectory(dir=self.root) as folder:
                src=Path(folder)/"import.safetensors"
                remaining=length
                with src.open("xb") as out:
                    while remaining:
                        block=stream.read(min(remaining,1024**2))
                        if not block:
                            raise ValueError("文件传输中断，请重新选择。")
                        out.write(block)
                        remaining-=len(block)
                name=self.install(src,item)
        except OSError:
            raise ValueError("无法读取或保存文件，请检查本地空间及文件权限。") from None
        with self.lock:
            self.jobs.remove_finished_many([i for i,j in self.jobs.snapshot().items()
                                            if j["key"]==key and j["status"]=="failed"])
        return name

    def install(self,src,item):
        if digest(src)!=item["sha"]:
            raise ValueError("SHA-256 与 Civitai 发布值不一致，已拒绝安装。")
        st=src.stat()
        try:
            compatible=controls.compatible(src,st.st_size,st.st_mtime_ns)
        except (ValueError,KeyError,TypeError,AttributeError,IndexError,OverflowError):
            compatible=False
        if not compatible:
            raise ValueError("权重与本机 Anima Base 不匹配或封装不支持，未安装。")
        dest=self.loras/"Civitai"
        dest.mkdir(parents=True,exist_ok=True)
        if not dest.resolve().is_relative_to(self.loras.resolve()):
            raise ValueError("LoRA 路径越界。")
        slug=re.sub(r"[^\w-]+","_",item["name"]).strip("_")[:42] or "LoRA"
        final=dest/f"anima-{item['key']}-{slug}.safetensors"
        with self.lock:
            name=self.installed(force=True).get(item["sha"])
            if name:
                return name
            # Windows rename is atomic on one drive and refuses an existing target.
            try:
                if os.name=="nt":
                    os.rename(src,final)
                else:
                    os.link(src,final)
            except FileExistsError:
                raise ValueError("已存在同名文件，已保留原文件。") from None
            name=final.relative_to(self.loras).as_posix()
            self.library.invalidate()
            meta=dict(source="civitai",downloaded_at=int(time.time()),model_id=item["model_id"],
                      version_id=item["version_id"],type="LORA",base_model="Anima",name=item["name"],
                      version_name=item["version"],creator=item["creator"],trained_words=item["words"],
                      tags=item["tags"],hashes={"SHA256":item["sha"].upper()},url=item["page"],
                      resolution=dict(root_kind="loras",filename=final.name,relative_path=name))
            try:
                with final.with_suffix(".json").open("x",encoding="utf-8") as out:
                    json.dump(meta,out,ensure_ascii=False,indent=2)
            except OSError:
                pass
            return name

    def worker(self,jid,item,api_key=None):
        stop=self.jobs.cancel_event(jid)
        def progress(done,total,speed):
            self.jobs.update(jid,persist=False,received=done,total=total or item["size"],
                             speed=speed,stage="DIRECT 下载中" if done else "核验直连并连接源站")
        try:
            if stop.is_set():
                raise DirectError("已取消")
            self.jobs.update(jid,status="downloading",stage="检查本地文件")
            name=self.installed(force=True).get(item["sha"])
            if not name:
                with tempfile.TemporaryDirectory(dir=self.root) as tmp:
                    if api_key:
                        self.jobs.update(jid,persist=False,stage="核验直连与下载权限")
                    src=self.fetch(item["download"],tmp,maximum=item["size"]+65536,timeout=1800,
                                   notify=progress,cancel=stop,**({"api_key":api_key} if api_key else {}))
                    if stop.is_set():
                        raise DirectError("已取消")
                    self.jobs.update(jid,stage="核对哈希与 Anima 层尺寸",speed=0)
                    name=self.install(src,item)
            self.jobs.update(jid,status="completed",stage="已就绪",filename=name,speed=0,
                             received=item["size"],completed_at=int(time.time()))
        except Exception as ex:
            msg=str(ex) if isinstance(ex,(DirectError,ValueError)) else "文件处理失败，请检查可用空间、目录权限和网络。"
            if api_key:
                if getattr(ex,"reason","")=="auth":
                    msg="Civitai 未接受此密钥。请检查密钥是否有效，并确认账号可下载此版本。"
                elif getattr(ex,"reason","")=="forbidden":
                    msg="Civitai 拒绝下载。请在原页确认账号权限和版本状态。"
                elif api_key in msg:
                    msg="授权下载未完成，请检查下载权限。"
            self.jobs.update(jid,status="cancelled" if stop.is_set() else "failed",
                             error="已取消" if stop.is_set() else msg,reason=getattr(ex,"reason",""),
                             failed_at=int(time.time()),speed=0)


def register(app,repo):
    from flask import Blueprint
    api=Blueprint("studio_loras",__name__,url_prefix="/api/loras")
    credential = CivitaiCredential()
    lock=threading.Lock()
    def hub():
        with lock:
            if "studio_loras" not in app.extensions:
                app.extensions["studio_loras"]=Hub(repo.tags)
            return app.extensions["studio_loras"]

    @api.before_request
    def local_only():
        if request.headers.get("Sec-Fetch-Site","same-origin") not in {"same-origin","none"}:
            return jsonify(error="仅支持本机工作台请求。"),403
        if request.method in {"POST","PUT"} and request.headers.get("X-Anima-Studio")!="loras":
            return jsonify(error="请从工作台发起操作。"),403
        if request.endpoint in {"studio_loras.credential_api","studio_loras.authorized_job","studio_loras.reveal_api"} and (
                request.remote_addr not in {"127.0.0.1","::1"} or
                request.headers.get("Origin")!=request.host_url.rstrip("/") or
                request.headers.get("Sec-Fetch-Site","same-origin")!="same-origin"):
            return jsonify(error="请在本机 Studio 页面中授权。"),403

    @api.after_request
    def no_cached_actions(response):
        if request.method == "POST":
            response.headers["Cache-Control"]="no-store"
        return response

    @api.errorhandler(CredentialError)
    def credential_error(e):
        return jsonify(error=str(e)),503

    @api.errorhandler(DirectError)
    def network_error(e):
        return jsonify(error=str(e)),503

    @api.errorhandler(ValueError)
    def bad(e):
        return jsonify(error=str(e)),400

    @api.get("/catalog")
    def catalog_api():
        manager=hub()
        artist=request.args.get("artist","")
        if artist:
            return jsonify(items=manager.catalog(artist=artist))
        local=controls.available()
        manager.installed(force=True,names=local)
        return jsonify(items=manager.catalog(),local=local,local_details=manager.local_details(local))

    @api.get("/local-preview/<sha>")
    def local_preview(sha):
        try:
            photo,kind,_=hub().local_photo(sha)
        except (ValueError,OSError):
            return jsonify(error="本地样图不可用。"),404
        response=send_file(photo,mimetype=kind,max_age=86400,conditional=True)
        response.headers["X-Content-Type-Options"]="nosniff"
        response.headers["X-Anima-Preview-Source"]="local"
        return response

    @api.post("/reveal")
    def reveal_api():
        path=hub().local_path(request.get_json().get("filename"))
        try:
            explorer=Path(os.environ.get("SystemRoot",r"C:\Windows"))/"explorer.exe"
            subprocess.Popen([str(explorer),"/select,",str(path)],shell=False)
        except OSError:
            return jsonify(error="无法打开资源管理器，请复制本地路径。"),503
        return jsonify(ok=True)

    @api.post("/search")
    def search_api():
        return jsonify(hub().search(request.get_json()))

    @api.get("/preview/<key>")
    def preview_api(key):
        image,kind,source=hub().preview(key,retry=request.args.get("retry")=="1")
        resp=send_file(image,mimetype=kind,max_age=86400,conditional=True)
        resp.headers["X-Content-Type-Options"]="nosniff"
        resp.headers["X-Anima-Preview-Source"]=source
        return resp

    @api.post("/jobs")
    def create_job():
        return jsonify(hub().start(clean(request.get_json().get("key"),64)))

    @api.post("/credential")
    def credential_api():
        # Management returns one boolean, never a token or even a token fragment.
        body=request.get_json()
        action=body.get("action")
        if action=="status":
            return jsonify(saved=credential.saved())
        if action=="save":
            credential.save(checked_api_key(body.get("apiKey")))
            return jsonify(saved=True)
        if action=="delete":
            credential.delete()
            return jsonify(saved=False)
        raise ValueError("不支持的密钥操作。")

    @api.post("/jobs/authorized")
    def authorized_job():
        body=request.get_json()
        if body.get("useSaved") is True and "apiKey" not in body:
            token=credential.load()
            if token is None:
                return jsonify(error="本机密钥已删除，请重新授权。"),409
        elif "useSaved" not in body:
            token=checked_api_key(body.get("apiKey"))
        else:
            raise ValueError("请选择一种授权方式。")
        return jsonify(hub().start(clean(body.get("key"),64),api_key=token))

    @api.get("/jobs")
    def read_jobs():
        return jsonify(items=list(hub().jobs.snapshot().values()))

    @api.post("/jobs/dismiss")
    def dismiss_jobs():
        body=request.get_json()
        return jsonify(removed=hub().dismiss(body.get("ids"),body.get("failedOnly") is True))

    @api.put("/import/<key>")
    def import_file(key):
        if (request.remote_addr not in {"127.0.0.1","::1"} or
                request.mimetype!="application/octet-stream" or
                request.headers.get("Origin",request.host_url.rstrip("/"))!=request.host_url.rstrip("/")):
            return jsonify(error="仅允许从本机 Studio 导入文件。"),403
        request.max_content_length=2*1024**3
        return jsonify(filename=hub().import_file(key,request.stream,request.content_length))

    @api.post("/jobs/<jid>/cancel")
    def cancel_job(jid):
        job=hub().jobs.request_cancel(jid)
        if not job:
            raise ValueError("任务已结束或不存在。")
        return jsonify(job)

    app.register_blueprint(api)
