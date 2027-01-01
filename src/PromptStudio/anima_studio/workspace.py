"""Local editor control and handoff of workspace snapshots to Studio's FIFO."""
from hashlib import sha256
from collections.abc import Callable
import json
import re
import threading
import time
from dataclasses import dataclass
from itertools import count
from uuid import uuid4

from flask import Blueprint, Response, jsonify, request

from .batches import batch_payloads, check_workflow
from .local_controls import SETTING_BOUNDS, normalize_setting, seed_text
from .tasks import StudioError, generation_count
from .tags import normalize
from .mix_actions import REGIONS
from .mix_clothing import PARTS, STYLES, SOCKS, SHOES
from .smart_random import MAXIMUM

GROUPS = ("artist", "character", "clothing", "scene", "action")
MAX_BODY = 256 * 1024
MAX_TAGS = 512
COMMAND_TTL = 15
PROGRESS_INTERVAL = 0.20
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
            "mix", "batch_count", "submit_to_comfyui", "random_extra",
            "manual_count", "manual_submit", "editor_api", "preview_prompt", "snapshot_names",
            "view", "outfit_exclusions", "custom_loras", "negative_input")
    return {key: state[key] for key in keys if key in state}


def workspace_card(row):
    # Pass only prompt data to the same picker as a click in the library.
    card = {key: row.get(key, "") for key in TAG_FIELDS}
    related = row.get("tooltip_tags")
    if related and ", ".join(related) != card["raw"]:
        card["tooltip_tags"] = related
    return card


def resolve_tags(repo, ids, words):
    check(isinstance(ids, list) and isinstance(words, list) and 0 < len(ids) + len(words) <= 32,
          "每次请选择 1 到 32 个标签")
    check(all(isinstance(k, str) and k for k in ids) and len(set(ids)) == len(ids), "标签 ID 无效或重复")
    rows = repo.by_ids(ids) if ids else []
    check(len(rows) == len(ids), "没有找到指定的标签 ID，请重新搜索标签库")
    result = [workspace_card(row) for row in rows]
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
            add = [workspace_card(row) for row in sampled]
    check(len(keep - remove) + len(add) <= MAX_TAGS, "工作区标签数超限")
    return {"action": action, "remove": sorted(remove), "add": add, "settings": settings}


def draft_plan(repo, state, arguments):
    """Compile privately against one revision. No stream or queue writes during planning."""
    selected = {t["id"]: t for t in state["tags"]}
    original = set(selected)
    patch, values = {}, {}
    fixed = state.get("fixed", [])
    edits = arguments.get("edits", [])
    materials = arguments.get("materials", [])
    check(edits or materials or arguments.get("editor"), "请至少提供一项修改")
    for index, step in enumerate(edits, 1):
        try:
            update = plan(repo, step, dict(state, tags=list(selected.values()), fixed=fixed))
        except ValueError as exc:
            raise ValueError(f"第 {index} 项未通过检查，整批未应用。{exc}") from exc
        values.update(update["settings"])
        for key in update.get("remove", []):
            selected.pop(key)
            original.discard(key)
        for tag in update.get("add", []):
            selected.setdefault(tag["id"], tag)
        config = update.get("patch", {})
        if "mix" in config:
            mix = patch.get("mix", {})
            for field, value in config["mix"].items():
                mix[field] = {**mix.get(field, {}), **value} if isinstance(value, dict) else value
            config = dict(config, mix=mix)
        patch.update(config)
        fixed = patch.get("fixed", fixed)
    return dict(editor=arguments.get("editor", {}), settings=values, patch=patch,
                remove=[t["id"] for t in state["tags"] if t["id"] not in original],
                add=[t for k,t in selected.items() if k not in original], materials=materials,
                count=len(edits)+len(materials)+bool(arguments.get("editor")))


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
    scope: str = ''
    latest: int = 0
    watch: str = ""
    queue_push: bool = False

    def info(self):
        return dict(client_id=self.client_id, revision=self.revision, connected=self.stream is not None,
                    pending=self.pending and self.pending["id"], tag_count=len(self.state["tags"]))

    def finish(self, error=""):
        self.last_result = {"id": self.pending["id"], "applied": not error, "error": error}
        self.pending = None

    def expire(self):
        if self.pending and self.pending["expires"] <= time.time():
            self.finish("网页未在 15 秒内确认，请检查网页后再试")


@dataclass(frozen=True)
class WorkspaceOperations:
    """The draft, revision checks and queue handoff belong to one Studio instance."""
    sessions: Callable
    read: Callable
    command: Callable
    preview: Callable
    batch: Callable
    invoke: Callable
    prepare: Callable


