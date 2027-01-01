"""Set up a new Studio or update the program in an existing workspace."""
import argparse
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import venv

import uninstall
from assemble import HERE, digest, materialize, prepare, read, save_installation
from setup_catalogs import BUILTIN, install_extensions, install_tags

sys.path.insert(0, str(HERE/"src/PromptStudio"))
from anima_studio import studio_dependencies, studio_update

RECIPE = json.loads((HERE / "assembly.json").read_bytes())
BASE = "anima-base-v1.0.safetensors"
MODELS = {"diffusion_models": ("unet_name", BASE, "unet"),
          "text_encoders": ("clip_name", "qwen_3_06b_base.safetensors", "clip"),
          "vae": ("vae_name", "qwen_image_vae.safetensors", "vae")}
PORT = 8188


def local(path):
    if not path:
        return None
    p = Path(path).expanduser()
    if str(p).startswith(("\\\\", "//")) or not p.is_absolute():
        return None
    try:
        p = p.resolve()
        if not str(p).startswith(("\\\\", "//")) and p.exists():
            return p
    except (ValueError, OSError, RuntimeError):
        pass
    return None


def env_path(key):
    if key in os.environ:
        p = local(os.environ[key])
        if p is None:
            raise ValueError(f"{key} 必须指向存在的本机绝对路径")
        return p


def pick(paths, predicate):
    for p in dict.fromkeys(paths):
        try:
            if p and predicate(p):
                return p.resolve()
        except (OSError, UnicodeError):
            pass


def probe(port, path):
    # Only literal loopback, no proxies or redirects. Never submit a workflow.
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
    try:
        c.request("GET", path)
        r = c.getresponse()
        if r.status == 200:
            return json.loads(r.read(4 * 1024**2))
    except (OSError, http.client.HTTPException, ValueError):
        pass
    finally:
        c.close()


def running_ports():
    if os.name != "nt":
        return []
    # Only port numbers leave the process query, never the full command lines.
    ps = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    script = r"""
    Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='pythonw.exe'" |
      Where-Object { $_.CommandLine -match 'main\.py' -and $_.CommandLine -match '--port[= ]+(\d+)' } |
      ForEach-Object { if ($_.CommandLine -match '--port[= ]+(\d+)') { $Matches[1] } }
    """
    try:
        r = subprocess.run([ps, "-NoProfile", "-NonInteractive", "-Command", script],
                           capture_output=True, timeout=7, creationflags=subprocess.CREATE_NO_WINDOW)
        return [int(v) for v in r.stdout.split() if v.isdigit() and 0 < int(v) <= 65535][:16]
    except (OSError, subprocess.TimeoutExpired):
        return []


def arguments(argv, key):
    for i, token in enumerate(argv):
        if token.startswith(key + "="):
            yield token[len(key)+1:]
        elif token == key:
            for arg in argv[i+1:]:
                if arg.startswith("-"):
                    break
                yield arg


def is_comfy(p):
    return (p/"main.py").is_file() and (p/"folder_paths.py").is_file() and (p/"comfy").is_dir()


def find_service(port, explicit):
    found = []
    for n in ([port] if port else dict.fromkeys([PORT, 8000, *running_ports()])):
        stats = probe(n, "/system_stats")
        system = stats.get("system") if isinstance(stats, dict) else None
        if not isinstance(system, dict) or not system.get("comfyui_version") or "devices" not in stats:
            continue
        args = [a for a in (system.get("argv") or []) if isinstance(a, str)]
        main = local(args[0]) if args else None
        root = main.parent if main and main.name.lower()=="main.py" and is_comfy(main.parent) else None
        if explicit and root and root != explicit:
            if port:
                raise ValueError("所选端口和 --comfy 指向不同的安装")
            continue
        found.append((n, root, args))
    if len(found) > 1:
        raise ValueError("检测到多个 ComfyUI，请用 --comfy-port 选择 " + ", ".join(str(x[0]) for x in found))
    if not found and not port and explicit and listening(PORT):
        raise ValueError("8188 正被其他服务占用，请指定 --comfy-port")
    return found[0] if found else (port or PORT, None, None)


