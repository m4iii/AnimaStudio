"""Local, in-memory control of the Studio editor. No workflow execution."""
import json
import re
import threading
import time
from dataclasses import dataclass
from itertools import count
from uuid import uuid4

from flask import Blueprint, Response, jsonify, request

from .local_controls import SETTING_BOUNDS, normalize_setting, seed_text
from .tags import normalize
from .mix_actions import REGIONS
from .mix_clothing import PARTS, STYLES, SOCKS, SHOES
from .smart_random import MAXIMUM

GROUPS = ("artist", "character", "clothing", "scene", "action")
MAX_BODY = 256 * 1024
MAX_TAGS = 512
COMMAND_TTL = 15
TAB_ID = re.compile(r"[a-f0-9]{32}")
TAG_FIELDS = ("id", "type", "name", "name_zh", "raw", "source", "source_group")
OPTIONS = {
    "random": {"counts", "queries"},
    "replace": {"group", "ids", "query", "count"},
    "add": {"ids", "words"},
    "set": {"ids", "words"},
    "remove": {"ids"},
    "settings": set(),
    "configure": {"fixed", "pin", "unpin", "mix", "batch_count", "submit_to_comfyui", "mode", "random_extra"},
    "watch_task": {"task_id"},
    "undo": set(),
}


def check(ok, message):
    if not ok:
        raise ValueError(message)


def clean_settings(values):
    check(isinstance(values, dict) and values.keys() <= {*SETTING_BOUNDS, "seed", "exclude_male"}, "生成参数不正确")
    result = dict(values)
    for key, value in values.items():
        if key == "exclude_male":
            check(type(value) is bool, "exclude_male 只能是布尔值")
        elif key == "seed":
            if value is not None:
                result[key] = seed_text(value)
        else:
            result[key] = normalize_setting(key, value, allow_text=False)
    return result


def clean_state(state):
    check(isinstance(state, dict), "缺少网页工作区")
    tags = state.get("tags")
    check(isinstance(tags, list) and len(tags) <= MAX_TAGS, "工作区标签数超限")
    seen = set()
    for tag in tags:
        check(isinstance(tag, dict) and all(isinstance(tag.get(k), str) and tag[k]
              for k in ("type", "id", "raw")) and tag["id"] not in seen, "工作区标签格式错误")
        seen.add(tag["id"])
    fixed = state.get("fixed", [])
    check(isinstance(fixed, list) and all(isinstance(k, str) and k in seen for k in fixed),
          "固定标签格式错误")
    # Only the editor's text and controls cross the bridge, never the gallery or previews.
    keys = ("tags", "fixed", "prefix", "extra", "prompt", "edited", "negative", "negative_custom",
            "settings", "workflow", "loras", "undo_depth", "mode", "exclude_male", "can_watch_task",
            "mix", "batch_count", "submit_to_comfyui", "random_extra")
    return {key: state[key] for key in keys if key in state}


def resolve_tags(repo, ids, words):
    check(isinstance(ids, list) and isinstance(words, list) and 0 < len(ids) + len(words) <= 32,
          "每次请选择 1 到 32 个标签")
    check(all(isinstance(k, str) and k for k in ids) and len(set(ids)) == len(ids), "标签 ID 无效或重复")
    rows = repo.by_ids(ids) if ids else []
    check(len(rows) == len(ids), "没有找到指定的标签 ID，请重新搜索标签库")
    result = [{key: row.get(key, "") for key in TAG_FIELDS} for row in rows]
    for item in words:
        if isinstance(item, str):
            item = {"raw": item}
        check(isinstance(item, dict) and item.keys() <= {"raw", "name_zh"}, "自定义标签格式错误")
        word, zh = item.get("raw"), item.get("name_zh", "")
        check(isinstance(word, str) and 0 < len(word.strip()) <= 200 and not re.search(r"[,\r\n]", word)
              and isinstance(zh, str) and len(zh) <= 200, "words 每一项应为一个独立的提示词")
        word = word.strip()
        result.append({"id": "agent-" + uuid4().hex, "type": "tag", "raw": word, "name": word,
                       "source": "Prompt Tags", "name_zh": zh.strip() or repo.gallery_terms.get(normalize(word), "")})
    return result


def unique_list(values, allowed, message):
    check(isinstance(values, list) and all(isinstance(v, str) and v in allowed for v in values)
          and len(set(values)) == len(values), message)
    return values


