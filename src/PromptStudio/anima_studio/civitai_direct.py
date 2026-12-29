"""All Civitai traffic stays in the existing, route-guarded DirectFetch process."""
import json
import os
import re
from pathlib import Path
from queue import Queue, Empty
import subprocess
import threading
import time
from urllib.parse import urlsplit

from .local_controls import ROOT

FETCH = Path(os.getenv("ANIMA_DIRECT_FETCH") or ROOT.parent / "Tools/DirectDownloader/app/DirectFetch.exe")
WATCH = Path(os.getenv("ANIMA_FLOWWATCH") or ROOT.parent.parent / "Tools/FlowWatch/dist/FlowWatch.exe")
FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)
HOSTS = {"civitai.red", "image-b2.civitai.com", "image.civitai.com"}


class DirectError(RuntimeError):
    def __init__(self, message, reason=""):
        super().__init__(message)
        self.reason = reason


def transfer_error(detail, paused=False):
    # Only surface known diagnostic codes. A redirect can contain a signed URL.
    if "DIRECT" in detail or paused:
        return DirectError("无法核验 DIRECT，任务已暂停。", "route")
    code = re.search(r"\bHTTP\s+(401|403|404|410|429)\b", detail)
    if code:
        status = code[1]
        if status == "401":
            return DirectError("HTTP 401 · Civitai 要求登录或授权，当前请求没有访问权限。", "auth")
        if status == "403":
            return DirectError("HTTP 403 · 服务器拒绝访问，请核对原页权限或链接有效期。", "forbidden")
        if status == "429":
            return DirectError("HTTP 429 · Civitai 暂时限流，请稍后重试。", "rate")
        return DirectError(f"HTTP {status} · 该 Civitai 资源已不可用。", "missing")
    if re.search(r"TLS|SSL|handshake|握手|证书", detail, re.I):
        return DirectError("直连时 TLS 握手失败，请稍后重试或导入已下载的文件。", "tls")
    return DirectError("Civitai 直连失败，未切换代理。请稍后重试。", "network")


def check_route(env):
    # DirectFetch itself checks the active TUN rule before every connection and
    # verifies the actual socket chain, including on redirects. Do not fall back.
    if not FETCH.is_file() or not WATCH.is_file():
        raise DirectError("未找到 DirectFetch 或 FlowWatch，已暂停。")
    try:
        check = subprocess.run([str(WATCH), "inspect", str(FETCH), "--json"],
                               capture_output=True, creationflags=FLAGS, env=env, timeout=10)
        report = json.loads(check.stdout)
        if check.returncode or report.get("ok") is not True:
            raise ValueError()
        for row in report["data"]["rows"]:
            if str(row.get("path")).casefold() == str(FETCH).casefold() and row.get("route") != "DIRECT":
                raise ValueError()
    except (OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired):
        raise DirectError("FlowWatch 无法核验当前线路，已暂停。") from None


def checked_api_key(value):
    if (not isinstance(value,str) or not 8 <= len(value) <= 1024 or
            not re.fullmatch(r"[a-zA-Z0-9._~+/-]+=*",value)):
        raise ValueError("请输入 Civitai 账户生成的 API Key，不要填写网址或登录密码。")
    return value


def fetch(url, folder, *, maximum, timeout, notify=None, cancel=None, api_key=None):
    """Receive a single untrusted file inside a fresh private staging directory."""
    parts = urlsplit(url)
    if parts.scheme != "https" or parts.netloc not in HOSTS:
        raise DirectError("下载地址不在 Civitai 来源列表中。")
    if api_key is not None:
        checked_api_key(api_key)
        if (parts.netloc!="civitai.red" or parts.fragment or
                not re.fullmatch(r"/api/download/models/[0-9]+",parts.path) or
                (parts.query and not all(re.fullmatch(r"(type|format|size|fp)=[a-zA-Z0-9._%+-]{1,120}",part)
                                         for part in parts.query.split("&")))):
            raise DirectError("只允许向 Civitai 的模型下载接口提交授权。")
    return _receive_direct(url,folder,maximum=maximum,timeout=timeout,notify=notify,cancel=cancel,api_key=api_key)


def _receive_direct(url, folder, *, maximum, timeout, notify=None, cancel=None, api_key=None):
    """Callers validate their own fixed service endpoints before using this transport."""
    folder = Path(folder).resolve()
    command=[str(FETCH),url,"-o",str(folder),"--json"]
    if api_key is not None:
        command.append("--civitai-key-stdin")
    env = {k:v for k,v in os.environ.items() if not k.lower().endswith("_proxy")}
    env["NO_PROXY"] = "*"
    check_route(env)
    events = Queue()

    def read(stream):
        try:
            for raw in stream:
                events.put(json.loads(raw))
        except (ValueError, OSError):
            pass
        finally:
            events.put(None)

    with subprocess.Popen(command,env=env,stdin=subprocess.PIPE if api_key else subprocess.DEVNULL,stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, creationflags=FLAGS) as proc:
        reader = threading.Thread(target=read, args=(proc.stdout,), daemon=True)
        reader.start()
        deadline = time.monotonic()+timeout
        last = {}
        try:
            if api_key:
                # The key never enters command-line arguments, the environment or a file.
                with proc.stdin as pipe:
                    pipe.write(api_key.encode("ascii")+b"\n")
                api_key=None
            while True:
                if cancel is not None and cancel.is_set():
                    raise DirectError("已取消")
                if time.monotonic()>deadline:
                    raise DirectError("直连超时，请稍后重试。未切换代理。")
                try:
                    ev = events.get(timeout=.25)
                except Empty:
                    continue
                if ev is None:
                    break
                last = ev
                count = int(ev.get("bytes") or ev.get("done") or 0)
                total = int(ev.get("total") or 0)
                if max(count,total) > maximum:
                    raise DirectError("接收内容超出预期大小。")
                if count and not ev.get("direct"):
                    raise DirectError("无法确认 DIRECT，已停止。")
                if notify and ev.get("state") == "running":
                    notify(count,total,ev.get("speed") or 0)
            if proc.wait(timeout=5) or last.get("state")!="done" or last.get("direct") is not True:
                detail = str(last.get("stage",""))
                raise transfer_error(detail, last.get("state")=="paused")
            source = Path(last["path"]).resolve()
            if source.parent != folder or not source.is_file() or not 0 < source.stat().st_size <= maximum:
                raise DirectError("下载文件校验失败。")
            return source
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
            reader.join(timeout=2)