def listening(port):
    with socket.socket() as sock:
        sock.settimeout(.3)
        return sock.connect_ex(("127.0.0.1", port)) == 0


def _relative_name(value):
    if not isinstance(value, str):
        return False
    parts = value.replace("\\", "/").split("/")
    return all(x not in ("", ".", "..") and ":" not in x and "\0" not in x for x in parts)


def _matching(root, filename):
    # Look only under known model directories. Never walk the drive or a home folder.
    if not root.is_dir():
        return []
    try:
        if (root/filename).is_file():
            return [root/filename]
        return [p for p in root.rglob(filename)
                if p.is_file() and p.resolve().is_relative_to(root.resolve())]
    except (OSError, ValueError, RuntimeError):
        return []


def model_info(dirs, port, online, extra=None):
    output = {}
    for key, (field, filename, alias) in MODELS.items():
        names = probe(port, "/models/"+key) if online else None
        matching = list(dict.fromkeys(s for s in names if _relative_name(s)
                        and s.replace("\\","/").split("/")[-1].casefold() == filename.casefold())) if isinstance(names,list) else []
        if len(matching)>1 and filename not in matching:
            raise ValueError("多个同名模型，请在 ComfyUI 中消除歧义 " + filename)
        relative = filename if filename in matching or not matching else matching[0]
        roots = list(dict.fromkeys([*(extra or {}).get(key, []),
                                    *(d/sub for d in dirs for sub in (key,alias))]))
        valid = lambda p: p.is_file() and p.stat().st_size > 0
        file = pick([d/relative for d in [*roots,*dirs]], valid)
        if not file:
            for folder in roots:
                hits = [p for p in _matching(folder,filename) if valid(p)]
                if len(hits)>1:
                    raise ValueError("找到多个同名模型，请指定 --models " + filename)
                if hits:
                    file = hits[0].resolve()
                    if not matching:
                        relative = str(hits[0].relative_to(folder))
                    break
        output[field] = (relative,file,bool(matching))
    return output


def desktop_base():
    # ComfyUI Desktop keeps the user's models separate from the application.
    if not os.environ.get("APPDATA"):
        return None
    path = Path(os.environ["APPDATA"])/"ComfyUI/config.json"
    try:
        return local(json.loads(path.read_bytes()).get("basePath"))
    except (OSError, ValueError, AttributeError, TypeError):
        return None


def profile_roots(files):
    """Read ComfyUI's ordinary path-only YAML mappings, including | lists, without executing YAML."""
    categories = {"diffusion_models":"diffusion_models", "unet":"diffusion_models",
                  "text_encoders":"text_encoders", "clip":"text_encoders", "vae":"vae", "loras":"loras"}
    result = {key: [] for key in set(categories.values())}
    for path in dict.fromkeys(files):
        try:
            if not path.is_file() or path.stat().st_size>256*1024:
                continue
            sections = []
            current = None
            for raw in path.read_text("utf-8-sig").splitlines():
                value = raw.split(" #",1)[0].strip()
                if not value or value.startswith("#"):
                    continue
                if not raw[0].isspace():
                    sections.append({})
                    current = None
                    continue
                if not sections:
                    continue
                key, sep, item = value.partition(":")
                if sep and key in {*categories,"base_path"}:
                    current = key
                    if item.strip() in ("|", "|-", ""):
                        continue
                    value = item.strip()
                elif not current or (sep and len(key) != 1):
                    current = None
                    continue
                sections[-1].setdefault(current,[]).append(value.strip("'\""))
            for section in sections:
                parent = Path(section.get("base_path", ["."])[0]).expanduser()
                if str(parent).startswith(("\\\\","//")):
                    continue
                base = local(path.parent / parent)
                if not base:
                    continue
                for field, name in categories.items():
                    for sub in section.get(field, []):
                        if sub.startswith(("\\\\","//")):
                            continue
                        directory = local(base / sub)
                        if directory and directory.is_dir() and directory not in result[name]:
                            result[name].append(directory)
        except (OSError, ValueError, RuntimeError):
            continue
    return result


