"""Direct HTTPS for installation only. No pip network, proxy fallback or redirects."""
import http.client
import ipaddress
import os
from pathlib import Path
import socket
import ssl
import subprocess
import tempfile
from urllib.parse import urlsplit

from . import civitai_direct as guarded

HOSTS = frozenset(("raw.githubusercontent.com", "pypi.org", "files.pythonhosted.org"))


def _physical_source(ip):
    # When there is no local route verifier use only the selected physical
    # interface on Windows. A tunnel, VPN, ambiguous source or error stops setup.
    if os.name != "nt" or not ipaddress.IPv4Address(ip).is_global:
        raise ValueError("无法确认直连。")
    shell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    script = r"""
    $ErrorActionPreference = "Stop"
    $up = @(Get-NetAdapter | Where-Object { $_.Status -eq "Up" })
    if ($up | Where-Object { ($_.Name + " " + $_.InterfaceDescription) -match "clash|mihomo|tun[0-9]*\b|wireguard|openvpn|tap-windows" }) { exit 2 }
    $route = @(Find-NetRoute -RemoteIPAddress $env:STUDIO_TARGET_IP |
        Where-Object { $_.IPAddress -and $_.InterfaceIndex })
    if ($route.Count -ne 1) { exit 3 }
    $nic = @(Get-NetAdapter -Physical | Where-Object { $_.ifIndex -eq $route[0].InterfaceIndex -and $_.Status -eq "Up" })
    if ($nic.Count -ne 1) { exit 4 }
    $route[0].IPAddress
    """
    try:
        env = dict(os.environ, STUDIO_TARGET_IP=ip)
        result = subprocess.run([shell, "-NoProfile", "-NonInteractive", "-Command", script],
                                env=env, capture_output=True, timeout=12, check=True,
                                creationflags=subprocess.CREATE_NO_WINDOW)
        return str(ipaddress.IPv4Address(result.stdout.decode("ascii").strip()))
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        raise ValueError("无法确认物理网卡直连，未尝试代理。") from exc


def _receive_https(parts, folder, maximum, timeout):
    # Resolve once, check the route to that IP and pin it for TCP. Verify TLS
    # against the original hostname. http.client ignores environment/PAC proxies.
    host = parts.hostname
    answers = socket.getaddrinfo(host, 443, socket.AF_INET, socket.SOCK_STREAM)
    if not answers:
        raise ValueError("无法解析下载地址。")
    ip = answers[0][4][0]
    source = _physical_source(ip)
    context = ssl.create_default_context()
    conn = http.client.HTTPSConnection(host, timeout=timeout, context=context)
    output = None
    try:
        with socket.create_connection((ip, 443), timeout, (source, 0)) as tcp:
            if tcp.getsockname()[0] != source or tcp.getpeername()[0] != ip or _physical_source(ip) != source:
                raise ValueError("直连线路已变化。")
            conn.sock = context.wrap_socket(tcp, server_hostname=host)
            conn.request("GET", parts.path, headers={"User-Agent": "AnimaStudio-Installer/1", "Connection": "close"})
            with conn.getresponse() as response:
                if response.status != 200:
                    raise ValueError(f"下载失败，HTTP {response.status}。")
                if response.length is not None and response.length > maximum:
                    raise ValueError("接收内容过大。")
                with tempfile.NamedTemporaryFile(dir=folder, delete=False) as stream:
                    output = Path(stream.name)
                    while block := response.read(128 * 1024):
                        if stream.tell() + len(block) > maximum:
                            raise ValueError("下载超过预期大小。")
                        stream.write(block)
                    if not stream.tell() or response.length:
                        raise ValueError("下载内容不完整。")
                return output
    except BaseException:
        if output is not None:
            output.unlink(missing_ok=True)
        raise
    finally:
        conn.close()


def receive(url, folder, *, maximum, timeout):
    parts = urlsplit(url)
    if (parts.scheme != "https" or parts.netloc not in HOSTS or parts.query or parts.fragment
            or not parts.path.startswith("/") or ".." in parts.path.split("/")):
        raise ValueError("安装资源来源无效。")
    if os.environ.get("ANIMA_SETUP_OFFLINE") == "1":
        raise ValueError("离线模式下缺少本地资源。")
    try:
        if (guarded.FETCH.is_file() or guarded.WATCH.is_file()
                or os.environ.get("ANIMA_DIRECT_FETCH") or os.environ.get("ANIMA_FLOWWATCH")):
            return guarded._receive_direct(url, folder, maximum=maximum, timeout=timeout)
        return _receive_https(parts, folder, maximum, timeout)
    except (guarded.DirectError, http.client.HTTPException, subprocess.SubprocessError) as exc:
        raise ValueError("无法完成直连下载，未切换代理。") from exc
