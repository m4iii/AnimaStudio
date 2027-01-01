"""Windows first-run discovery. Reads only explicit paths and bounded local locations."""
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

from assemble import HERE, digest, inside, materialize, prepare, read, save_installation

RECIPE = json.loads((HERE / "assembly.json").read_bytes())
BASE = "anima-base-v1.0.safetensors"
MODELS = {"diffusion_models": ("unet_name", BASE, "unet"),
          "text_encoders": ("clip_name", "qwen_3_06b_base.safetensors", "clip"),
          "vae": ("vae_name", "qwen_image_vae.safetensors", "vae")}
TOOLS = "Comfyui-Anima-Tools"
NODE_HASHES = {
    "library.py": "299a47135cea914ad431082ebd3de8fe5b5a2b10434ceb49191fa3a9f6ccad8c",
    "downloads.py": "08bc220154638423535e60e856ad303ba1ef72639dd6964338b76d52547baaad",
}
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
    for n in ([port] if port else dict.fromkeys([PORT, *running_ports()])):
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


def base_ok(folder):
    return all(digest(read(inside(folder, f))) == h for f, h in RECIPE["base"].items())


def trusted_node(path):
    return all(digest(read(path/"lora_manager/backend"/f)) == h for f,h in NODE_HASHES.items())


def model_info(dirs, port, online):
    output = {}
    for key, (field, filename, alias) in MODELS.items():
        # Use the spelling returned by ComfyUI, including Windows subfolders.
        names = probe(port, "/models/"+key) if online else None
        matching = [s for s in names if isinstance(s, str) and s.replace("\\","/").split("/")[-1]==filename
                    and not Path(s).is_absolute() and not Path(s).drive and ".." not in s.replace("\\","/").split("/")] if isinstance(names,list) else []
        matching = list(dict.fromkeys(matching))
        if len(matching)>1 and filename not in matching:
            raise ValueError("多个同名模型，请在 ComfyUI 中消除歧义 " + filename)
        relative = filename if filename in matching or not matching else matching[0]
        file = pick((d/sub/name for d in dirs for sub in (key,alias,"") for name in (relative,filename)),
                    lambda p:p.is_file() and p.stat().st_size>0)
        output[field] = (relative,file,bool(matching))
    return output


def discover(a):
    dest = (a.upgrade or a.out).resolve()
    explicit = a.comfy.resolve() if a.comfy else env_path("ANIMA_COMFYUI")
    if explicit and not is_comfy(explicit):
        raise ValueError("指定的 ComfyUI 目录缺少 main.py、folder_paths.py 或 comfy")
    port, active, args = find_service(a.comfy_port, explicit)
    online = args is not None
    roots = list(dict.fromkeys([dest.parent,HERE.parent,HERE,Path.cwd().resolve(),Path.home()/"Documents/comfy",
                                Path.home()/"Documents",Path.home()/"Desktop",Path.home()]))
    targets = [d/child for d in roots for child in ["ComfyUI","ComfyUI_windows_portable/ComfyUI",""]]
    comfy = explicit or active or pick(targets,is_comfy)
    data = [p for p in (local(p) for p in arguments(args or [],"--base-directory")) if p and p.is_dir()]
    # Use only the location of extra_model_paths.yaml, never execute commands from it.
    profiles = [p.parent for p in (local(x) for x in arguments(args or [],"--extra-model-paths-config")) if p and p.is_file()]
    if comfy:
        data.append(comfy)
    near = list(dict.fromkeys([dest,*data,*profiles,*roots]))
    choices = []
    for parent in near:
        choices.extend([parent/"Upstream",parent/"AnimaPromptStudio",parent/("AnimaPromptStudio-"+RECIPE["commit"]),
                        parent/"Runtime/studio-update/base",parent/"Runtime/open-release/base",parent])
    requested = a.base.resolve() if a.base else env_path("ANIMA_UPSTREAM")
    base = pick([requested] if requested else choices,base_ok)
    tags = a.tags.resolve() if a.tags else (base/"data/anima_tools" if base else None)
    if not a.upgrade and not a.tags and (not tags or not (tags/"artist.json").is_file()):
        tags = pick([d/"Datasets/tags" for d in near],lambda p: (p/"artist.json").is_file())
    node = a.tools.resolve() if a.tools else env_path("ANIMA_TOOLS_DIR")
    if node and not all((node/"lora_manager/backend"/f).is_file() for f in NODE_HASHES):
        raise ValueError("指定的节点缺少 LoRA 管理器模块")
    if not node:
        node = pick([d/sub/TOOLS for d in near for sub in ("custom_nodes","CustomNodes")], trusted_node)
    models = model_info(([a.models.resolve()] if a.models else []) + [d/"models" for d in near] +
                        [d/"Models" for d in near],port,online)
    multi = probe(port,"/object_info/AnimaMultiLoraLoader") if online else None
    multi = isinstance(multi,dict) and "AnimaMultiLoraLoader" in multi
    paths = {}
    for key, value in (("ANIMA_COMFYUI",comfy), ("ANIMA_TOOLS_DIR",node), ("ANIMA_BASE_MODEL",models["unet_name"][1])):
        if value:
            paths[key]=str(value)
    # A loopback server may suggest a model folder, never an executable or a wheel source.
    trusted = [HERE,HERE.parent,dest.parent,HERE.parent/"Anima",dest.parent/"Anima"]
    if not node:
        paths["ANIMA_TOOLS_DIR"]=str(dest/"Runtime/disabled-node")
    for key,tool,rel in (("ANIMA_DIRECT_FETCH","DirectFetch.exe","Tools/DirectDownloader/app"),
                         ("ANIMA_FLOWWATCH","FlowWatch.exe","Tools/FlowWatch/dist")):
        exe = env_path(key) or local(shutil.which(tool))
        if not exe:
            exe = pick((p/rel/tool for d in [dest,HERE] for p in list(d.parents)[:3]), Path.is_file)
        if exe and exe.is_file():
            paths[key]=str(exe)
    wheel_dirs = [d/sub for d in trusted for sub in ("wheels","Setup/wheels")]
    wheels = pick([a.wheels.resolve()] if a.wheels else wheel_dirs,
                  lambda p: p.is_dir() and any(p.glob("*.whl")))
    if a.wheels and not wheels:
        raise ValueError("--wheels 目录下未找到 .whl 文件")
    print("Python",sys.version.split()[0],sys.executable)
    print("Studio",RECIPE["version"],"→",dest)
    print("上游校验",base or "未找到指定版本，请设置 --base")
    print("ComfyUI",comfy or "未定位源码",f"http://127.0.0.1:{port}","在线" if online else "未连接")
    print("Anima Tools",node or "未识别受信任版本，可用 --tools 明确指定")
    print("多 LoRA 节点","已注册" if multi else "未确认")
    for name,path,ok in models.values():
        print("模型",name,"API 已列出" if ok else "API 未确认",path or "未定位本地文件")
    for k in ("ANIMA_DIRECT_FETCH","ANIMA_FLOWWATCH"):
        print(k,paths.get(k,"未检测到，在线更新需要此工具"))
    if not a.upgrade:
        print("基础词表",tags or "未找到")
        print("离线依赖",wheels or "未发现 wheels，可用 --wheels 指定")
    return dest,base,tags,port,paths,models,wheels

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
    (root/"Runtime/start_studio.py").write_text(RUNNER,encoding="utf8")
    (root/"Start_Studio.cmd").write_text(START,encoding="ascii",newline="\r\n")


