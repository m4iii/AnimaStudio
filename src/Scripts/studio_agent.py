"""Control only the editor in the local Anima Prompt Studio tab."""
import argparse
from http.client import HTTPConnection, HTTPException
import json
from pathlib import Path
import sys
import time
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parents[1]
GROUPS = ("artist", "character", "clothing", "scene", "action")
BASE = "/api/agent/"


def request(path, body=None):
    config = json.loads((ROOT / "PromptStudio/config.json").read_text("utf-8-sig"))
    connection = HTTPConnection("127.0.0.1", int(config["server"]["port"]), timeout=8)
    try:
        if body is None:
            connection.request("GET", path)
        else:
            connection.request("POST", path, json.dumps(body).encode(), {"Content-Type": "application/json"})
        response = connection.getresponse()
        if not response.getheader("Content-Type", "").startswith("application/json"):
            raise RuntimeError(f"Studio 返回 HTTP {response.status}，请确认已启动新版服务")
        data = json.load(response)
        if response.status >= 400:
            raise RuntimeError(data.get("error", str(response.status)))
        return data
    finally:
        connection.close()


def current(client):
    if not client:
        return request(BASE + "state")
    tabs = request(BASE + "sessions")["items"]
    matches = [t["client_id"] for t in tabs if t["client_id"].startswith(client)]
    if len(matches) != 1:
        raise RuntimeError("未匹配到唯一的网页，请用 status 检查工作区 ID")
    return request(BASE + "state?client_id=" + matches[0])


def send(command, client=None):
    tab = current(client or command.get("client_id"))
    command = {"revision": tab["revision"], **command, "client_id": tab["client_id"]}
    job = request(BASE + "command", command)
    deadline = time.monotonic() + 16
    while time.monotonic() < deadline:
        tab = request(BASE + "state?client_id=" + job["client_id"])
        result = tab.get("last_result") or {}
        if result.get("id") == job["id"]:
            if not result["applied"]:
                raise RuntimeError(result["error"])
            return {"applied": True, "client_id": tab["client_id"], "revision": tab["revision"],
                    "action": command["action"], "tag_count": tab["tag_count"],
                    "undo_depth": tab["state"]["undo_depth"]}
        time.sleep(.15)
    raise RuntimeError("没有收到网页确认。请先读取 state 核对，避免重复操作")


def main():
    parser = argparse.ArgumentParser(description="本机 Anima 工作区助手，只修改网页草稿")
    parser.add_argument("--client", help="工作区 ID 或其前缀，默认最近使用的页面")
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("status", help="列出连接页面，不读取提示词")
    actions.add_parser("state", help="读取当前草稿")
    actions.add_parser("undo", help="撤销上一条 Agent 操作")
    actions.add_parser("apply", help="从标准输入读取单个 JSON 命令")
    search = actions.add_parser("search", help="在本地标签库搜索")
    search.add_argument("group", choices=GROUPS)
    search.add_argument("query")
    search.add_argument("--limit", type=int, default=10)
    for action in ("add", "set", "remove", "random", "replace", "settings"):
        sub = actions.add_parser(action)
        sub.add_argument("--width", type=int, dest="image_width")
        sub.add_argument("--height", type=int, dest="image_height")
        sub.add_argument("--steps", type=int)
        sub.add_argument("--cfg", type=float)
        sub.add_argument("--seed", help="十进制整数，random 取消固定")
        sub.add_argument("--exclude-male", action=argparse.BooleanOptionalAction,
                         help="启用或关闭网页中的排除男性预设，保留其他负向提示词")
        if action == "random":
            for group in GROUPS:
                sub.add_argument("--" + group, type=int)
        if action == "replace":
            sub.add_argument("group", choices=GROUPS)
            sub.add_argument("--query")
            sub.add_argument("--count", type=int)
        if action in ("add", "set", "replace"):
            sub.add_argument("--id", dest="ids", action="append")
        if action in ("add", "set"):
            sub.add_argument("words", nargs="*")
        if action == "remove":
            sub.add_argument("ids", nargs="+")
    opts = {k: v for k, v in vars(parser.parse_args()).items() if v is not None}
    client = opts.pop("client", None)
    action = opts["action"]
    if action == "status":
        return request(BASE + "sessions")
    if action == "state":
        return current(client)
    if action == "search":
        params = urlencode(dict(group=opts["group"], q=opts["query"], page_size=max(1, min(50, opts["limit"]))))
        data = request("/api/tags?" + params)
        return {"total": data["total"], "items": [
            {k: t.get(k) for k in ("id", "type", "name", "name_zh", "raw")} for t in data["items"]]}
    if action == "apply":
        body = json.loads(sys.stdin.buffer.read(262145).decode("utf-8-sig"))
        if not isinstance(body, dict):
            raise ValueError("请输入一个 JSON 对象")
        return send(body, client)
    if action == "random":
        counts = {k: opts.pop(k) for k in GROUPS if k in opts}
        if counts:
            opts["counts"] = counts
    settings = {k: opts.pop(k) for k in ("image_width", "image_height", "steps", "cfg", "seed", "exclude_male") if k in opts}
    if settings.get("seed") == "random":
        settings["seed"] = None
    if settings:
        opts["settings"] = settings
    return send(opts, client)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        print(json.dumps(main(), ensure_ascii=False, indent=2, allow_nan=False))
    except (OSError, HTTPException, ValueError, RuntimeError, KeyError) as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False))
        sys.exit(1)
