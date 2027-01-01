"""Data-preserving Studio removal. This file also runs standalone from Runtime."""
import argparse
from contextlib import ExitStack, contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import socket
import stat
import sys
import tempfile


META = "Runtime/studio-update/assembly.json"
OWNED = "Runtime/studio-update/managed.json"
COMMANDS = ("Start_Studio.cmd", "Runtime/start_studio.py", "Uninstall.cmd", "Runtime/uninstall.py")
# Only these shipped launchers can be recognised on installs that predate managed.json.
LEGACY = {
    "Start_Studio.cmd": "a4798028fe7dbff72d5a9026d5a24287439e176eee5f14c5bd7f90ee1b98407b",
    "Runtime/start_studio.py": "9184b3d18f6544c8655bd84cf086fb91acfdba59072f90cc676c5555a9c79c34",
}
PROGRAM = re.compile(
    r"PromptStudio/(?:app\.py|requirements\.txt|anima_studio/[a-z_][a-z0-9_]*\.py"
    r"|static/(?:[a-z][a-z0-9_-]*\.(?:js|css|html)|anima\.svg))"
)
SCRIPT = re.compile(r"Scripts/(?:studio_agent|test_[a-z0-9_]+)\.py")


def checked(root, name):
    """Check every component, including junctions and dangling links, without following it."""
    path = root
    for part in name.split("/"):
        if part in ("", ".", "..") or "\\" in part or ":" in part:
            raise ValueError("无效的安装路径")
        path = path / part
        try:
            info = path.lstat()
        except FileNotFoundError:
            continue
        if (stat.S_ISLNK(info.st_mode) or
                getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
            raise ValueError("程序路径含链接，已停止卸载 " + name)
    return path


def checksum(path):
    return hashlib.sha256(path.read_text(encoding="utf-8-sig").encode()).hexdigest()


def environment_digest(folder):
    """A user-added file, modified package or link disqualifies the entire environment."""
    digest = hashlib.sha256()
    def walk(directory):
        for path in sorted(directory.iterdir(), key=lambda p: p.name):
            checked(directory, path.name)
            digest.update(path.relative_to(folder).as_posix().encode() + b"\0")
            if path.is_dir():
                digest.update(b"D")
                walk(path)
            elif path.is_file():
                with path.open("rb") as f:
                    digest.update(b"F" + hashlib.file_digest(f, "sha256").digest())
            else:
                raise ValueError("独立环境中存在特殊文件")
    walk(folder)
    return digest.hexdigest()


@contextmanager
def idle(root):
    """Hold the local port during removal. A denied connection does not prove Studio is idle."""
    config = json.loads(checked(root, "PromptStudio/config.json").read_bytes())
    ports = {int(config["server"]["port"])}
    if os.environ.get("ANIMA_PORT"):
        ports.add(int(os.environ["ANIMA_PORT"]))
    with ExitStack() as sockets:
        for port in ports:
            if not 0 < port < 65536:
                raise ValueError("Studio 端口无效")
            probe = sockets.enter_context(socket.socket())
            if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            try:
                probe.bind(("127.0.0.1", port))
            except OSError as exc:
                raise ValueError(f"本机端口 {port} 不可用。请先关闭 Studio 后再卸载，ComfyUI 可以继续运行。") from exc
        yield


def inspect(root):
    if (not root.is_absolute() or root == Path(root.anchor) or not root.is_dir() or root.resolve() != root
            or str(root).startswith(("\\\\", "//"))):
        raise ValueError("请直接选择本机 Studio 工作区")
    checked(Path(root.anchor), root.relative_to(root.anchor).as_posix())
    marker = checked(root, META)
    if not marker.is_file():
        raise ValueError("所选目录没有 Studio 安装记录，未删除任何文件。")
    record = json.loads(marker.read_bytes())
    files = record["files"]
    if not all(key in files for key in ("PromptStudio/app.py", "PromptStudio/static/index.html",
                                        "PromptStudio/anima_studio/studio_release.py")):
        raise ValueError("Studio 安装记录不完整。")
    with idle(root):
        return _plan(root, record)


def _plan(root, record):
    owned_path = checked(root, OWNED)
    owned = json.loads(owned_path.read_bytes()) if owned_path.is_file() else {}
    expected = {name: entry["sha256"] for name, entry in record["files"].items()
                if PROGRAM.fullmatch(name) or SCRIPT.fullmatch(name)}
    expected.update({name: entry["sha256"] for name, entry in record.get("tests", {}).items()
                     if SCRIPT.fullmatch(name)})
    for name in COMMANDS:
        expected[name] = owned.get("launchers", {}).get(name, LEGACY.get(name))
    plan, kept = {}, []
    for name, value in expected.items():
        path = checked(root, name)
        if not path.exists():
            continue
        try:
            if path.is_file() and value and checksum(path) == value:
                plan[name] = value
                continue
        except UnicodeError:
            pass
        kept.append(name)
    folder = checked(root, ".venv")
    if folder.exists():
        version = owned.get("environment")
        if (version and folder.is_dir() and checked(folder, "pyvenv.cfg").is_file()
                and environment_digest(folder) == version):
            plan[".venv"] = version
        else:
            kept.append(".venv")
    return plan, kept


def remove(root, plan):
    if plan:
        with idle(root):
            _remove_files(root, plan)


def _remove_files(root, plan):
    """Stage on the same volume. Restore moved files if a later rename fails."""
    stage = Path(tempfile.mkdtemp(prefix="uninstall-", dir=checked(root, "Runtime")))
    moved = []
    try:
        for name, expected in plan.items():
            path = checked(root, name)
            dest = stage / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            path.rename(dest)
            moved.append((path, dest))
            checked(stage, name)
            actual = environment_digest(dest) if name == ".venv" else checksum(dest)
            if actual != expected:
                raise ValueError("卸载期间文件发生变化 " + name)
    except BaseException:
        try:
            for path, dest in reversed(moved):
                if path.exists() or path.is_symlink():
                    raise FileExistsError(path)
                dest.rename(path)
        except OSError as exc:
            raise ValueError("还原时遇到冲突，已保留临时目录 " + str(stage)) from exc
        shutil.rmtree(stage)
        raise
    # Only our private staging directory is removed, never the workspace.
    shutil.rmtree(stage)


def main():
    here = Path(__file__).absolute().parent
    default = here.parent if here.name == "Runtime" else here.parent/"MyStudio"
    parser = argparse.ArgumentParser(description="仅卸载 Studio 程序，保留作品、模型和个人设置。")
    parser.add_argument("workspace", type=Path, nargs="?", default=default)
    parser.add_argument("--dry-run", action="store_true", help="仅预览，不移动或删除文件")
    args = parser.parse_args()
    root = Path(os.path.abspath(args.workspace))
    print("工作区", root)
    plan, kept = inspect(root)
    print("保留模型、LoRA、图库、个人配置、工作流、词库和备份。")
    if kept:
        print("保留已修改或无法确认归属的项目", "、".join(kept))
    if not plan:
        print("没有需要卸载的程序文件。")
        return
    print("将移除", len(plan) - int(".venv" in plan), "个程序文件",
          "以及 Studio 独立 Python 环境" if ".venv" in plan else "")
    if args.dry_run:
        return
    try:
        answer = input("确认卸载 Studio？输入 Y 确认，按回车取消  ")
    except EOFError:
        answer = ""
    if answer.strip().lower() != "y":
        print("已取消。")
        return
    remove(root, plan)
    print("Studio 已卸载。可在原目录重新安装，继续使用保留的数据。")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError, AttributeError) as error:
        raise SystemExit(f"卸载未完成，{error}") from None
