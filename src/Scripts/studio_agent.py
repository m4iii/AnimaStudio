"""Edit a local Studio draft or explicitly queue independent prompts with batch."""
import argparse
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import re
import sys
import time
from urllib.parse import urlencode
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "PromptStudio"))
from anima_studio.batches import batch_payloads

GROUPS = ("artist", "character", "clothing", "scene", "action")
BASE = "/api/agent/"
TASKS = "/api/tasks/"
END_PHASES = {"done", "error", "cancelled"}
REQUEST_ERRORS = (OSError, HTTPException, ValueError, RuntimeError, KeyError)


def request(path, body=None):
    config = json.loads((ROOT / "PromptStudio/config.json").read_text("utf-8-sig"))
    connection = HTTPConnection("127.0.0.1", int(config["server"]["port"]), timeout=24 if path == "/mcp" else 8)
    try:
        if body is None:
            connection.request("GET", path)
        else:
            headers = {"Content-Type": "application/json"}
            if path == "/mcp":
                headers.update({"Accept": "application/json, text/event-stream",
                                "MCP-Protocol-Version": "2025-11-25"})
                if os.environ.get("ANIMA_STUDIO_MCP_TOKEN"):
                    headers["Authorization"] = "Bearer " + os.environ["ANIMA_STUDIO_MCP_TOKEN"]
            connection.request("POST", path, json.dumps(body, allow_nan=False).encode(), headers)
        response = connection.getresponse()
        if not response.getheader("Content-Type", "").startswith("application/json"):
            raise RuntimeError(f"Studio 返回 HTTP {response.status}，请确认已启动新版服务")
        data = json.load(response)
        if response.status >= 400:
            raise RuntimeError(data.get("error", str(response.status)))
        return data
    finally:
        connection.close()


def rpc(method, **params):
    data = request("/mcp", dict(jsonrpc="2.0", id=1, method=method, params=params))
    if "error" in data:
        raise RuntimeError(data["error"]["message"])
    return data["result"]


def call_tool(name, arguments, client=None):
    """Use the running server's schema. Never retry a write on a newer revision."""
    if not isinstance(arguments, dict):
        raise ValueError("工具参数必须是 JSON 对象")
    def call(tool, **args):
        answer = rpc("tools/call", name=tool, arguments=args)
        result = answer["structuredContent"]
        if answer.get("isError"):
            raise RuntimeError(result["error"])
        return result

    if not {"revision", "client_id"} <= arguments.keys():
        tools = rpc("tools/list")["tools"]
        schema = next((t["inputSchema"] for t in tools if t["name"] == name), None)
        if not schema:
            raise ValueError("未知工具，运行 tools 查看当前版本")
        if "client_id" in schema["required"] or (client and "client_id" in schema["properties"]):
            tabs = call("list_workspaces")
            key = arguments.get("client_id", client or tabs.get("active"))
            matches = [t for t in tabs["items"] if key and t["client_id"].startswith(key)]
            if len(matches) != 1:
                raise RuntimeError("请用 --client 指定唯一的工作区")
            arguments.setdefault("client_id", matches[0]["client_id"])
            if "revision" in schema["required"]:
                arguments.setdefault("revision", matches[0]["revision"])
    if client and not arguments.get("client_id", client).startswith(client):
        raise ValueError("工作区 ID 与 --client 不一致")
    return call(name, **arguments)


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


def submit_batch(spec, client=None):
    """Use server-side admission when available, including after a lost response."""
    tab = current(client)
    state = tab["state"]
    if not tab.get("connected") or not state.get("can_watch_task"):
        raise RuntimeError("请先打开支持任务跟踪的 Studio 页面")
    submit=state.get("submit_to_comfyui")
    if state.get("mode")=="selected":
        submit=state.get("manual_submit",submit)
    if not submit:
        raise RuntimeError("当前页面未勾选提交到 ComfyUI，未提交任务")
    if tab.get("batch_api") == 1:
        batch_id = uuid4().hex
        path = BASE + "batches/" + batch_id
        try:
            return request(path, dict(client_id=tab["client_id"], revision=tab["revision"], batch=spec))
        except (OSError, HTTPException, ValueError) as exc:
            # A timeout does not mean rejection. Only read the original receipt.
            try:
                return request(path)
            except REQUEST_ERRORS:
                raise RuntimeError(f"批次 {batch_id} 未确认，请查询 {path}，不要重复提交") from exc

    # An already-running older Studio has no batch endpoint. Never enter this
    # fallback after trying a batch POST, even if the response was lost.
    jobs = batch_payloads(spec, state)
    largest = max(payload["count"] for _, payload in jobs)
    if largest > 1:
        limit = request("/api/catalog")["manual_count_limit"]
        if largest > limit:
            raise ValueError(f"单个任务最多生成 {limit} 张，整批未提交")
    accepted = []
    receipt = {"tasks": accepted}
    for name, payload in jobs:
        task_id = uuid4().hex
        path = TASKS + task_id
        try:
            status = request(path, payload)
        except REQUEST_ERRORS as exc:
            # A missing acknowledgement does not mean the server rejected the job.
            try:
                status = request(path)
            except REQUEST_ERRORS:
                receipt.update(error=str(exc), unconfirmed={"name": name, "id": task_id},
                               unsent=len(jobs)-len(accepted)-1)
                break
        accepted.append(dict(name=name, id=task_id, number=status["number"], phase=status["phase"],
                             count=status["total"]))
    receipt["image_count"] = sum(job["count"] for job in accepted)
    # One watch attaches the page to the shared queue. Never re-submit on a UI error.
    if accepted:
        try:
            send({"action": "watch_task", "task_id": accepted[0]["id"]}, tab["client_id"])
            receipt["watching"] = True
        except REQUEST_ERRORS as exc:
            receipt.update(watching=False, watch_error=str(exc))
    return receipt


