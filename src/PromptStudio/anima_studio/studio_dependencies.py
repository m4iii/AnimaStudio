"""Use local wheels first. Only an explicit install/update may acquire missing wheels."""
from hashlib import sha256
from importlib.metadata import PackageNotFoundError, version
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import sysconfig
import tempfile
from urllib.parse import urlsplit

# Known working distribution set for an empty install. Existing local wheels take priority.
PILLOW = "12.3.0"
PACKAGES = {
    "flask":"3.1.3", "requests":"2.34.2", "websocket-client":"1.9.2",
    "blinker":"1.9.0", "certifi":"2026.11.20", "charset-normalizer":"3.5.3",
    "click":"8.5.1", "colorama":"0.4.6", "idna":"3.22", "itsdangerous":"2.2.0",
    "jinja2":"3.1.6", "markupsafe":"3.0.4", "urllib3":"2.8.1", "werkzeug":"3.1.9",
    "pillow":PILLOW,
}


def _numbers(text):
    match = re.match(r"^(\d+)\.(\d+)(?:\.(\d+))?(?:$|[.+])", text)
    return tuple(int(v or 0) for v in match.groups()) if match else ()


def _requirements(path):
    # Only plain distribution names and numeric minimums, never pip options, paths or URLs.
    result = {"pillow": PILLOW}
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        name, _, minimum = line.strip().lower().partition(">=")
        if name not in PACKAGES or not re.fullmatch(r"\d+\.\d+(?:\.\d+)?", minimum):
            raise ValueError("安装包包含未识别的依赖项，请检查依赖清单。")
        result[name] = minimum
    return result


def _compatible(filename, name, minimum=None):
    fields = filename.split("-")
    if (len(fields) not in (5, 6) or fields[0].lower() != name.replace("-", "_")
            or not re.fullmatch(r"[A-Za-z0-9._+-]+\.whl", filename)):
        return False
    python = "cp%d%d" % sys.version_info[:2]
    platform = sysconfig.get_platform().replace("-", "_").replace(".", "_")
    return ((not minimum or _numbers(fields[1]) >= _numbers(minimum))
            and set(fields[-3].split(".")) & {"py3", python}
            and fields[-2] in {"none", python, "abi3"}
            and fields[-1] in {"any.whl", platform + ".whl"})


def _fetch_wheel(name, directory):
    from .civitai_direct import _receive_direct, DirectError
    # Fetch one binary wheel from PyPI. Never let pip resolve URLs or build source packages.
    release = PACKAGES[name]
    try:
        source = _receive_direct(f"https://pypi.org/pypi/{name}/{release}/json",
                                 directory, maximum=4*1024**2, timeout=15)
        candidates = json.loads(source.read_bytes())["urls"]
        for item in candidates:
            filename = item["filename"]
            if not _compatible(filename, name) or item.get("yanked") or filename.split("-")[1] != release:
                continue
            url = urlsplit(item["url"])
            if (url.scheme != "https" or url.netloc != "files.pythonhosted.org"
                    or not url.path.endswith("/"+filename) or not 0 < item["size"] <= 24*1024**2):
                continue
            wheel = _receive_direct(item["url"], directory, maximum=item["size"], timeout=45)
            if (wheel.stat().st_size != item["size"]
                    or sha256(wheel.read_bytes()).hexdigest() != item["digests"]["sha256"]):
                raise ValueError("依赖包校验失败 " + name)
            if wheel.name != filename:
                wheel.rename(directory/filename)
            return directory/filename
    except (DirectError, OSError, ValueError, KeyError, TypeError) as exc:
        raise ValueError(f"无法直连获取 {name}，请检查网络或提供离线 wheels 目录。") from exc
    raise ValueError("未找到适合当前 Python 的二进制包 " + name)


def install(python, folders, requirements, *, target=None, only_pillow=False):
    """All pip inputs are local. A failed online lookup never triggers a proxy retry."""
    env = {k:v for k,v in os.environ.items()
           if not k.upper().startswith(("PIP_", "PYTHON")) and not k.lower().endswith("_proxy")}
    env.update(PIP_CONFIG_FILE=os.devnull, NO_PROXY="*", PIP_DISABLE_PIP_VERSION_CHECK="1", PIP_NO_INDEX="1")
    cmd = [python, "-I", "-m", "pip", "--disable-pip-version-check", "--no-input",
           "install", "--no-index", "--only-binary=:all:", "--no-cache-dir", "--no-compile"]
    if target is not None:
        cmd.extend(["--target", target])
    if only_pillow:
        cmd.append("--no-deps")
    cmd.extend(f"{name}>={minimum}" for name, minimum in requirements.items())
    with tempfile.TemporaryDirectory() as tmp:
        cache = Path(tmp).resolve()
        local = [p for p in folders if p and p.is_dir()]
        for folder in [*local, cache]:
            cmd.extend(["--find-links", folder])
        for name in (["pillow"] if only_pillow else PACKAGES):
            if not any(_compatible(p.name, name, requirements.get(name)) for d in local for p in d.glob("*.whl")):
                _fetch_wheel(name, cache)
        subprocess.run(cmd, env=env, check=True, timeout=90)


def _missing(requirements):
    missing = set()
    for name, minimum in requirements.items():
        try:
            if _numbers(version(name)) < _numbers(minimum):
                missing.add(name)
        except PackageNotFoundError:
            missing.add(name)
    return missing


def activate(root, *, installing=False, wheels=None, requirements=None):
    """Keep page updates out of the live virtual environment, including during rollback."""
    wanted = _requirements(requirements or root/"PromptStudio/requirements.txt")
    missing = _missing(wanted)
    if not missing:
        return
    runtime = root/"Runtime"
    revision = sha256(json.dumps(wanted, sort_keys=True).encode()).hexdigest()[:16]
    key = f"{revision}-{sys.implementation.cache_tag}-{sysconfig.get_platform()}"
    folder = runtime/"studio-packages"/key
    if folder.resolve() != folder:
        raise ValueError("依赖目录不能是链接。")
    if not folder.exists() and installing:
        folder.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=folder.parent) as tmp:
            stage = Path(tmp)/"site"
            sources = [wheels, root/"Setup/wheels", root/"wheels"]
            single = missing == {"pillow"}
            install(sys.executable, sources, {"pillow": wanted["pillow"]} if single else wanted,
                    target=stage, only_pillow=single)
            subprocess.run([sys.executable,"-I","-B","-c",
                            "import sys; sys.path.insert(0, sys.argv[1]); import PIL.Image, flask, requests, websocket",stage],
                           check=True, timeout=10)
            stage.rename(folder)
    if folder.is_dir():
        sys.path.insert(0, str(folder))
    if _missing(wanted):
        raise RuntimeError("Studio 依赖尚未就绪，请重新运行 Install.cmd。")
