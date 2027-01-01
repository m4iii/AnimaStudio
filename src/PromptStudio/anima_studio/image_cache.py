"""Map known remote preview URLs to local, content-checked cache files."""

from hashlib import sha256
import json
import mimetypes
import re
import subprocess
import tempfile
import threading
from pathlib import Path
from urllib.parse import quote, urlparse

from flask import send_file

from .config import project_path
from .local_controls import ROOT

from .civitai_direct import FETCH as DIRECT
PREVIEW_SLOTS = threading.BoundedSemaphore(3)
ALLOWED = {"cdn.jsdelivr.net", "fastly.jsdelivr.net", "blobs.animadex.net", "raw.githubusercontent.com"}

DEFAULT_TIMEOUT_SECONDS = 45
USER_AGENT = "Anima-Prompt-Studio/1.0"


class ImageCache:
    def __init__(self, config, log):
        self.config, self.log = config, log
        directory = config.get("data", {}).get("image_cache_dir", "data/image_cache")
        self.cache_dir = project_path(directory)
        seconds = config.get("image_cache", {}).get("timeout_seconds")
        self.timeout = int(seconds or DEFAULT_TIMEOUT_SECONDS)

    def cached_url(self, remote_url):
        url = normalize_remote_url(remote_url)
        if not url:
            return ""
        query = quote(url, safe="")
        return "/api/cached-image/" + url_digest(url) + "?url=" + query

    def tag_payload(self, tag):
        payload = tag.copy()
        payload["has_image"] = False
        for field in ("image", "image_p2"):
            if field not in payload:
                continue
            remote_url = normalize_remote_url(payload[field])
            payload[field] = self.cached_url(remote_url)
            if remote_url:
                payload["remote_" + field] = remote_url
                payload["cached" if field == "image" else "cached_p2"] = self._paths_for(remote_url)[0].is_file()
                payload["has_image"] = True
        return payload

    def send(self, digest, remote_url):
        url = normalize_remote_url(remote_url)
        if not url or url_digest(url) != digest:
            raise ValueError("预览地址与缓存标识不匹配")
        image, info = self._paths_for(url)
        if not image.is_file():
            self._download(url, image, info)
        mime = read_metadata(info).get("content_type") or guess_content_type(url)
        return send_file(image, mimetype=mime, conditional=True, max_age=24 * 3600)

    def _paths_for(self, remote_url):
        key = url_digest(remote_url)
        target = self.cache_dir / key[:2] / key
        return target.with_suffix(".img"), target.with_suffix(".json")

    def _download(self, remote_url, image_path, metadata_path):
        parsed = urlparse(remote_url)
        if parsed.scheme != "https" or parsed.hostname not in ALLOWED or parsed.username or parsed.port:
            raise ValueError("未登记的预览图来源")
        if parsed.username is not None or parsed.password is not None:
            raise ValueError("预览地址不允许带身份信息")
        image_path.parent.mkdir(exist_ok=True, parents=True)
        with PREVIEW_SLOTS, tempfile.TemporaryDirectory(dir=image_path.parent) as dest:
            if image_path.is_file():
                return
            urls = [remote_url]
            match = re.fullmatch(r"/gh/([a-zA-Z0-9_-]+/[a-zA-Z0-9_.-]+)@([a-zA-Z0-9_.-]+)/(.+)", parsed.path)
            if match and parsed.hostname in {"fastly.jsdelivr.net","cdn.jsdelivr.net"}:
                urls.append("https://raw.githubusercontent.com/{}/{}/{}".format(*match.groups()))
            if parsed.hostname == "raw.githubusercontent.com" and parsed.path.startswith("/nregret/AnimaTags-DB/"):
                ref, name = parsed.path.split("/", 4)[3:]
                urls.append(f"https://fastly.jsdelivr.net/gh/nregret/AnimaTags-DB@{ref}/{name}")
            for url in urls:
                result = subprocess.run([str(DIRECT), url, "-o", dest, "--json"],
                    capture_output=True, timeout=self.timeout, creationflags=subprocess.CREATE_NO_WINDOW)
                events = [json.loads(line) for line in result.stdout.splitlines() if line.strip()]
                last = events[-1] if events else {}
                if last.get("direct") is not True or result.returncode == 3:
                    raise RuntimeError("无法核实直连，已停止请求")
                if not result.returncode and last.get("state") == "done":
                    break
            else:
                raise RuntimeError(last.get("stage") or "预览图暂不可用")
            src = Path(last["path"]).resolve()
            if src.parent != Path(dest).resolve() or src.stat().st_size > 16*1024*1024:
                raise ValueError("无效的预览图")
            with src.open("rb") as f:
                sig = f.read(16)
            if sig[:4] == b"RIFF" and sig[8:12] == b"WEBP":
                content_type = "image/webp"
            elif sig.startswith(b"\x89PNG"):
                content_type = "image/png"
            elif sig.startswith(b"\xff\xd8\xff"):
                content_type = "image/jpeg"
            else:
                raise ValueError("预览图格式不支持")
            src.replace(image_path)
            size = image_path.stat().st_size
            record = dict(source_url=remote_url, content_type=content_type, bytes=size)
            # Keep a partially written record out of simultaneous cache reads.
            staged = Path(dest) / metadata_path.name
            staged.write_text(json.dumps(record, ensure_ascii=False), encoding="utf-8")
            staged.replace(metadata_path)
        self.log.info("预览图已缓存", path=str(image_path), bytes=size, url=remote_url)


def normalize_remote_url(value):
    candidate = str(value or "").strip()
    try:
        parsed = urlparse(candidate)
        if parsed.hostname and parsed.scheme in ("https", "http"):
            return candidate
    except ValueError:
        pass
    return ""


def url_digest(remote_url):
    return sha256(remote_url.encode()).hexdigest()


def clean_content_type(value):
    media, _, _ = str(value or "").partition(";")
    return media.strip().lower()


def guess_content_type(remote_url):
    filename = urlparse(remote_url).path.rsplit("/", 1)[-1]
    # Some Windows installations omit WebP from their extension registry.
    if filename.lower().endswith(".webp"):
        return "image/webp"
    mime, _ = mimetypes.guess_type(filename)
    return mime or "application/octet-stream"


def read_metadata(path):
    try:
        record = json.loads(path.read_bytes())
    except (OSError, ValueError):
        return {}
    return record if isinstance(record, dict) else {}