def transfer_tools(dest):
    paths = {}
    for key,tool,rel in (("ANIMA_DIRECT_FETCH","DirectFetch.exe","Tools/DirectDownloader/app"),
                         ("ANIMA_FLOWWATCH","FlowWatch.exe","Tools/FlowWatch/dist")):
        exe = env_path(key) or local(shutil.which(tool))
        if not exe:
            exe = pick((p/rel/tool for d in [dest,HERE] for p in list(d.parents)[:3]), Path.is_file)
        if exe and exe.is_file():
            paths[key]=str(exe)
    return paths


def discover(a):
    dest = (a.upgrade or a.out).resolve()
    explicit = a.comfy.resolve() if a.comfy else env_path("ANIMA_COMFYUI")
    if explicit and not is_comfy(explicit):
        raise ValueError("指定的 ComfyUI 目录缺少 main.py、folder_paths.py 或 comfy")
    port, active, args = find_service(a.comfy_port, explicit)
    online = args is not None
    roots = list(dict.fromkeys([dest.parent,HERE.parent,HERE,Path.cwd().resolve(),Path.home()/"Documents/comfy",
                                Path.home()/"Documents",Path.home()/"Desktop",Path.home()]))
    desktop = desktop_base()
    if desktop:
        roots.append(desktop)
    targets = [d/child for d in roots for child in ("ComfyUI","ComfyUI_windows_portable/ComfyUI","")]
    comfy = explicit or active or pick(targets,is_comfy)
    data = [p for p in (local(p) for p in arguments(args or [],"--base-directory")) if p and p.is_dir()]
    profiles = [p for p in (local(x) for x in arguments(args or [],"--extra-model-paths-config")) if p and p.is_file()]
    if comfy:
        data.append(comfy)
    if desktop and desktop.is_dir():
        data.append(desktop)
    profiles += [p/"extra_model_paths.yaml" for p in data]
    if not online:
        profiles += [p/"extra_model_paths.yaml" for p in (dest.parent,HERE.parent)]
    extra = profile_roots(profiles)
    # Retain an explicit local data override. No user credentials, scripts or
    # executable locations are read from a running ComfyUI's command line.
    tags = a.tags.resolve() if a.tags else BUILTIN
    libraries = a.tools.resolve() if a.tools else env_path("ANIMA_TOOLS_DIR")
    if libraries and not libraries.is_dir():
        raise ValueError("找不到指定的扩展词库目录")
    trusted = list(dict.fromkeys([HERE,HERE.parent,dest.parent,HERE.parent/"Anima",dest.parent/"Anima"]))
    candidates = list(dict.fromkeys([*data, *(p.parent for p in profiles if p.is_file()), dest, *trusted]))
    dirs = [p/"models" for p in candidates]
    if a.models:
        dirs.insert(0,a.models.resolve())
        extra = {"loras":extra["loras"]}
    models = model_info(dirs,port,online,extra)
    multi = probe(port,"/object_info/LoraLoaderModelOnly") if online else None
    multi = isinstance(multi,dict) and "LoraLoaderModelOnly" in multi
    paths = {}
    # Use an already mapped directory when possible. Do not edit the user's
    # ComfyUI tree, register a plugin or require a second copy of the models.
    mapped = [*extra["loras"], *(p/"models/loras" for p in data)]
    loras = pick([p for p in mapped if p.name.casefold() in ("lora","loras")],Path.is_dir)
    if loras:
        paths["ANIMA_LORA_DIR"]=str(loras)
    for key, value in (("ANIMA_COMFYUI",comfy), ("ANIMA_TOOLS_DIR",libraries), ("ANIMA_BASE_MODEL",models["unet_name"][1])):
        if value:
            paths[key]=str(value)
    paths.update(transfer_tools(dest))
    wheel_dirs = [d/sub for d in trusted for sub in ("wheels","Setup/wheels")]
    wheels = pick([a.wheels.resolve()] if a.wheels else wheel_dirs,
                  lambda p: p.is_dir() and any(p.glob("*.whl")))
    if a.wheels and not wheels:
        raise ValueError("--wheels 目录下未找到 .whl 文件")
    print("Python",sys.version.split()[0],sys.executable)
    print("Studio",RECIPE["version"],"→",dest)
    print("ComfyUI",comfy or "未定位源码",f"http://127.0.0.1:{port}","在线" if online else "未连接")
    print("ComfyUI 原生 LoRA 节点 LoraLoaderModelOnly","已注册" if multi else "未确认")
    print("LoRA",loras or dest/"LoRA")
    for name,path,ok in models.values():
        print("模型",name,"API 已列出" if ok else "API 未确认",path or "未定位本地文件")
    print("基础词表",tags)
    print("离线依赖",wheels or "缺少的依赖将从 PyPI 直连下载")
    return dest,comfy,tags,port,paths,models,wheels