def dependencies(root,wheels):
    if not wheels:
        print("程序已组装。请准备依赖后运行 deploy.py --dependencies",root,"--wheels <目录>")
        return
    env_path = root/".venv"
    exe = env_path/("Scripts/python.exe" if os.name=="nt" else "bin/python")
    if env_path.resolve()!=env_path:
        raise ValueError("请使用工作区独立的 .venv 目录")
    if not env_path.exists():
        venv.create(env_path,with_pip=True)
    if not (env_path/"pyvenv.cfg").is_file() or not exe.is_file():
        raise ValueError("独立虚拟环境不完整，已停止")
    env = {k:v for k,v in os.environ.items() if not k.upper().startswith(("PIP_","PYTHON")) and not k.lower().endswith("_proxy")}
    env.update(PIP_CONFIG_FILE=os.devnull,NO_PROXY="*",PIP_DISABLE_PIP_VERSION_CHECK="1",PIP_NO_INDEX="1")
    pip = [exe,"-I","-m","pip","--disable-pip-version-check","--no-input"]
    req = root/"PromptStudio/requirements.txt"
    if digest(read(req))!=RECIPE["files"]["PromptStudio/requirements.txt"]["sha256"]:
        raise ValueError("依赖清单与发行版不符")
    subprocess.run([*pip,"install","--no-index","--only-binary=:all:","--no-cache-dir","--find-links",wheels,
                    "-r",req],env=env,check=True)
    subprocess.run([*pip,"check"],env=env,check=True)
    subprocess.run([exe,"-I","-c","import flask, requests, websocket, PIL.Image"],env=env,check=True)
    print("启动 Studio",root/"Start_Studio.cmd")