def check_mix(mix):
    fields = {"profile","limit","enabled","counts","clothing_parts","action_parts","outfit","expanded","open"}
    check(isinstance(mix, dict) and mix and mix.keys() <= fields, "随机搭配选项无效")
    if "profile" in mix:
        check(mix["profile"] in ("32","48","72","custom"), "方案可选 32、48、72 或 custom")
    if "limit" in mix:
        check(type(mix["limit"]) is int and 8 <= mix["limit"] <= 120, "词条上限须在 8 至 120 之间")
    if "expanded" in mix:
        check(type(mix["expanded"]) is bool, "展开状态须为布尔值")
    if "open" in mix:
        unique_list(mix["open"], ("clothing","action"), "只能展开服装、动作")
    selected = mix.get("enabled", GROUPS)
    if "enabled" in mix:
        unique_list(selected, GROUPS, "随机分类无效或重复")
    counts = mix.get("counts", {})
    check(isinstance(counts, dict) and all(k in GROUPS and type(n) is int and 0 <= n <= MAXIMUM[k]
          for k,n in counts.items()), "随机数量超出分类范围")
    if "enabled" in mix:
        check(all(bool(n) == (k in selected) for k,n in counts.items()), "分类开关与数量不一致")
    for group, options in (("clothing",PARTS), ("action",REGIONS)):
        key = group+"_parts"
        if key in mix:
            picked = unique_list(mix[key], options, "服装部位或动作范围无效或重复")
            check(counts.get(group,len(picked)) == len(picked), "数量与选中部位不一致")
            if "enabled" in mix:
                check(bool(picked) == (group in selected), "分类开关与选中部位不一致")
    if "outfit" in mix:
        prefs = mix["outfit"]
        options = {"style":STYLES, "legs":SOCKS, "feet":SHOES}
        check(isinstance(prefs, dict) and prefs and all(k in options and v in options[k]
              for k,v in prefs.items()), "衣着、腿袜或鞋履选项无效")
        check("clothing" in selected and counts.get("clothing",1) and mix.get("clothing_parts",True),
              "服装已关闭，无法同时指定穿搭")
        check(not (prefs.get("feet")=="barefoot" and prefs.get("legs") in ("white","black","short")),
              "光脚与腿袜冲突，不穿鞋可保留腿袜")


def configuration(body, state):
    patch = {k:v for k,v in body.items() if k in OPTIONS["configure"]}
    check(patch, "请指定要调整的工作区选项")
    check(patch.get("mode", "random") in ("random","selected"), "模式无效")
    if "batch_count" in patch:
        check(type(patch["batch_count"]) is int and 0 < patch["batch_count"] <= 2**53-1, "生成张数须为正整数")
    if "submit_to_comfyui" in patch:
        check(type(patch["submit_to_comfyui"]) is bool, "提交开关须为布尔值")
    if "random_extra" in patch:
        check(isinstance(patch["random_extra"],str), "补充描述须为文字")
    if "mix" in patch:
        check_mix(patch["mix"])
    if patch.keys() & {"fixed","pin","unpin"}:
        ids = [t["id"] for t in state["tags"]]
        if "fixed" in patch:
            check(not patch.keys() & {"pin","unpin"}, "请分别使用全量或增量固定")
            fixed = patch["fixed"]
            patch["fixed"] = ids if fixed=="all" else [] if fixed=="none" else unique_list(
                fixed,ids,"固定项须为已选标签的 ID，且不可重复")
        else:
            pin = set(unique_list(patch.pop("pin",[]),ids,"要固定的标签不存在或重复"))
            unpin = set(unique_list(patch.pop("unpin",[]),ids,"要取消固定的标签不存在或重复"))
            check((pin or unpin) and not pin & unpin, "固定与取消固定的标签不可相同或同时为空")
            new = (set(state.get("fixed",())) | pin) - unpin
            patch["fixed"] = [k for k in ids if k in new]
    return patch


