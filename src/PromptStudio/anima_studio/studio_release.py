"""Explicit, local-only release checks. Nothing here executes or installs a package."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import tempfile
from threading import Lock
import zipfile

from flask import Blueprint, jsonify, request, send_file

from .civitai_direct import DirectError, _receive_direct
from .local_controls import ROOT

VERSION = "v0.1.0"
REPO = "m4iii/AnimaStudio"
SITE = f"https://github.com/{REPO}/releases"
LATEST = f"https://api.github.com/repos/{REPO}/releases/latest"
TAG = re.compile(r"v(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})",re.ASCII)
LIMIT = 32 * 1024**2


def version_number(value):
    match=TAG.fullmatch(value) if isinstance(value,str) else None
    if not match:
        raise ValueError("GitHub 版本号格式无效。")
    return tuple(map(int,match.groups()))


def inspect_release(data):
    if not isinstance(data,dict) or data.get("draft") or data.get("prerelease"):
        raise ValueError("尚无可用的正式发布版。")
    tag=data.get("tag_name")
    latest=version_number(tag)
    if data.get("html_url")!=f"{SITE}/tag/{tag}":
        raise ValueError("发布来源与当前仓库不一致。")
    filename=f"AnimaPromptStudio-{tag}.zip"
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
    return inspect_release(json.loads(raw.read_bytes()))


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


def register(app):
    bp=Blueprint("studio_updates",__name__,url_prefix="/api/studio")
    lock=Lock()

    @bp.before_request
    def local():
        if (request.remote_addr not in {"127.0.0.1","::1"} or
                request.headers.get("Origin")!=request.host_url.rstrip("/") or
                request.headers.get("Sec-Fetch-Site","same-origin")!="same-origin" or
                request.headers.get("X-Anima-Studio")!="updates"):
            return jsonify(error="请在本机 Studio 中检查更新。"),403

    @bp.after_request
    def private(response):
        response.headers["Cache-Control"]="no-store"
        return response

    @bp.post("/release")
    @bp.post("/release/download")
    def release():
        if not lock.acquire(blocking=False):
            return jsonify(error="已有版本检查或下载正在进行。"),409
        try:
            root=Path(ROOT)/"Runtime"
            root.mkdir(exist_ok=True)
            with tempfile.TemporaryDirectory(dir=root) as folder:
                info=get_latest(folder)
                if not request.path.endswith("/download"):
                    return jsonify(info)
                selection=request.get_json()
                if (not isinstance(selection,dict) or selection.get("tag")!=info["latest"] or selection.get("sha")!=info["sha"] or
                        version_number(info["latest"])<version_number(VERSION)):
                    return jsonify(error="发布信息已变化，请重新检查版本。"),409
                data=package(info,folder)
                return send_file(data,mimetype="application/zip",as_attachment=True,download_name=info["file"])
        except DirectError as exc:
            msg={"missing":"GitHub 上暂时没有可用的发布版。","rate":"GitHub 暂时限流，请稍后再试。",
                 "route":"无法核验 DIRECT，已暂停。","forbidden":"GitHub 暂时拒绝访问，请稍后再试。"}
            return jsonify(error=msg.get(exc.reason,"GitHub 直连失败，请稍后重试或查看发布页。")),503
        except (OSError,json.JSONDecodeError,UnicodeError):
            return jsonify(error="无法读取版本信息或发布包。"),502
        except ValueError as exc:
            return jsonify(error=str(exc)),422
        finally:
            lock.release()

    app.register_blueprint(bp)