def migrate(root,base):
    """One-time, explicit bootstrap for the published 0.1.0 assembly only."""
    src = root/"PromptStudio"
    runtime = root/"Runtime"
    if not root.is_dir() or not src.is_dir() or not runtime.is_dir() or (runtime/"studio-update").exists():
        raise ValueError("要求使用尚未迁移的 v0.1.0 组装目录")
    cfg = json.loads((src/"config.json").read_bytes())
    if listening(int(cfg["server"]["port"])):
        raise ValueError("请先关闭要迁移的 v0.1.0 Studio，ComfyUI 可保持运行")
    old = json.loads((HERE/"migration-0.1.0.json").read_bytes())
    if RECIPE["version"]!="v0.1.1":
        raise ValueError("首次迁移请使用 v0.1.1 正式安装包")
    def verify(name):
        p = root/name
        if p.resolve()!=p or p.is_symlink() or not p.parent.is_dir():
            raise ValueError("旧目录路径不安全 "+name)
        actual = digest(read(p)) if p.is_file() else None
        if p.exists() and not p.is_file() or actual != old[name]:
            raise ValueError("不是原版文件或已有本地修改，未覆盖 "+name)
        return p
    for name in old:
        if name not in RECIPE["files"] or not re.fullmatch(
                r"PromptStudio/(app\.py|static/[\w.-]+\.(js|html|css)|anima_studio/\w+\.py)|Scripts/test_studio_release\.py",name):
            raise ValueError("迁移清单含未知文件")
        verify(name)
    if (root/"Backups").resolve()!=root/"Backups" or runtime.resolve()!=runtime:
        raise ValueError("请使用独立的备份和运行目录")
    import datetime
    backup = root/"Backups"/("Studio-v0.1.0-"+datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f"))
    with tempfile.TemporaryDirectory(dir=root) as tmp:
        stage = Path(tmp).resolve()
        materialize(base,stage,RECIPE)
        save_installation(base,stage,RECIPE)
        backup.mkdir(parents=True)
        for name in old:
            if old[name]:
                (backup/name).parent.mkdir(exist_ok=True,parents=True)
                shutil.copy2(verify(name),backup/name)
        changed = []
        try:
            for name in old:
                dest = verify(name)
                (stage/name).replace(dest)
                changed.append(name)
            (stage/"Runtime/studio-update").rename(runtime/"studio-update")
        except BaseException:
            for name in reversed(changed):
                p = root/name
                if digest(read(p)) != RECIPE["files"][name]["sha256"]:
                    continue
                if old[name]:
                    shutil.copy2(backup/name,p)
                else:
                    p.unlink()
            raise
    print("已迁移至 v0.1.1，请按原方式启动。原程序备份",backup)


def main():
    parser=argparse.ArgumentParser(description="定位本机 ComfyUI，离线安装 AnimaStudio。不会更改 ComfyUI。")
    modes=parser.add_mutually_exclusive_group()
    modes.add_argument("--check",action="store_true",help="只检测，不安装")
    modes.add_argument("--upgrade",type=Path,help="明确指定已停止的 v0.1.0 工作区，迁移程序文件")
    modes.add_argument("--dependencies",type=Path,help="为已组装的新版工作区安装独立的离线依赖")
    parser.add_argument("--out",type=Path,default=HERE.parent/"MyStudio")
    for key in ["base","tags","comfy","models","tools","wheels"]:
        parser.add_argument("--"+key,type=Path)
    for key in ["comfy-port","studio-port"]:
        parser.add_argument("--"+key,type=int)
    a=parser.parse_args()
    if sys.version_info < (3,12):
        parser.error("请使用 Python 3.12 或更新版本")
    if any(n is not None and not 0<n<65536 for n in [a.comfy_port,a.studio_port]):
        parser.error("端口号应在 1 到 65535 之间")
    if a.dependencies:
        if not a.wheels or not a.wheels.is_dir() or not (a.dependencies/"Runtime/studio-update/assembly.json").is_file():
            parser.error("请同时指定新版工作区和 --wheels 目录")
        dependencies(a.dependencies.resolve(),a.wheels.resolve())
        return
    if a.upgrade and a.base:
        migrate(a.upgrade.resolve(),a.base.resolve())
        return
    dest,base,tags,port,paths,models,wheels = discover(a)
    if a.check:
        return
    if not base:
        parser.error("找不到对应版本的上游源码，请用 --base 指定解压后的源码目录")
    if a.upgrade:
        migrate(dest,base)
        return
    if not tags:
        parser.error("需要六个基础词表，请设置 --tags 或使用完整上游目录")
    if dest.exists() or dest.is_relative_to(base) or dest.is_relative_to(HERE):
        parser.error("请用 --out 指定独立的新目录，不覆盖已有安装")
    ui = a.studio_port or next((p for p in range(7862,7893) if p!=port and not listening(p)),None)
    if not ui or ui==port or listening(ui):
        parser.error("Studio 端口已占用，请用 --studio-port 指定空闲端口")
    dest.parent.mkdir(exist_ok=True,parents=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        stage = Path(tmp).resolve()/"Studio"
        stage.mkdir()
        materialize(base,stage,RECIPE)
        prepare(stage,tags)
        save_installation(base,stage,RECIPE)
        configure(stage,port,ui,paths,models)
        if dest.exists():
            raise FileExistsError(dest)
        stage.rename(dest)
    print("Studio 地址",f"http://127.0.0.1:{ui}")
    print("如需映射工作区 LoRA 目录，启动 ComfyUI 时加 --extra-model-paths-config",dest/"extra_model_paths.yaml")
    dependencies(dest,wheels)


if __name__=="__main__":
    try:
        main()
    except (OSError,ValueError,subprocess.CalledProcessError) as e:
        raise SystemExit(f"部署未完成，{e}") from None
