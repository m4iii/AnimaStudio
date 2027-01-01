"""Offline install of a checked GitHub release. The running version owns the installer."""
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
import zipfile

PROGRAM = re.compile(r"PromptStudio/(?:app\.py|requirements\.txt|anima_studio/[a-z_][a-z0-9_]*\.py|static/(?:[a-z][a-z0-9_-]*\.(?:js|css|html)|anima\.svg))")
VERSION_FILE = "PromptStudio/anima_studio/studio_release.py"
INDEX = "PromptStudio/static/index.html"
META = "Runtime/studio-update/assembly.json"
CREATE_HIDDEN = getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def normalized(data):
    return data.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")


def atomic(path, data):
    # Keep the old file intact until the complete replacement is on the same volume.
    tmp = path.with_name("." + path.name + "." + secrets.token_hex(6) + ".tmp")
    try:
        with tmp.open("xb") as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def write_json(path, data):
    atomic(path, json.dumps(data, ensure_ascii=False, indent=2).encode())


def target(root, name):
    if name != META and not PROGRAM.fullmatch(name):
        raise ValueError("升级包包含不允许替换的文件。")
    path = root / name
    if path.resolve() != path or not path.parent.is_dir() or path.is_symlink():
        raise ValueError("程序目录含重定向或路径异常，已停止更新。")
    return path


def render(archive, prefix, path, entry):
    if set(entry) != {"file", "sha256"} or entry["file"] != "src/" + path:
        raise ValueError("更新包中的程序路径不匹配。")
    return normalized(archive.read(prefix + entry["file"]))


def prepare(root, current, info, stream):
    """Read only manifest-listed text. No archive extraction or package-provided installer."""
    root = root.resolve()
    installed = target(root, META)
    if not installed.is_file():
        raise ValueError("本机缺少安装记录，请先使用支持自动更新的安装包。")
    before = installed.read_bytes()
    old = json.loads(before)
    if old["version"] != current:
        raise ValueError("运行版本和安装记录不一致，请先重启 Studio。")
    tag = info["latest"]
    if not re.fullmatch(r"v\d{1,5}\.\d{1,5}\.\d{1,5}(?:-(?:alpha|beta)\.\d{1,5})?", tag, re.ASCII):
        raise ValueError("发布版本号格式无效。")
    stream.seek(0)
    body = stream.read()
    if len(body) != info["size"] or digest(body) != info["sha"]:
        raise ValueError("升级包校验失败。")
    stream.seek(0)
    prefix = f"AnimaStudio-{tag}/"
    plan = {}
    with zipfile.ZipFile(stream) as archive:
        members = archive.infolist()
        if (len(members) > 1024 or len({e.filename.casefold() for e in members}) != len(members)
                or sum(e.file_size for e in members) > 64*1024**2
                or any(not e.filename.startswith(prefix) or "\\" in e.filename or ":" in e.filename
                       or ".." in e.filename.split("/") or "//" in e.filename or e.file_size > 4*1024**2
                       or (e.external_attr >> 16) & 0o170000 == 0o120000 or e.flag_bits & 1 for e in members)):
            raise ValueError("升级包的目录或大小异常。")
        manifest = archive.read(prefix + "assembly.json")
        new = json.loads(manifest)
        if new.get("version") != tag or new.get("format") != 2:
            raise ValueError("请使用与发布版本一致的独立安装包。")
        oldfiles, newfiles = old["files"], new["files"]
        if (not isinstance(newfiles,dict) or len(newfiles)>512 or
                any(not name.startswith("Scripts/test_") for name in oldfiles.keys()-newfiles.keys())):
            raise ValueError("此版本需要迁移文件，请查看发布说明。")
        for name, entry in newfiles.items():
            prev = oldfiles.get(name, {})
            if not PROGRAM.fullmatch(name):
                # New installations use native templates. Existing user workflows
                # are read in either format and never overwritten by an update.
                if name in {"Workflows/custom.json", "Workflows/turbo.json", "extra_model_paths.yaml",
                            "PromptStudio/prompt.txt"}:
                    continue
                if not name.startswith("Scripts/") and entry != prev:
                    raise ValueError("此版本需要更新程序目录以外的文件，请查看发布说明。")
                continue
            if prev.get("sha256") == entry["sha256"]:
                continue  # Preserve local variants of unchanged files.
            dest = target(root, name)
            body = render(archive, prefix, name, entry)
            content = body.encode()
            if digest(content) != entry["sha256"]:
                raise ValueError("更新内容校验失败。")
            if name.endswith(".py"):
                compile(body, name, "exec")
            if name == VERSION_FILE and f'VERSION = "{tag}"' not in body:
                raise ValueError("后端版本号不匹配。")
            if name == INDEX and not re.search(r'id="studioVersion"[^>]*>'+re.escape(tag)+r'</button>',body):
                raise ValueError("页面版本号不匹配。")
            saved = dest.read_bytes() if dest.is_file() else None
            local_hash = digest(normalized(saved).encode()) if saved is not None else None
            if local_hash != prev.get("sha256"):
                raise ValueError("将要更新的文件有本地改动，已停止安装：" + name)
            plan[name] = (saved, content)
        if INDEX not in plan or VERSION_FILE not in plan:
            raise ValueError("升级包缺少前端或后端版本标记。")
    return stage(root, current, tag, plan, before, manifest)