def extras(root, offline):
    sources = [p/"Datasets/extensions" for p in (HERE, HERE.parent,root.parent,HERE.parent/"Anima",root.parent/"Anima")]
    return install_extensions(root, list(dict.fromkeys(sources)), offline=offline)


START = r"""@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
    echo Missing Studio virtual environment. Run Install.cmd again.
    pause
    exit /b 1
)
".venv\Scripts\python.exe" -I -B -X utf8 "Runtime\start_studio.py"
if errorlevel 1 pause
"""

RUNNER = '''"""Apply only this installation's recorded paths, preserving explicit user overrides."""
import json
import os
from pathlib import Path
import subprocess
import sys

root = Path(__file__).resolve().parents[1]
env = os.environ.copy()
for key,value in json.loads((root/"Runtime/studio-paths.json").read_bytes()).items():
    if key in ("ANIMA_COMFYUI","ANIMA_TOOLS_DIR","ANIMA_BASE_MODEL","ANIMA_DIRECT_FETCH","ANIMA_FLOWWATCH"):
        env.setdefault(key,value)
env.pop("PYTHONPATH",None)
env.pop("PYTHONHOME",None)
env["ANIMA_HOST"]="127.0.0.1"
env["PYTHONUTF8"]="1"
env["PYTHONNOUSERSITE"]="1"
studio=root/"PromptStudio"
cfg=json.loads((studio/"config.json").read_bytes())
port=env.get("ANIMA_PORT") or cfg["server"]["port"]
print(f"Studio  http://127.0.0.1:{port}   ComfyUI  {cfg['comfyui']['base_url']}",flush=True)
raise SystemExit(subprocess.call([sys.executable,"-B",str(studio/"app.py")],env=env,cwd=studio))
'''


def configure(root,port,studio_port,paths,models):
    config = root/"PromptStudio/config.json"
    settings = json.loads(config.read_bytes())
    settings["comfyui"]["base_url"] = f"http://127.0.0.1:{port}"
    settings["server"]["port"] = studio_port
    config.write_text(json.dumps(settings,ensure_ascii=False,indent=2)+"\n",encoding="utf8")
    for path in (root/"Workflows").glob("*.json"):
        graph = json.loads(path.read_bytes())
        for node in graph.values():
            for field,(name,_,_) in models.items():
                inputs = node.get("inputs",{})
                if field in inputs and inputs[field] == Path(name).name:
                    inputs[field] = name
        path.write_text(json.dumps(graph,ensure_ascii=False,indent=2)+"\n",encoding="utf8")
    (root/"Runtime/studio-paths.json").write_text(json.dumps(paths,ensure_ascii=False,indent=2),encoding="utf8")