def wait_tasks(tasks, notify=None):
    """Poll only previously issued IDs. A failed or cancelled job does not stop the rest."""
    if any(not re.fullmatch(r"[0-9a-f]{32}", job["id"]) for job in tasks):
        raise ValueError("无效的 Studio 任务 ID")
    for job in tasks:
        previous = None
        attempts = 0
        try:
            while True:
                try:
                    status = request(TASKS + job["id"])
                except (OSError, HTTPException):
                    attempts += 1
                    if attempts >= 3:
                        raise
                    time.sleep(2)
                    continue
                attempts = 0
                phase = status["phase"]
                job.update(phase=phase, number=status["number"], count=status["total"], completed=status["completed"])
                if phase in END_PHASES:
                    break
                if notify and previous != (phase, job["completed"]):
                    notify(job)
                previous = (phase, job["completed"])
                time.sleep(2)
            results = status["results"]
            job["images"] = [image["path"] for result in results for image in result["saved"]["images"]]
            job["seeds"] = [result["workflow"].get("seed") for result in results]
            if status.get("error"):
                job["error"] = status["error"]
            elif phase == "done" and (len(results) != job["count"] or any(
                    r["saved"].get("errors") or not r["saved"]["images"] for r in results)):
                job["error"] = "部分图片未保存，请查看图库"
        except REQUEST_ERRORS as exc:
            job.update(phase="unknown", error=str(exc))
        if notify:
            notify(job)
    return tasks


def progress(value):
    print(json.dumps(value, ensure_ascii=False), file=sys.stderr, flush=True)


def main():
    parser = argparse.ArgumentParser(description="本机 Anima 工作区助手")
    parser.add_argument("--client", help="工作区 ID 或其前缀，默认最近使用的页面")
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("tools", help="列出当前 Studio 的 MCP 工具和完整参数")
    tool = actions.add_parser("call", help="调用同名 MCP 工具。缺省时匹配当前页面和版本")
    tool.add_argument("tool")
    tool.add_argument("--json", default="{}", help="JSON 对象，传 - 可从标准输入读取")
    actions.add_parser("status", help="列出连接页面，不读取提示词")
    actions.add_parser("state", help="读取当前草稿")
    actions.add_parser("undo", help="撤销上一条 Agent 操作")
    actions.add_parser("apply", help="从标准输入读取单个 JSON 命令")
    batch = actions.add_parser("batch", help="读取 JSON，按提示词逐项加入 Studio 生成队列")
    batch.add_argument("--wait", action="store_true", help="等待全部任务并返回图片路径")
    actions.add_parser("wait", help="按已提交的任务 ID 等待结果，不重复生成").add_argument("ids", nargs="+")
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
    if action == "tools":
        return rpc("tools/list")
    if action == "call":
        data = sys.stdin.buffer.read().decode("utf-8-sig") if opts["json"] == "-" else opts["json"]
        return call_tool(opts["tool"], json.loads(data), client)
    if action == "status":
        return request(BASE + "sessions")
    if action == "state":
        return current(client)
    if action == "search":
        params = urlencode(dict(group=opts["group"], q=opts["query"], page_size=max(1, min(50, opts["limit"]))))
        data = request("/api/tags?" + params)
        return {"total": data["total"], "items": [
            {k: t.get(k) for k in ("id", "type", "name", "name_zh", "raw")} for t in data["items"]]}
    if action == "wait":
        return {"tasks": wait_tasks([{"id": value} for value in opts["ids"]], progress)}
    if action in ("apply", "batch"):
        body = json.loads(sys.stdin.buffer.read(262145).decode("utf-8-sig"))
        if not isinstance(body, dict):
            raise ValueError("请输入一个 JSON 对象")
        if action == "batch":
            receipt = submit_batch(body, client)
            if opts["wait"]:
                progress(receipt)
                wait_tasks(receipt["tasks"], progress)
            return receipt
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
    sys.stderr.reconfigure(encoding="utf-8")
    try:
        result = main()
        print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))
        if result.get("error") or any(t.get("error") or t.get("phase") in {"error", "cancelled", "unknown"}
                                      for t in result.get("tasks", [])):
            sys.exit(1)
    except REQUEST_ERRORS as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False))
        sys.exit(1)
