"""Local GitHub release checks and explicit one-click, transactional updates."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import tempfile
from threading import Lock
import zipfile

from flask import Blueprint, g, jsonify, request, send_file

from .civitai_direct import DirectError, _receive_direct
from .local_controls import ROOT
from . import studio_update

VERSION = "v0.1.1"
REPO = "m4iii/AnimaStudio"
SITE = f"https://github.com/{REPO}/releases"
RELEASES = f"https://api.github.com/repos/{REPO}/releases"
LATEST = RELEASES + ("?per_page=30" if "-" in VERSION else "/latest")
TAG = re.compile(r"v(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})(?:-(alpha|beta)\.(0|[1-9]\d{0,4}))?",re.ASCII)
LIMIT = 32 * 1024**2


def version_number(value):
    match=TAG.fullmatch(value) if isinstance(value,str) else None
    if not match:
        raise ValueError("GitHub 版本号格式无效。")
    return (*map(int,match.groups()[:3]), {"alpha":0,"beta":1,None:2}[match[4]], int(match[5] or 0))


def inspect_release(data):
    if not isinstance(data,dict) or data.get("draft"):
        raise ValueError("尚无可用的发布版。")
    tag=data.get("tag_name")
    latest=version_number(tag)
    if bool(data.get("prerelease")) != (latest[3]<2) or latest[3]<version_number(VERSION)[3]:
        raise ValueError("该版本不属于当前更新渠道。")
    if data.get("html_url")!=f"{SITE}/tag/{tag}":
        raise ValueError("发布来源与当前仓库不一致。")
    filename=f"AnimaStudio-{tag}.zip"
    # Older releases used a historical asset name. Keep their integrity checks.
    legacy=f"AnimaPromptStudio-{tag}.zip"
    if isinstance(data.get("assets"),list):
        names=[entry.get("name") for entry in data["assets"] if isinstance(entry,dict)]
        if filename not in names and legacy in names:
            filename=legacy
    url=f"{SITE}/download/{tag}/{filename}"
    assets=data.get("assets")
    if not isinstance(assets,list):
        raise ValueError("无法读取 GitHub 附件。")
    asset=next((a for a in assets if isinstance(a,dict) and a.get("name")==filename and
                a.get("state")=="uploaded" and a.get("browser_download_url")==url),{})
    digest=asset.get("digest")
    size=asset.get("size")
    ok=(type(size) is int and 0<size<=LIMIT and isinstance(digest,str) and
        re.fullmatch(r"sha256:[0-9a-f]{64}",digest))
    return dict(current=VERSION,latest=tag,update=latest>version_number(VERSION),page=data["html_url"],
                file=filename,size=size if ok else 0,sha=digest[7:] if ok else "")


def get_latest(folder):
    raw=_receive_direct(LATEST,folder,maximum=2*1024**2,timeout=24)
    data=json.loads(raw.read_bytes())
    if not isinstance(data,list):
        return inspect_release(data)
    options=[]
    for item in data:
        try:
            options.append(inspect_release(item))
        except ValueError:
            continue
    if not options:
        raise ValueError("尚无适用于当前更新渠道的版本。")
    return max(options, key=lambda item:version_number(item["latest"]))


def package(info,folder):
    if not info["sha"]:
        raise ValueError("发布包尚未提供有效的 SHA-256，请稍后重试。")
    url=f"{SITE}/download/{info['latest']}/{info['file']}"
    path=_receive_direct(url,folder,maximum=info["size"],timeout=180)
    if path.stat().st_size!=info["size"] or sha256(path.read_bytes()).hexdigest()!=info["sha"]:
        raise ValueError("发布包大小或 SHA-256 校验失败，已丢弃。")
    if not zipfile.is_zipfile(path):
        raise ValueError("GitHub 附件不是有效的 ZIP 文件。")
    return BytesIO(path.read_bytes())


def register(app, active_tasks=lambda: ()):
    bp=Blueprint("studio_updates",__name__,url_prefix="/api/studio")
    lock=Lock()
    gate=Lock()
    writes=0
    restarting=False

    def occupied():
        manager=app.extensions.get("studio_loras")
        return (writes or active_tasks() or (manager is not None and any(
            job["status"] in {"pending","downloading","cancelling"}
            for job in manager.jobs.snapshot().values())))

    @app.before_request
    def protect_writes():
        nonlocal writes
        if (request.method not in {"POST","PUT","PATCH","DELETE"} or request.blueprint==bp.name
                or request.path in {"/api/preview-batch","/api/catalog-cards"}):
            return
        with gate:
            if restarting:
                return jsonify(error="Studio 正在重启，请稍后再试。"),503
            writes+=1
            g.studio_writing=True

    @app.teardown_request
    def release_write(_):
        nonlocal writes
        if g.pop("studio_writing",False):
            with gate:
                writes-=1

    @bp.before_request
    def local():
        if (request.remote_addr not in {"127.0.0.1","::1"} or
                not re.fullmatch(r"(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?",request.host) or
                request.headers.get("Origin")!=request.host_url.rstrip("/") or
                request.headers.get("Sec-Fetch-Site","same-origin")!="same-origin" or
                request.headers.get("X-Anima-Studio")!="updates"):
            return jsonify(error="请在本机 Studio 中检查更新。"),403

    @bp.after_request
    def private(response):
        response.headers["Cache-Control"]="no-store"
        return response

    @bp.post("/release/status")
    def deployment():
        return jsonify(current=VERSION, instance=app.extensions.get("studio_instance",""),
                       result=studio_update.status(Path(ROOT)))

    @bp.post("/release")
    @bp.post("/release/download")
    @bp.post("/release/install")
    def release():
        nonlocal restarting
        if not lock.acquire(blocking=False):
            return jsonify(error="已有版本检查或下载正在进行。"),409
        try:
            install=request.path.endswith("/install")
            server=app.extensions.get("studio_restart")
            with gate:
                if restarting or install and occupied():
                    return jsonify(error="有生成、下载或保存任务正在进行，请在空闲后更新。"),409
            if install and not server:
                return jsonify(error="请从本机启动器启动 Studio 后再自动更新。"),409
            root=Path(ROOT)/"Runtime"
            root.mkdir(exist_ok=True)
            with tempfile.TemporaryDirectory(dir=root) as folder:
                info=get_latest(folder)
                if not install and not request.path.endswith("/download"):
                    return jsonify(info)
                selection=request.get_json()
                if (not isinstance(selection,dict) or selection.get("tag")!=info["latest"] or selection.get("sha")!=info["sha"] or
                        version_number(info["latest"])<version_number(VERSION)):
                    return jsonify(error="发布信息已变化，请重新检查版本。"),409
                if install and not info["update"]:
                    return jsonify(error="已是最新版，无需重复安装。"),409
                data=package(info,folder)
                if install:
                    job=studio_update.prepare(Path(ROOT), VERSION, info, data)
                    with gate:
                        if occupied():
                            return jsonify(error="已有新任务开始，已取消安装，请稍后再试。"),409
                        restarting=True
                    port, shutdown=server
                    try:
                        studio_update.start_worker(Path(ROOT),job,port)
                    except Exception:
                        with gate:
                            restarting=False
                        raise
                    response=jsonify(run=job.name.rsplit("-",1)[1],latest=info["latest"])
                    response.status_code=202
                    @response.call_on_close
                    def restart():
                        nonlocal restarting
                        try:
                            (job/"continue").touch()
                            shutdown()
                        except OSError:
                            with gate:
                                restarting=False
                    return response
                return send_file(data,mimetype="application/zip",as_attachment=True,download_name=info["file"])
        except DirectError as exc:
            msg={"missing":"GitHub 上暂时没有可用的发布版。","rate":"GitHub 暂时限流，请稍后再试。",
                 "route":"无法核验 DIRECT，已暂停。","forbidden":"GitHub 暂时拒绝访问，请稍后再试。"}
            return jsonify(error=msg.get(exc.reason,"GitHub 直连失败，请稍后重试或查看发布页。")),503
        except (OSError,json.JSONDecodeError,UnicodeError,KeyError,TypeError,AttributeError,
                SyntaxError,zipfile.BadZipFile):
            return jsonify(error="升级包、安装环境或备份校验失败，未替换当前版本。"),502
        except ValueError as exc:
            return jsonify(error=str(exc)),422
        finally:
            lock.release()

    app.register_blueprint(bp)