def stage(root, current, tag, plan, before, manifest):
    """The installer and the page updater share backups and rollback."""
    plan[META] = (before, manifest)
    run = secrets.token_hex(12)
    job = root / "Backups" / ("Studio-" + current + "-" + run)
    if job.resolve() != job:
        raise ValueError("备份目录不能是链接。")
    job.mkdir(parents=True)
    files = {}
    for name, (oldbytes, newbytes) in plan.items():
        for folder, data in [("before", oldbytes), ("after", newbytes)]:
            if data is not None:
                file = job / folder / name
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_bytes(data)
        files[name] = [digest(oldbytes) if oldbytes is not None else None, digest(newbytes)]
    write_json(job/"plan.json", dict(run=run, current=current, latest=tag, files=files))
    return job


def apply(root, job, plan, undo=False):
    changes = []
    for name, pair in plan["files"].items():
        file = target(root, name)
        source, desired = reversed(pair) if undo else pair
        actual = digest(file.read_bytes()) if file.is_file() else None
        if actual == desired:
            continue
        if actual != source:
            if undo:
                # A new local change is neither our staged file nor its backup.
                print("skipped an independently modified file", flush=True)
                continue
            raise ValueError("升级期间文件已变化 " + name)
        if desired is None:
            if not undo:
                raise ValueError("禁止自动删除现有文件")
            changes.append((file, None))
        else:
            data = (job / ("before" if undo else "after") / name).read_bytes()
            if digest(data) != desired:
                raise ValueError("暂存文件校验失败 " + name)
            changes.append((file, data))
    for file,data in changes:
        if data is None:
            file.unlink()
        else:
            atomic(file, data)


def status(root):
    try:
        report = json.loads((root/"Runtime/studio-update/result.json").read_bytes())
        return {k: report[k] for k in ("run","state","latest")}
    except (OSError, ValueError, KeyError, TypeError):
        return {}


def start_worker(root, job, port):
    runner = job / "installer.py"
    shutil.copyfile(__file__, runner)
    with (job/"install.log").open("ab") as log:
        proc = subprocess.Popen([sys.executable, "-I", "-B", "-u", str(runner), str(port)],
            stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
            cwd=job, creationflags=CREATE_HIDDEN)
    for _ in range(100):
        if (job/"ready").is_file():
            return
        if proc.poll() is not None:
            break
        time.sleep(.05)
    raise OSError("独立更新程序未启动")