def register_workspace(app, repo, active_tasks, *, config=None):
    api = Blueprint("agent", __name__, url_prefix="/api/agent")
    queue = app.extensions.get("studio_queue")
    batch_queue = queue.batch if queue and config is not None else None
    tabs = {}
    focus_order = count(1)
    # Checking a cursor and going to sleep must be atomic with a commit.
    # The queue and workspace use the same reentrant mutex, not nested locks.
    changes = getattr(queue, "events", None)
    changed = changes.changed if changes else threading.Condition()

    def saved(scope, seq):
        if scope and not scope.startswith("lab:"):
            with changed:
                for tab in tabs.values():
                    if tab.scope == scope:
                        tab.latest = seq
                changed.notify_all()

    if queue and hasattr(queue,"records"):
        queue.records.on_saved = saved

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
        if request.endpoint in {"agent.sync", "agent.events", "agent.close"}:
            expire_tabs()

    def expire_tabs():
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

    def list_sessions():
        expire_tabs()
        with changed:
            active = target(None)
            return dict(active=active and active.client_id,
                        items=[tab.info() for tab in tabs.values() if tab.stream])

    def read_state(client_id=None):
        expire_tabs()
        with changed:
            tab = target(client_id)
            if not tab:
                raise StudioError("未找到工作区，请打开或刷新 Studio 页面", 404)
            return dict(**tab.info(), state=tab.state, last_result=tab.last_result,
                        batch_api=1 if batch_queue else 0)

    @api.get("/sessions")
    def sessions():
        return jsonify(list_sessions())

    @api.get("/state")
    def read():
        return jsonify(read_state(request.args.get("client_id")))

    @api.post("/sync")
    def sync():
        data = request.get_json()
        key = data.get("client_id")
        check(isinstance(key, str) and TAB_ID.fullmatch(key), "网页 ID 无效")
        scope = data.get("result_scope","")
        check(isinstance(scope,str) and (not scope or TAB_ID.fullmatch(scope)), "工作区编号无效")
        delta = data.get("delta")
        state = None if delta is not None else clean_state(data.get("state"))
        with changed:
            tab = tabs.get(key)
            if delta is not None:
                # Deltas always refer to the last confirmed draft. A new server
                # or a lost reply requires a full snapshot on reconnect.
                check(isinstance(delta, dict) and "state" not in data, "工作区增量无效")
                if not tab or data.get("base_revision") != tab.revision:
                    return jsonify(error="需要完整工作区快照"),409
                state = clean_state({**tab.state, **delta}) if delta else tab.state
            if tab is None:
                if len(tabs) >= 24:
                    return jsonify(error="连接的工作区太多"), 429
                tab = tabs[key] = Tab(key, state, scope=scope)
            if scope and tab.scope!=scope:
                raise StudioError('请重新连接当前工作区',409)
            tab.seen = time.monotonic()
            if data.get("focused") is True:
                tab.focused = next(focus_order)
            if tab.pending and tab.pending["id"] == data.get("ack"):
                pending = tab.pending
                tab.finish(str(data.get("error") or "")[:200])
                if pending["action"] == "operation":
                    reply = replies.get(pending["id"])
                    if reply is not None:
                        reply.update(tab.last_result, data=data.get("result"))
            if state != tab.state:
                tab.state = state
                tab.revision += 1
                if tab.pending:
                    tab.finish("网页刚刚被手动修改，请读取最新内容后重试")
            changed.notify_all()
            return jsonify(revision=tab.revision, delta=True)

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
        push = changes is not None and request.args.get("queue") == "1"
        with changed:
            tab = target(request.args.get("client_id", ""))
            if not tab:
                return jsonify(error="请先同步工作区"), 404
            token = tab.stream = object()
            tab.queue_push = push
            if push:
                tab.watch = ""
            if tab.scope and queue:
                tab.latest = queue.records.sequence(tab.scope)
            changed.notify_all()

        def send():
            sent = None
            cursor = 0
            revision = progress_seq = -1
            next_progress = 0
            try:
                yield ": connected\n\n"
                while True:
                    frame = None
                    with changed:
                        deadline = time.monotonic() + 10
                        while True:
                            if tab.stream is not token:
                                return
                            now = time.monotonic()
                            full = push and revision != changes.revision
                            dirty = push and progress_seq != changes.progress_seq
                            if full or (dirty and now >= next_progress):
                                # First connection and reconnect always get a fresh snapshot.
                                revision, progress_seq = changes.revision, changes.progress_seq
                                frame = queue.stream_state(full, tab.scope)
                                event = "queue" if full else "queue-progress"
                                next_progress = now + PROGRESS_INTERVAL
                                break
                            if (tab.watch or tab.latest > cursor or now >= deadline
                                    or (tab.pending and tab.pending["id"] != sent)):
                                break
                            wake = min(deadline, next_progress) if dirty else deadline
                            changed.wait(wake - now)
                        tab.seen = now
                        tab.expire()
                        command = tab.pending
                        watch,tab.watch = tab.watch,""
                        latest = tab.latest
                    # JSON encoding and network writes must not stall dispatch.
                    if frame is not None:
                        yield f"event: {event}\ndata: " + json.dumps(frame, separators=(",", ":")) + "\n\n"
                    if watch:
                        yield f"event: queued\ndata: {watch}\n\n"
                    if command and command["id"] != sent:
                        sent = command["id"]
                        yield "data: " + json.dumps(command, ensure_ascii=True) + "\n\n"
                    elif frame is None and not watch and latest == cursor:
                        yield ": heartbeat\n\n"
                    # A lost draft command must not be able to hide a completed output.
                    if latest > cursor:
                        cursor=latest
                        yield f"event: results\ndata: {cursor}\n\n"
            finally:
                with changed:
                    if tab.stream is token:
                        tab.stream = None

        return Response(send(), mimetype="text/event-stream", headers={"X-Accel-Buffering": "no"})

    def publish(tab, change):
        command_id = uuid4().hex
        tab.pending = dict(change, id=command_id, revision=tab.revision, expires=time.time() + COMMAND_TTL)
        changed.notify_all()
        return command_id

    def prepare_jobs(spec, state):
        # Parsing, generation limits and local LoRA checks apply to both preview and submit.
        jobs = batch_payloads(spec, state)
        for _, payload in jobs:
            generation_count("generate", payload)
        checked = set()
        for _, payload in jobs:
            profile = (payload["workflow_id"], json.dumps(payload["loras"], sort_keys=True))
            if profile not in checked:
                check_workflow(config, payload)
                checked.add(profile)
        return jobs

    def checked_tab(key, revision, *, submitting):
        tab = target(key)
        if not tab or not tab.stream or tab.pending or tab.revision != revision:
            raise StudioError("工作区已变化或正在操作，请重新读取", 409)
        submit = tab.state.get("submit_to_comfyui")
        if tab.state.get("mode") == "selected":
            submit = tab.state.get("manual_submit", submit)
        if submitting and (tab.state.get("can_watch_task") is not True or submit is not True):
            raise StudioError("请确认网页支持任务跟踪且已勾选提交到 ComfyUI", 409)
        return tab

    def preview(client_id, revision, batch, prepare_prompt):
        expire_tabs()
        with changed:
            tab = checked_tab(client_id, revision, submitting=False)
            state = tab.state
        jobs = prepare_jobs(batch, state)
        rows = [dict(name=name, count=payload["count"], seed=payload["seed"],
                     workflow_id=payload["workflow_id"], negative_prompt=payload["negative_prompt"],
                     loras=payload["loras"], image_width=payload["image_width"], image_height=payload["image_height"],
                     steps=payload["steps"], cfg=payload["cfg"],
                     final_prompt=prepare_prompt(payload)["final_prompt"]) for name, payload in jobs]
        with changed:
            if checked_tab(client_id, revision, submitting=False) is not tab:
                raise StudioError("工作区已切换，请重新预览", 409)
        return dict(client_id=client_id, revision=revision, items=rows,
                    image_count=sum(row["count"] for row in rows),
                    negative_prompt=jobs[0][1]["negative_prompt"], workflow_id=jobs[0][1]["workflow_id"])

    def handle_batch(batch_id, body=None):
        """An absent body is a read. Replaying an accepted request needs no live tab."""
        if not batch_queue:
            raise StudioError("当前服务不支持整批入队", 404)
        check(isinstance(batch_id, str) and TAB_ID.fullmatch(batch_id), "批次编号无效")
        if body is None:
            receipt, _ = batch_queue(batch_id)
            if receipt is None:
                raise StudioError("批次不存在或已过期", 404)
            return receipt, False

        check(isinstance(body, dict) and set(body) == {"client_id", "revision", "batch"},
              "请提供 client_id、revision 和 batch")
        key, revision = body["client_id"], body["revision"]
        check(isinstance(key, str) and TAB_ID.fullmatch(key) and type(revision) is int, "工作区标识无效")
        encoded = json.dumps(body, sort_keys=True, allow_nan=False, separators=(",", ":")).encode()
        fingerprint = sha256(encoded).digest()
        expire_tabs()
        with changed:
            receipt, _ = batch_queue(batch_id, fingerprint)
            if receipt is not None:
                return receipt, False
            tab = checked_tab(key, revision, submitting=True)
            state = tab.state

        # Keep prompt processing and local model checks outside both locks.
        jobs = prepare_jobs(body["batch"], state)
        with changed:
            if target(key) is not tab or not tab.stream or tab.pending or tab.revision != revision:
                receipt, _ = batch_queue(batch_id, fingerprint)
                if receipt is not None:
                    return receipt, False
                raise StudioError("工作区在校验时发生变化，整批未提交", 409)
            receipt, created = batch_queue(batch_id, fingerprint, jobs, scope=tab.scope)
            if created:
                first = receipt["tasks"][0]["id"]
                if not tab.queue_push and tab.scope:
                    # Progress hints never occupy the single draft command slot.
                    tab.watch = tab.watch or first
                    changed.notify_all()
                elif not tab.queue_push:
                    publish(tab, dict(action="watch_task", settings={}, kind="generate", elapsed=0,
                                      task_id=first))
                receipt["watch_requested"] = True
            return receipt, created

    @api.route("/batches/<batch_id>", methods=["GET", "POST"])
    def batch(batch_id):
        body = request.get_json() if request.method == "POST" else None
        check(request.method != "POST" or isinstance(body, dict), "请提供批次参数")
        receipt, created = handle_batch(batch_id, body)
        return jsonify(receipt), 202 if created else 200

    def edit(body):
        check(isinstance(body, dict), "请提供工作区命令")
        expire_tabs()
        with changed:
            tab = target(body.get("client_id"))
            if not tab or not tab.stream:
                raise StudioError("没有已连接的工作区，请打开或刷新 Studio 页面", 409)
            revision = body.get("revision", tab.revision)
            if type(revision) is not int or revision != tab.revision:
                raise StudioError("工作区已更新，请读取最新内容后重试", 409)
            if tab.pending:
                raise StudioError("上一条操作仍在等待网页确认", 409)
            state = tab.state
        # Catalog sampling may take time. Do not block other tabs or their manual edits.
        change = plan(repo, body, state)
        if change["action"] == "configure" and not isinstance(state.get("mix"),dict):
            raise StudioError("此页面尚未加载实时搭配接口，请刷新 Studio", 409)
        if change["action"] == "watch_task":
            if state.get("can_watch_task") is not True:
                raise StudioError("请刷新一次 Studio 页面以加载任务跟踪功能", 409)
            job = next((t for t in active_tasks() if t["id"] == change["task_id"]), None)
            if not job:
                raise StudioError("任务未运行或已完成，未提交新任务", 409)
            change.update(kind=job["kind"], elapsed=job["elapsed"])
        if "exclude_male" in change["settings"] and type(state.get("exclude_male")) is not bool:
            raise StudioError("此页面尚未加载排除男性的接口，请先刷新 Studio", 409)
        with changed:
            if not tab.stream or revision != tab.revision or tab.pending:
                raise StudioError("工作区已变化，请重新读取", 409)
            command_id = publish(tab, change)
            return dict(client_id=tab.client_id, id=command_id, status="queued")

    @api.post("/command")
    def command():
        return jsonify(edit(request.get_json())), 202

    # Only operations from the typed MCP registry can reach this channel.
    # No URLs, JavaScript, selectors or generic browser events are accepted.
    replies = {}

    def invoke(client_id, revision, operation, arguments):
        expire_tabs()
        with changed:
            tab = checked_tab(client_id, revision, submitting=False)
            if tab.state.get("editor_api") != 2:
                raise StudioError("请先刷新当前 Studio 页面以载入新版工作区接口", 409)
            snapshot = tab.state
        # Resolve large tag sets without holding the connection lock.
        if operation == "edit_batch":
            arguments = draft_plan(repo, snapshot, arguments)
        elif operation == "set_favorite":
            tag = resolve_tags(repo, [arguments["id"]], [])[0]
            arguments = dict(arguments, tag=tag)
        command = dict(action="operation", operation=operation, arguments=arguments)
        if len(json.dumps(command, ensure_ascii=False).encode()) > MAX_BODY:
            raise StudioError("操作内容过长，请缩小范围", 413)
        with changed:
            if checked_tab(client_id, revision, submitting=False) is not tab:
                raise StudioError("工作区已切换，请重新读取", 409)
            key = publish(tab, command)
            reply = replies[key] = {}
            try:
                changed.wait_for(lambda: bool(reply) or tab.pending is None or
                                 tab.pending["id"] != key or tabs.get(client_id) is not tab,
                                 timeout=COMMAND_TTL + 1)
                if not reply:
                    tab.expire()
                    raise StudioError("网页操作未确认，请先核对工作区和队列，勿重复提交", 409)
                if not reply["applied"]:
                    raise StudioError(reply["error"], 409)
                return dict(client_id=client_id, revision=tab.revision, applied=True,
                            operation=operation, result=reply["data"])
            finally:
                replies.pop(key, None)

    operations = WorkspaceOperations(list_sessions, read_state, edit, preview, handle_batch, invoke, prepare_jobs)
    app.extensions["studio_workspace"] = operations
    app.register_blueprint(api)