def plan(repo, body, state):
    """Validate a whole change before sending any part of it to the page."""
    action = body.get("action")
    check(isinstance(action, str) and action in OPTIONS, "不支持此工作区操作")
    allowed = {"action", "client_id", "revision"} | OPTIONS[action]
    if action not in {"undo", "watch_task"}:
        allowed.add("settings")
    check(body.keys() <= allowed, "命令中包含不支持的参数")
    if action == "watch_task":
        task_id = body.get("task_id")
        check(isinstance(task_id, str) and TAB_ID.fullmatch(task_id), "任务编号无效")
        return {"action":action, "settings":{}, "task_id":task_id}
    settings = clean_settings(body.get("settings", {}))
    if action == "configure":
        return {"action":action, "settings":settings, "patch":configuration(body,state)}
    selected, fixed = state["tags"], set(state.get("fixed", []))
    keep = {t["id"] for t in selected}
    remove, add = set(), []
    if action == "settings":
        check(settings, "请提供要修改的生成参数")
    elif action == "undo":
        check(state.get("undo_depth"), "当前没有可撤销的 Agent 操作")
    elif action == "remove":
        ids = body.get("ids")
        check(isinstance(ids, list) and ids and all(isinstance(k, str) and k in keep for k in ids),
              "请指定已选标签的 ID")
        remove = set(ids)
        check(not remove & fixed, "请先在网页取消固定这些标签")
    elif action in ("add", "set"):
        add = resolve_tags(repo, body.get("ids", []), body.get("words", []))
        if action == "set":
            remove = keep - fixed
    else:
        if action == "replace":
            group = body.get("group")
            check(group in GROUPS, "请选择画师、角色、服装、场景或动作")
            counts, queries = {group: body.get("count", 1)}, {group: body.get("query", "")}
        else:
            counts = body.get("counts", dict.fromkeys(GROUPS, 1))
            queries = body.get("queries", {})
        check(isinstance(counts, dict) and counts and counts.keys() <= set(GROUPS)
              and all(type(n) is int and n >= 1 for n in counts.values()) and sum(counts.values()) <= 32,
              "各分类数量须为正整数，总数不能超过 32")
        check(isinstance(queries, dict) and queries.keys() <= counts.keys()
              and all(isinstance(q, str) and len(q) <= 200 for q in queries.values()), "分类搜索条件无效")
        remove = {t["id"] for t in selected if t["type"] in counts} - fixed
        if "ids" in body:
            check("query" not in body and "count" not in body, "指定 ID 时请省略随机条件")
            add = resolve_tags(repo, body["ids"], [])
            check(all(t["type"] == group for t in add), "指定标签与替换分类不符")
        else:
            # Existing selections are excluded from the draw, including the ones being replaced.
            sampled = repo.random_tags(counts, fixed_tags=selected, queries_by_group=queries)[len(selected):]
            check(len(sampled) == sum(counts.values()), "符合条件的新标签不足，请缩小数量或放宽条件")
            add = [{key: row.get(key, "") for key in TAG_FIELDS} for row in sampled]
    check(len(keep - remove) + len(add) <= MAX_TAGS, "工作区标签数超限")
    return {"action": action, "remove": sorted(remove), "add": add, "settings": settings}


@dataclass
class Tab:
    client_id: str
    state: dict
    revision: int = 1
    focused: int = 0
    seen: float = 0
    stream: object = None
    pending: dict | None = None
    last_result: dict | None = None

    def info(self):
        return dict(client_id=self.client_id, revision=self.revision, connected=self.stream is not None,
                    pending=self.pending and self.pending["id"], tag_count=len(self.state["tags"]))

    def finish(self, error=""):
        self.last_result = {"id": self.pending["id"], "applied": not error, "error": error}
        self.pending = None

    def expire(self):
        if self.pending and self.pending["expires"] <= time.time():
            self.finish("网页未在 15 秒内确认，请检查网页后再试")