def dependencies(root, wheels, *, upgrading=False):
    for key, path in transfer_tools(root).items():
        os.environ.setdefault(key, path)
    env_path = root/".venv"
    if upgrading and not env_path.exists() and (root/"PromptStudio/.venv/pyvenv.cfg").is_file():
        env_path = root/"PromptStudio/.venv"
    exe = env_path/("Scripts/python.exe" if os.name=="nt" else "bin/python")
    if env_path.resolve()!=env_path or env_path.is_symlink():
        raise ValueError("请使用工作区独立的 .venv 目录")
    existing = env_path.exists()
    if not existing:
        venv.create(env_path, with_pip=True)
    if not (env_path/"pyvenv.cfg").is_file() or not exe.is_file():
        raise ValueError("独立虚拟环境不完整，已停止")
    if upgrading and existing:
        # A page upgrade uses the same isolated packages. Never upgrade a live venv in place.
        check = ("import sys, pathlib; sys.path.insert(0, sys.argv[1]); "
                 "from anima_studio.studio_dependencies import activate; "
                 "activate(pathlib.Path(sys.argv[2]), installing=True, "
                 "requirements=pathlib.Path(sys.argv[1])/'requirements.txt', "
                 "wheels=pathlib.Path(sys.argv[3]) if sys.argv[3] else None); "
                 "import flask, requests, websocket, PIL.Image")
        result = subprocess.run([exe,"-I","-B","-c",check,HERE/"src/PromptStudio",root,wheels or ""])
        if result.returncode:
            raise ValueError("依赖准备失败，未替换程序。请检查网络或本地 wheels 后重试。")
        return env_path
    req = HERE/"src/PromptStudio/requirements.txt"
    if digest(read(req)) != RECIPE["files"]["PromptStudio/requirements.txt"]["sha256"]:
        raise ValueError("依赖清单与安装包不符")
    studio_dependencies.install(exe, [wheels,root/"Setup/wheels",root/"wheels"], studio_dependencies._requirements(req))
    subprocess.run([exe,"-I","-m","pip","--disable-pip-version-check","check"],check=True)
    subprocess.run([exe,"-I","-B","-c","import flask, requests, websocket, PIL.Image"],check=True)
    return env_path


def install_tools(root, env_path, created=False):
    """Install the two shortcuts without claiming a pre-existing Python environment."""
    paths = uninstall.checked(root, "Runtime/studio-paths.json")
    if not paths.exists():
        with paths.open("x", encoding="utf8") as out:
            out.write("{}")
    receipt = uninstall.checked(root, uninstall.OWNED)
    previous = receipt.read_bytes() if receipt.is_file() else None
    owned = json.loads(previous) if previous else {}
    launchers = owned.setdefault("launchers", {})
    if created and env_path == root/".venv" and env_path.is_dir():
        owned["environment"] = uninstall.environment_digest(env_path)
    for name, text in {
        "Start_Studio.cmd": START.replace(".venv\\",str(env_path.relative_to(root))+"\\"),
        "Runtime/start_studio.py": RUNNER,
        "Runtime/uninstall.py": read(HERE/"uninstall.py"),
        "Uninstall.cmd": read(HERE/"Uninstall.cmd").replace("%~dp0uninstall.py", "%~dp0Runtime\\uninstall.py"),
    }.items():
        path = uninstall.checked(root, name)
        try:
            before = uninstall.checksum(path) if path.is_file() else None
        except UnicodeError:
            continue
        if before != digest(text):
            if before != launchers.get(name) and before is not None:
                continue
            if name.endswith(".cmd"):
                text = text.replace("\n", "\r\n")
            studio_update.atomic(path, text.encode("utf8"))
        launchers[name] = uninstall.checksum(path)
    if not previous or json.loads(previous) != owned:
        studio_update.write_json(receipt, owned)


