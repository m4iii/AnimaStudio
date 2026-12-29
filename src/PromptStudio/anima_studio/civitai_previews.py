"""Only public Civitai thumbnails may use the local Clash listener after DIRECT fails."""
from contextlib import closing
import http.client
import json
from pathlib import Path
import re
import ssl
import tempfile
import time
from urllib.parse import urlsplit

from .civitai_direct import DirectError

MAX_PHOTO = 8 * 1024**2
UUID = re.compile(r"/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/", re.I)


def preview_urls(media):
    if not isinstance(media, str) or not UUID.fullmatch("/" + media + "/"):
        raise ValueError("无公开预览图。")
    return (
        f"https://image.civitai.com/xG1nkqKTMzGDvpLrqFT7WA/{media}/width=450,optimized=true/{media}.jpeg",
        f"https://image-b2.civitai.com/file/civitai-media-cache/{media}/450x%3Cauto%3E_so",
    )


def image_mime(path):
    size = path.stat().st_size
    if not 16 <= size <= MAX_PHOTO:
        raise ValueError("样图大小异常。")
    with path.open("rb") as stream:
        sig = stream.read(16)
        if sig[:4] == b"RIFF" and sig[8:12] == b"WEBP" and sig[12:16] in (b"VP8 ", b"VP8L", b"VP8X"):
            if int.from_bytes(sig[4:8], "little") + 8 == size:
                return "image/webp"
        stream.seek(-12, 2)
        tail = stream.read()
        if sig.startswith(b"\x89PNG\r\n\x1a\n") and tail.endswith(b"IEND\xaeB\x60\x82"):
            return "image/png"
        if sig.startswith(b"\xff\xd8\xff") and tail.endswith(b"\xff\xd9"):
            return "image/jpeg"
    raise ValueError("样图格式无效或文件不完整。")


def clash_port():
    """Query the same local Verge pipe as the project downloader. No config changes."""
    try:
        with open(r"\\.\pipe\verge-mihomo", "r+b", buffering=0) as pipe:
            class PipeSocket:
                def makefile(self, *args):
                    return pipe

            pipe.write(b"GET /configs HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
            response = http.client.HTTPResponse(PipeSocket())
            response.begin()
            if response.status == 200:
                cfg = json.loads(response.read())
                port = cfg.get("mixed-port") or cfg.get("port")
                if type(port) is int and 0 < port <= 65535:
                    return port
    except (OSError, ValueError, AttributeError, http.client.HTTPException):
        pass
    raise DirectError("请检查 Clash 是否已启动。")


# Civitai's 450px endpoint may map the media UUID to a different, opaque
# object name. Only accept that one hop from the authenticated image response.
BLOB_URL = re.compile(
    r"https://blobs-b2\.civitai\.com/file/blobs-managed-public/[A-Za-z0-9]{26}\.(?:webp|png|jpe?g)"
)


def save_body(response, dest, start):
    kind = response.getheader("Content-Type", "").split(";")[0].strip().lower()
    if kind not in {"image/webp", "image/jpeg", "image/png", "application/octet-stream"}:
        raise DirectError("样图源没有返回支持的图片。")
    length = response.length
    if length is not None and not 0 < length <= MAX_PHOTO:
        raise DirectError("样图大小异常。")
    count = 0
    with dest.open("xb") as out:
        while chunk := response.read(65536):
            count += len(chunk)
            if count > MAX_PHOTO or time.monotonic() - start > 25:
                raise DirectError("样图过大或加载超时。")
            out.write(chunk)
    if length is not None and count != length:
        raise DirectError("样图传输不完整。")
    return dest


def clash_thumbnail(media, folder, alternate=False):
    # No URL, credentials or proxy address supplied by a caller.
    target = urlsplit(preview_urls(media)[1 if alternate else 0])
    port = clash_port()
    dest = Path(folder) / "preview.part"
    start = time.monotonic()
    for hop in range(2):
        with closing(http.client.HTTPSConnection("127.0.0.1", port, timeout=10)) as proxy:
            proxy.set_tunnel(target.hostname, 443)
            proxy.request("GET", target.path, headers={
                "Host": target.hostname, "Accept": "image/webp,image/jpeg,image/png",
                "User-Agent": "AnimaPromptStudio/1.0", "Connection": "close",
            })
            with proxy.getresponse() as response:
                if response.status == 200:
                    return save_body(response, dest, start)
                if hop == 0 and response.status in {301, 302, 303, 307, 308}:
                    location = response.getheader("Location", "")
                    if not BLOB_URL.fullmatch(location):
                        raise DirectError("已拒绝非样图地址的跳转。")
                    target = urlsplit(location)
                    continue
                raise DirectError(f"样图源返回 HTTP {response.status}。")

def download_thumbnail(media, image, direct, fallback):
    urls = preview_urls(media)
    last_error = ""
    for via in (("direct", "clash") if fallback else ("direct",)):
        for i, url in enumerate(urls):
            with tempfile.TemporaryDirectory(dir=image.parent) as tmp:
                try:
                    if via == "direct":
                        src = direct(url, tmp, maximum=MAX_PHOTO, timeout=6)
                    else:
                        src = fallback(media, tmp, alternate=bool(i))
                    kind = image_mime(src)
                except (DirectError, ValueError) as exc:
                    last_error = str(exc)
                    continue
                except (http.client.HTTPException, ConnectionError, TimeoutError, ssl.SSLError):
                    last_error = "连接超时或中断。"
                    continue
                # Publish only a complete, recognized image, on the same volume.
                src.replace(image)
                return kind, via
    raise DirectError("样图直连和 Clash 均未成功。" + last_error)