def register_workspace(app, repo, active_tasks):
    api = Blueprint("agent", __name__, url_prefix="/api/agent")
    tabs = {}
    focus_order = count(1)
    changed = threading.Condition()

    def target(client_id):
        if client_id is not None:
            check(isinstance(client_id, str) and TAB_ID.fullmatch(client_id), "网页 ID 无效")
            return tabs.get(client_id)
        return max((t for t in tabs.values() if t.stream), key=lambda t: t.focused, default=None)

    @api.before_request
    def local_only():
        origin = request.headers.get("Origin")
        if (request.remote_addr not in {"127.0.0.1", "::1"} or
                (origin and origin != request.host_url.rstrip("/")) or
                request.headers.get("Sec-Fetch-Site") not in (None, "same-origin", "none")):
            return jsonify(error="只有本机和 Studio 同源页面可以访问工作区"), 403
        with changed:
            for key, tab in list(tabs.items()):
                tab.expire()
                if time.monotonic() - tab.seen > 90:
                    del tabs[key]
                    tab.stream = None
                    changed.notify_all()

    @api.after_request
    def no_cache(response):
        response.headers["Cache-Control"] = "no-store"
        return response

    @api.errorhandler(ValueError)
    def bad_input(exc):
        return jsonify(error=str(exc)), 400

    @api.get("/sessions")
    def sessions():
        with changed:
            active = target(None)
            return jsonify(active=active and active.client_id,
                           items=[tab.info() for tab in tabs.values() if tab.stream])

    @api.get("/state")
    def read():
        with changed:
            tab = target(request.args.get("client_id"))
            if not tab:
                return jsonify(error="未找到工作区，请打开或刷新 Studio 页面"), 404
            return jsonify(**tab.info(), state=tab.state, last_result=tab.last_result)

    @api.post("/sync")
    def sync():
        data = request.get_json()
        key = data.get("client_id")
        check(isinstance(key, str) and TAB_ID.fullmatch(key), "网页 ID 无效")
        state = clean_state(data.get("state"))
        with changed:
            tab = tabs.get(key)
            if tab is None:
                if len(tabs) >= 24:
                    return jsonify(error="连接的工作区太多"), 429
                tab = tabs[key] = Tab(key, state)
            tab.seen = time.monotonic()
            if data.get("focused") is True:
                tab.focused = next(focus_order)
            if tab.pending and tab.pending["id"] == data.get("ack"):
                tab.finish(str(data.get("error") or "")[:200])
            if state != tab.state:
                tab.state = state
                tab.revision += 1
                if tab.pending:
                    tab.finish("网页刚刚被手动修改，请读取最新内容后重试")
            return jsonify(revision=tab.revision)

    @api.post("/close")
    def close():
        with changed:
            tab = target(request.get_json().get("client_id") or "")
            if tab:
                del tabs[tab.client_id]
                tab.stream = None
                changed.notify_all()
        return jsonify(ok=True)

    @api.get("/events")
    def events():
        with changed:
            tab = target(request.args.get("client_id", ""))
            if not tab:
                return jsonify(error="请先同步工作区"), 404
            token = tab.stream = object()
            changed.notify_all()

        def send():
            sent = None
            try:
                yield ": connected\n\n"
                while True:
                    with changed:
                        def ready():
                            return tab.stream is not token or (tab.pending and tab.pending["id"] != sent)
                        changed.wait_for(ready, timeout=10)
                        if tab.stream is not token:
                            return
                        tab.seen = time.monotonic()
                        tab.expire()
                        command = tab.pending
                    if command and command["id"] != sent:
                        sent = command["id"]
                        yield "data: " + json.dumps(command, ensure_ascii=True) + "\n\n"
                    else:
                        yield ": heartbeat\n\n"
            finally:
                with changed:
                    if tab.stream is token:
                        tab.stream = None

        return Response(send(), mimetype="text/event-stream", headers={"X-Accel-Buffering": "no"})

    @api.post("/command")
    def command():
        body = request.get_json()
        with changed:
            tab = target(body.get("client_id"))
            if not tab or not tab.stream:
                return jsonify(error="没有已连接的工作区，请打开或刷新 Studio 页面"), 409
            revision = body.get("revision", tab.revision)
            if type(revision) is not int or revision != tab.revision:
                return jsonify(error="工作区已更新，请读取最新内容后重试"), 409
            if tab.pending:
                return jsonify(error="上一条操作仍在等待网页确认"), 409
            state = tab.state
        # Catalog sampling may take time. Do not block other tabs or their manual edits.
        change = plan(repo, body, state)
        if change["action"] == "configure" and not isinstance(state.get("mix"),dict):
            return jsonify(error="此页面尚未加载实时搭配接口，请刷新 Studio"), 409
        if change["action"] == "watch_task":
            if state.get("can_watch_task") is not True:
                return jsonify(error="请刷新一次 Studio 页面以加载任务跟踪功能"), 409
            job = next((t for t in active_tasks() if t["id"] == change["task_id"]), None)
            if not job:
                return jsonify(error="任务未运行或已完成，未提交新任务"), 409
            change.update(kind=job["kind"], elapsed=job["elapsed"])
        if "exclude_male" in change["settings"] and type(state.get("exclude_male")) is not bool:
            return jsonify(error="此页面尚未加载排除男性的接口，请先刷新 Studio"), 409
        with changed:
            if not tab.stream or revision != tab.revision or tab.pending:
                return jsonify(error="工作区已变化，请重新读取"), 409
            command_id = uuid4().hex
            tab.pending = dict(change, id=command_id, revision=revision, expires=time.time() + COMMAND_TTL)
            changed.notify_all()
            return jsonify(client_id=tab.client_id, id=command_id, status="queued"), 202

    app.register_blueprint(api)