def installed(root):
    runtime = root/"Runtime"
    config = root/"PromptStudio/config.json"
    if (not runtime.is_dir() or runtime.resolve()!=runtime or not config.is_file()
            or config.resolve()!=config):
        raise ValueError("请选择已有的 Studio 工作区，或指定一个全新目录")
    if listening(int(json.loads(config.read_bytes())["server"]["port"])):
        raise ValueError("请先关闭该工作区的 Studio，ComfyUI 可继续运行")
    marker = root/studio_update.META
    if marker.resolve()!=marker:
        raise ValueError("安装记录不能是链接")
    if marker.is_file():
        raw = marker.read_bytes()
        record = json.loads(raw)
        return raw, record
    # The first distribution had no installation record. Recognise it by shipped files.
    hashes = json.loads((HERE/"migration-0.1.0.json").read_bytes())
    if marker.parent.exists() or digest(read(root/"PromptStudio/app.py")) != hashes["PromptStudio/app.py"]:
        raise ValueError("无法确认 PromptStudio/app.py 的原始版本，未覆盖本地文件")
    return None, {"version":"v0.1.0", "files":{k:{"sha256":v} for k,v in hashes.items()}}


def migrate(root, wheels=None):
    before, old = installed(root)
    current = old["version"]
    if not re.fullmatch(r"v\d+\.\d+\.\d+(?:-(?:alpha|beta)\.\d+)?", current):
        raise ValueError("安装记录中的版本号无效")
    plan = {}
    with tempfile.TemporaryDirectory(dir=root.parent) as tmp:
        stage = Path(tmp).resolve()
        materialize(stage, RECIPE)
        save_installation(stage, RECIPE)
        for name, entry in RECIPE["files"].items():
            if not studio_update.PROGRAM.fullmatch(name):
                continue
            prior = old["files"].get(name, {}).get("sha256")
            path = studio_update.target(root, name)
            if prior == entry["sha256"] and path.is_file():
                continue
            saved = path.read_bytes() if path.is_file() else None
            actual = digest(studio_update.normalized(saved)) if saved is not None else None
            if actual == entry["sha256"]:
                continue
            if actual is not None and actual != prior:
                raise ValueError("文件有本地改动，已保留原文件 " + name)
            new = (stage/name).read_bytes()
            if name.endswith(".py"):
                compile(new, name, "exec")
            plan[name] = (saved, new)
        created = not (root/".venv").exists()
        env_path=dependencies(root, wheels, upgrading=True)
        marker = root/studio_update.META
        manifest = (stage/studio_update.META).read_bytes()
        if not plan and before == manifest:
            install_tools(root,env_path,created)
            print("Studio 已是当前安装包版本。")
            return
        if listening(int(json.loads((root/"PromptStudio/config.json").read_bytes())["server"]["port"])):
            raise ValueError("Studio 已启动，未替换程序")
        job = studio_update.stage(root, current, RECIPE["version"], plan, before, manifest)
        record = json.loads((job/"plan.json").read_bytes())
        legacy = before is None
        if legacy:
            marker.parent.mkdir()
        try:
            studio_update.apply(root, job, record)
        except BaseException:
            studio_update.apply(root, job, record, undo=True)
            if legacy and not marker.exists():
                marker.parent.rename(job/"unused-installation")
            raise
        # Restore missing CLI tools on reinstall without replacing user scripts.
        for source in (stage/"Scripts").glob("*.py"):
            name = "Scripts/" + source.name
            if uninstall.SCRIPT.fullmatch(name):
                dest = uninstall.checked(root, name)
                if not dest.exists():
                    dest.parent.mkdir(exist_ok=True)
                    with dest.open("xb") as out:
                        out.write(source.read_bytes())
    install_tools(root,env_path,created)
    print("Studio 已更新，原程序备份",job)