def launch(root, port, job, version):
    instance = secrets.token_hex(12)
    studio = root / "PromptStudio"
    env = dict(os.environ, ANIMA_HOST="127.0.0.1", ANIMA_PORT=str(port),
               ANIMA_UPDATE_INSTANCE=instance, PYTHONDONTWRITEBYTECODE="1")
    with (root/"Logs/studio.log").open("ab") as log:
        proc = subprocess.Popen([sys.executable, "-B", "-u", str(studio/"app.py")],
            cwd=studio, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
            creationflags=CREATE_HIDDEN)
    try:
        atomic(root/"Runtime/studio.pid",str(proc.pid).encode("ascii"))
        deadline=time.monotonic()+100
        while time.monotonic()<deadline and proc.poll() is None:
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
            try:
                origin=f"http://127.0.0.1:{port}"
                conn.request("POST","/api/studio/release/status",b"{}",{
                    "Origin":origin,"X-Anima-Studio":"updates","Content-Type":"application/json"})
                response=conn.getresponse()
                data=json.loads(response.read())
                if (response.status==200 and data.get("instance")==instance and
                        data.get("current")==version):
                    atomic(job/("accepted-"+instance), b"ok")
                    return
            except (OSError, http.client.HTTPException, ValueError):
                pass
            finally:
                conn.close()
            time.sleep(.35)
        raise RuntimeError("新版启动检查未通过")
    except Exception:
        if proc.poll() is None:
            atomic(job/("abort-"+instance), b"stop")
            try:
                proc.wait(5)
            except subprocess.TimeoutExpired:
                proc.terminate()
                proc.wait(10)
        raise


def install(job, port):
    job = job.resolve()
    root = job.parents[1]
    plan = json.loads((job/"plan.json").read_bytes())
    if job.parent != root/"Backups" or job.name != "Studio-"+plan["current"]+"-"+plan["run"]:
        raise ValueError("安装目录无效")
    result = root/"Runtime/studio-update/result.json"
    def report(flag):
        write_json(result,dict(run=plan["run"],latest=plan["latest"],state=flag))
        print(flag,flush=True)
    (job/"ready").touch()
    end=time.monotonic()+25
    while not (job/"continue").is_file():
        if time.monotonic()>end:
            return
        time.sleep(.1)
    report("installing")
    while True:
        with socket.socket() as sock:
            sock.settimeout(.5)
            if sock.connect_ex(("127.0.0.1",port))!=0:
                break
        if time.monotonic()>end:
            report("cancelled")
            return
        time.sleep(.2)
    time.sleep(.25)
    os.environ["ANIMA_UPDATE_JOB"]=str(job)
    try:
        apply(root,job,plan)
        launch(root,port,job,plan["latest"])
    except Exception as exc:
        print(type(exc).__name__, "restoring previous version",flush=True)
        report("restoring")
        apply(root,job,plan,undo=True)
        launch(root,port,job,plan["current"])
        report("restored")
    else:
        report("done")


def serve(app, host, port, root):
    from werkzeug.serving import make_server
    instance=os.environ.pop("ANIMA_UPDATE_INSTANCE","")
    job_path=os.environ.pop("ANIMA_UPDATE_JOB","")
    app.extensions["studio_instance"]=instance
    if instance:
        with app.test_client() as client:
            health=client.get("/api/health")
            page=client.get("/")
            comparison=client.get("/compare")
            if (comparison.status_code!=200 or b"compare.js" not in comparison.data or
                    health.status_code!=200 or health.json.get("root")!=str(root)
                    or page.status_code!=200 or b'id="studioVersion"' not in page.data):
                raise RuntimeError("升级后自检失败")
            page.close()
    with make_server(host,port,app,threaded=True) as server:
        # Only the process that owns the listener may restore and dispatch work.
        # Building a Flask app for a preview or a test must never open a live queue.
        queue = app.extensions.get("studio_queue")
        if queue is not None:
            queue.open_store(root / "Runtime" / "studio-queue")
        if host=="127.0.0.1":
            app.extensions["studio_restart"]=(server.server_port,server.shutdown)
        if instance and job_path:
            job=Path(job_path)
            def watchdog():
                limit=time.monotonic()+115
                while time.monotonic()<limit:
                    if (job/("accepted-"+instance)).exists():
                        return
                    if (job/("abort-"+instance)).exists():
                        break
                    time.sleep(.25)
                server.shutdown()
            threading.Thread(target=watchdog,daemon=True).start()
        try:
            server.serve_forever(poll_interval=.1)
        finally:
            if queue is not None:
                queue.close_store()


if __name__ == "__main__":
    install(Path(__file__).parent,int(sys.argv[1]))