def main():
    parser=argparse.ArgumentParser(description="安装或更新 AnimaStudio，保留已有工作区。不会更改 ComfyUI。")
    modes=parser.add_mutually_exclusive_group()
    modes.add_argument("--check",action="store_true",help="只检测，不安装")
    modes.add_argument("--upgrade",type=Path,help="更新已有 Studio 工作区并保留数据")
    modes.add_argument("--dependencies",type=Path,help="为已组装的新版工作区安装独立的离线依赖")
    parser.add_argument("--out",type=Path,default=HERE.parent/"MyStudio")
    parser.add_argument("--libraries","--tools",dest="tools",type=Path,help="可选扩展词库数据目录")
    parser.add_argument("--offline",action="store_true",help="只用内置数据和本机缓存，不下载依赖或扩展词库")
    for key in ["tags","comfy","models","wheels"]:
        parser.add_argument("--"+key,type=Path)
    for key in ["comfy-port","studio-port"]:
        parser.add_argument("--"+key,type=int)
    a=parser.parse_args()
    for name, path in vars(a).items():
        if isinstance(path, Path):
            setattr(a, name, Path(os.path.abspath(path)))
    if sys.version_info < (3,12):
        parser.error("请使用 Python 3.12 或更新版本")
    if any(n is not None and not 0<n<65536 for n in [a.comfy_port,a.studio_port]):
        parser.error("端口号应在 1 到 65535 之间")
    if a.offline:
        os.environ["ANIMA_SETUP_OFFLINE"]="1"
    if a.dependencies:
        if not (a.dependencies/studio_update.META).is_file():
            parser.error("请指定已组装的工作区")
        root = a.dependencies.resolve()
        created = not (root/".venv").exists()
        environment = dependencies(root, a.wheels.resolve() if a.wheels else HERE/"wheels")
        install_tools(root, environment, created)
        return
    existing=(a.upgrade or a.out).resolve()
    if (a.upgrade or a.out).is_symlink() or (a.upgrade or a.out).is_junction():
        parser.error("请直接指定工作区的实际目录")
    if a.wheels and not a.wheels.is_dir():
        parser.error("未找到指定的 wheels 目录")
    if not a.check and (a.upgrade or existing.exists()):
        wheels=pick([a.wheels.resolve()] if a.wheels else [
            HERE/"wheels",HERE.parent/"wheels",existing.parent/"wheels",existing/"Setup/wheels"],Path.is_dir)
        migrate(existing,wheels)
        # Missing data files can be restored on a reinstall, never overwrite edits.
        if (existing/"Datasets/tags").resolve() == existing/"Datasets/tags":
            install_tags(existing, a.tags)
        if not a.tools:
            extras(existing,a.offline)
        return
    dest,comfy,tags,port,paths,models,wheels = discover(a)
    if a.check:
        return
    if dest.exists() or dest.is_relative_to(HERE):
        parser.error("请用 --out 指定独立的新目录，不覆盖已有安装")
    ui = a.studio_port or next((p for p in range(7862,7893) if p!=port and not listening(p)),None)
    if not ui or ui==port or listening(ui):
        parser.error("Studio 端口已占用，请用 --studio-port 指定空闲端口")
    dest.parent.mkdir(exist_ok=True,parents=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        stage = Path(tmp).resolve()/"Studio"
        stage.mkdir()
        materialize(stage, RECIPE)
        prepare(stage,tags)
        save_installation(stage, RECIPE)
        for key in ("ANIMA_DIRECT_FETCH", "ANIMA_FLOWWATCH"):
            if key in paths:
                os.environ.setdefault(key, paths[key])
        if "ANIMA_TOOLS_DIR" not in paths:
            extras(stage,a.offline)
        configure(stage,port,ui,paths,models)
        if dest.exists():
            raise FileExistsError(dest)
        stage.rename(dest)
    environment = dependencies(dest,wheels)
    install_tools(dest,environment,created=True)
    print("Studio 地址",f"http://127.0.0.1:{ui}")
    if "ANIMA_LORA_DIR" not in paths:
        print("如需映射工作区 LoRA 目录，启动 ComfyUI 时加 --extra-model-paths-config",dest/"extra_model_paths.yaml")
    print("启动 Studio",dest/"Start_Studio.cmd")


if __name__=="__main__":
    try:
        main()
    except (OSError,ValueError,KeyError,subprocess.SubprocessError) as e:
        raise SystemExit(f"部署未完成，{e}") from None
