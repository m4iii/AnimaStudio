"""Explicit local tool surface. Operations own state and validation, not the transport."""
from dataclasses import dataclass
from collections.abc import Callable
import re

from . import local_controls
from .tasks import MAX_MANUAL_COUNT, QUEUE_ACTIONS
from .workspace import GROUPS, OPTIONS, TAG_FIELDS, workspace_card
from .mix_actions import REGIONS
from .mix_clothing import PARTS, SHOES, SOCKS, STYLES
from .smart_random import MAXIMUM


def obj(fields, required=()):
    return dict(type="object", properties=fields, required=list(required), additionalProperties=False)


def choices(values):
    return dict(type="string", enum=list(values))


def integer(low=1, high=None):
    return dict(type="integer", minimum=low, **({"maximum": high} if high is not None else {}))


def array(item):
    return dict(type="array", items=item)


TEXT = {"type": "string"}
FLAG = {"type": "boolean"}
ID = dict(type="string", pattern="^[0-9a-f]{32}$")
SEED = dict(type=["string", "null"], pattern="^[0-9]{1,20}$", description="Unsigned 64-bit decimal string or null for random.")
COUNT = integer(1, MAX_MANUAL_COUNT)
TARGET = dict(client_id=ID, revision=integer())
PAGE = dict(q=TEXT, page=integer(), page_size=integer(1, 50))
SETTINGS = {name: dict(type="number" if name == "cfg" else "integer", minimum=low, maximum=high)
            for name, (low, high) in local_controls.SETTING_BOUNDS.items()}
STACK = array(obj(dict(name=TEXT, enabled=FLAG, strength_model=dict(
    type="number", minimum=-local_controls.MAX_LORA_WEIGHT, maximum=local_controls.MAX_LORA_WEIGHT)), ["name"]))
BATCH = obj(dict(prefix=TEXT, negative_prompt=TEXT, count=COUNT,
                 items=dict(array(obj(dict(name=TEXT, prompt=TEXT, seed=SEED, count=COUNT, **SETTINGS,
                                           prefix=TEXT, negative_prompt=TEXT, workflow_id=TEXT,
                                           loras=STACK), ["prompt"])), minItems=1)), ["items"])
MIX = obj(dict(profile=choices(["32", "48", "72", "custom"]), limit=integer(8, 120),
               enabled=array(choices(GROUPS)), counts=obj({key: integer(0, MAXIMUM[key]) for key in GROUPS}),
               clothing_parts=array(choices(PARTS)), action_parts=array(choices(REGIONS)),
               outfit=obj(dict(style=choices(STYLES), legs=choices(SOCKS), feet=choices(SHOES))),
               open=array(choices(["clothing", "action"])), expanded=FLAG))
EDIT = obj(dict(**TARGET, action=choices(OPTIONS), settings=obj(dict(**SETTINGS, seed=SEED, exclude_male=FLAG)),
                ids=array(TEXT), words=array(TEXT), group=choices(GROUPS), query=TEXT, count=integer(1, 32),
                queries=obj(dict.fromkeys(GROUPS, TEXT)), counts=obj(dict.fromkeys(GROUPS, integer(1, 32))),
                fixed={"anyOf": [choices(["all", "none"]), array(TEXT)]}, pin=array(TEXT), unpin=array(TEXT),
                mode=choices(["selected", "random"]), mix=MIX, batch_count=integer(), submit_to_comfyui=FLAG,
                random_extra=TEXT, task_id=ID), [*TARGET, "action"])


def validate(value, schema, path="arguments"):
    """Check the structural subset used by the schemas above before invoking any operation."""
    if "anyOf" in schema:
        for choice in schema["anyOf"]:
            try:
                validate(value, choice, path)
                return
            except ValueError:
                pass
        raise ValueError(f"{path} 选项无效")
    kind = {str: "string", bool: "boolean", int: "integer", float: "number",
            dict: "object", list: "array", type(None): "null"}.get(type(value))
    expected = schema["type"]
    if not (kind == expected or (kind == "integer" and expected == "number")
            or (isinstance(expected, list) and kind in expected)):
        raise ValueError(f"{path} 类型错误")
    if kind == "object":
        fields = schema["properties"]
        if value.keys() - fields.keys() or set(schema["required"]) - value.keys():
            raise ValueError(f"{path} 字段缺失或包含未知字段，请核对工具参数")
        for key, item in value.items():
            validate(item, fields[key], f"{path}.{key}")
    elif kind == "array":
        if len(value) > schema.get("maxItems", len(value)):
            raise ValueError(f"{path} 数量超限")
        if len(value) < schema.get("minItems", 0):
            raise ValueError(f"{path} 不能为空")
        for index, item in enumerate(value):
            validate(item, schema["items"], f"{path}[{index}]")
    elif kind == "string":
        if (("enum" in schema and value not in schema["enum"]) or
                ("pattern" in schema and not re.fullmatch(schema["pattern"], value))):
            raise ValueError(f"{path} 格式或选项无效")
    elif kind in ("integer", "number"):
        if not schema.get("minimum", value) <= value <= schema.get("maximum", value):
            raise ValueError(f"{path} 超出范围")


@dataclass(frozen=True)
class Tool:
    description: str
    schema: dict
    run: Callable
    writes: bool = False

    def describe(self, name):
        return dict(name=name, description=self.description, inputSchema=self.schema,
                    annotations=dict(readOnlyHint=not self.writes, destructiveHint=name in
                                     ("cancel_task", "cancel_tasks", "control_queue", "gallery_action", "lora_action", "snapshots",
                                      "delete_study", "edit_tasks"),
                                     openWorldHint=name in ("lora_action", "view_studio", "generate_current")))


def scalars(row, fields):
    # Only public data fields. Never serialize a config, whole workflow, request or error trace.
    return {k: row[k] for k in fields if k in row and type(row[k]) in (str, int, float, bool, type(None))}


def public_workspace(snapshot):
    state = snapshot["state"]
    view = scalars(state, ("prefix", "extra", "prompt", "edited", "negative", "negative_custom", "workflow",
                           "undo_depth", "mode", "exclude_male", "can_watch_task", "batch_count",
                           "submit_to_comfyui", "random_extra", "manual_count", "manual_submit", "editor_api",
                           "negative_input", "preview_prompt", "view"))
    for field in ("snapshot_names", "outfit_exclusions"):
        view[field] = [s for s in (state.get(field) or []) if isinstance(s, str)]
    view["custom_loras"] = [scalars(item, ("name", "strength_model", "enabled"))
                            for item in state.get("custom_loras", []) if isinstance(item, dict)]
    view["tags"] = [scalars(tag, TAG_FIELDS) for tag in state.get("tags", [])]
    view["fixed"] = state.get("fixed", [])
    view["settings"] = scalars(state.get("settings") or {}, [*SETTINGS, "seed", "exclude_male"])
    view["loras"] = [scalars(item, ("name", "strength_model", "enabled"))
                     for item in state.get("loras", []) if isinstance(item, dict)]
    mix = state.get("mix")
    if isinstance(mix, dict):
        # The page reports locked slots alongside the editable fields.
        # This is a snapshot, not a partial edit with action-specific constraints.
        view["mix"] = {}
        for key, schema in {**MIX["properties"], "locked": array(TEXT)}.items():
            if key in mix:
                try:
                    validate(mix[key], schema)
                    view["mix"][key] = mix[key]
                except ValueError:
                    continue
    return dict(snapshot, state=view)


def result_summary(item):
    result = scalars(item, ("name", "revision", "created_at", "mode", "index", "final_prompt", "negative_prompt"))
    workflow = item.get("workflow") or {}
    result["workflow"] = scalars(workflow, ("id", "label", "seed", "seed_locked", "negative", "negative_prompt",
                                           "negative_custom"))
    result["workflow"]["loras"] = [scalars(row, ("name", "enabled", "strength_model"))
                                   for row in workflow.get("loras") or [] if isinstance(row, dict)]
    result["image_size"] = scalars(item.get("image_size") or {}, ("width", "height"))
    result["sampling"] = scalars(item.get("sampling") or {}, ("steps", "cfg"))
    images = item.get("images") or (item.get("saved") or {}).get("images", [])
    result["images"] = [scalars(image, ("asset_path", "path", "filename")) for image in images]
    return result


NULL_TEXT = {"type": ["string", "null"]}
EDITOR = dict(prefix=TEXT, extra=TEXT, prompt=NULL_TEXT, negative=NULL_TEXT, manual_count=COUNT,
              manual_submit=FLAG, workflow=TEXT, loras=STACK, outfit_exclusions=array(TEXT),
              **SETTINGS, seed=SEED)
STEP = obj({**{k:v for k,v in EDIT["properties"].items() if k not in (*TARGET, "task_id")},
            "action": choices([a for a in OPTIONS if a not in ("watch_task", "undo")])}, ["action"])
LIBRARY = choices(["words", "work-styles", "tools", "my-tags", "expression", "r18"])
PICK = dict(library=LIBRARY, id=TEXT, word=TEXT)
RECORD = obj(dict(name=TEXT, revision=TEXT), ["name", "revision"])


def editor_tools(workspace):
    """Only named operations may cross the existing tab stream. CLI discovers these same schemas."""
    registry = {}

    def register(name, description, fields, required=(), writes=True):
        def invoke(client_id, revision, **args):
            return workspace.invoke(client_id, revision, name, args)
        registry[name] = Tool(description, obj({**TARGET, **fields}, [*TARGET, *required]), invoke, writes)

    register("update_editor", "Patch the live prompt, workflow, LoRA stack or controls. null resets prompt, "
             "negative or Seed. An empty loras array clears the custom stack. No submission.", EDITOR)
    register("edit_batch", "Commit one draft transaction. Steps run in order, editor is applied last. "
             "One tab revision, one acknowledgement, one undo. No generation. Use fixed=all after adding to pin.",
             dict(edits=dict(array(STEP), maxItems=100), editor=obj(EDITOR),
                  materials=dict(array(obj({**PICK, "pin":FLAG}, ["library","id"])), maxItems=100)))
    register("snapshots", "Save, restore or delete a named draft in this tab. Names are listed by get_workspace.",
             dict(action=choices(["save", "restore", "delete"]), name=TEXT, overwrite=FLAG), ["action", "name"])
    register("preview_current", "Preview the current manual prompt or draw a random trial in the active mode. "
             "Pass remove_indices to edit a previous random trial, zero-based. No GPU job.",
             dict(remove_indices=array(integer(0))))
    register("generate_current", "Use the live Generate action once, including a random trial. A fresh hex task_id "
             "is required. submit must match this tab's checkbox. false saves a workflow without rendering.",
             dict(task_id=ID, submit=FLAG), ["task_id", "submit"])
    register("search_library", "Search local words, extension cards, personal tags or presets on this tab. "
             "Use source with tools for one extension. Results have stable picker IDs.",
             dict(library=LIBRARY, source=TEXT, **PAGE), ["library"], False)
    register("pick_material", "Use the same card or individual related word toggle as the page. "
             "Choose an id from search_library; word must belong to that card.",
             PICK, ["library", "id"])
    register("set_favorite", "Set a catalog favorite. Artist IDs also accept a rating (0 resets) and collections.",
             dict(id=TEXT, favorite=FLAG, rating=integer(0,5), collections=array(TEXT)), ["id"])
    register("reuse_work", "Restore a gallery record into this tab. Does not enqueue a task.",
             dict(name=TEXT, trash=FLAG, mode=choices(["all", "prompt", "seed"])), ["name", "mode"])
    register("gallery_action", "Operate on records returned by search_gallery. Use trash=true for the recycle bin. "
             "Permanent deletion requires confirm=permanent. Downloads go to the browser.",
             dict(action=choices(["restore", "delete", "download", "reveal", "copy_prompt",
                                  "copy_image", "preview"]), trash=FLAG, confirm=choices(["permanent"]),
                  originals=FLAG, records=dict(array(RECORD),minItems=1,maxItems=500), index=integer(0)), ["action","records"])
    register("list_loras", "Search the local LoRA catalog or return installed files and recent jobs. No downloads.",
             dict(**PAGE, scope=choices(["catalog","installed","jobs","works"])), writes=False)
    register("lora_action", "Use a known local catalog key, job id or installed filename. Download only when asked. "
             "Credentials and file picking stay in the local UI.",
             dict(action=choices(["download","cancel","dismiss","clear_failed","reveal","import","manage_key",
                                  "enable","search_online"]), key=TEXT, job_id=TEXT, filename=TEXT, q=TEXT,
                  scope=choices(["any","style","artist"]), sort=choices(["downloads","newest","rating"]),
                  cursor=TEXT), ["action"])
    register("view_studio", "Navigate the selected tab without simulating browser input. Local update installation "
             "and credential changes require the existing confirmation dialog.",
             dict(view=choices(["catalog","search","gallery","favorites","trash","loras","versions","log","theme","editor"]),
                  group=TEXT, q=TEXT, panel=choices(["find","works","local","jobs"]), open=FLAG,
                  theme=choices(["system","dark","light"])),
             ["view"])
    register("read_view", "List visible filter choices, current search, sorting and zoom. Paged by option.",
             PAGE,writes=False)
    register("filter_view", "Set local catalog facets, sort, artist sample mode or zoom. Empty facets clears filters. "
             "Use read_view first. This edits the view only.",
             dict(facets=array(obj(dict(field=TEXT,value=TEXT), ["field","value"])),
                  sort=TEXT, sample=choices(["p1","p2","both"]), zoom=integer(0,8)))
    return registry


def lab_tools(workspace,queue,generation,gallery):
    from .studio_lab import Lab, compare, saved_sources, sources
    from .performance import report_status
    db=queue.records
    lab=Lab(workspace,queue,generation)
    target=dict(workspace_id=ID,revision=integer())
    profile=dict(**SETTINGS,seed=SEED,workflow=TEXT,prompt=TEXT,negative=TEXT,prefix=TEXT,loras=STACK)
    variant=obj(dict(name=TEXT,**SETTINGS,workflow_id=TEXT,prompt=TEXT,negative_prompt=TEXT,loras=STACK),["name"])
    weight=STACK["items"]["properties"]["strength_model"]
    experiment=dict(**target,batch=BATCH,
        seeds=dict(array(dict(type="string",pattern="^[0-9]{1,20}$")),minItems=1,maxItems=100),
        variants=dict(array(variant),minItems=1,maxItems=100),
        sweep=obj(dict(name=TEXT,weights=dict(array(weight),minItems=1,maxItems=100)),["name","weights"]))
    changes=obj(dict(**SETTINGS,count=COUNT,workflow_id=TEXT,seed=SEED,loras=STACK,negative_prompt=NULL_TEXT,
        submit_to_comfyui=FLAG,raw_prefix=TEXT,extra_direction=TEXT,final_prompt=TEXT,base_prompt=TEXT,
        random_extra=TEXT,random_limit=integer(8,120),clothing_parts=array(choices(PARTS)),
        action_parts=array(choices(REGIONS)),outfit=MIX["properties"]["outfit"],preview_remove=array(integer(0)),
        random_queries=obj(dict.fromkeys(GROUPS,TEXT)),random_filters=obj(dict.fromkeys(GROUPS,array(TEXT))),
        **{k+"_count":integer(0,MAXIMUM[k]) for k in GROUPS}))
    edit=obj(dict(task_id=ID,edit_id=ID,changes=changes),["task_id","edit_id","changes"])
    def trace(name=None,client_id=None,workspace_id=None):
        if sum(map(bool,(name,client_id,workspace_id)))>1:
            raise ValueError("请选择一件作品或一个工作区")
        if name:
            return saved_sources(gallery,name)
        if workspace_id:
            state=db.draft(workspace_id)["state"]
            state["prompt"]=", ".join(v for v in (state.get("prefix"),state.get("prompt")) if v)
            return sources(state)
        return sources(workspace.read(client_id)["state"])
    def results(workspace_id=None,batch_id=None,after=0,limit=40):
        if not workspace_id and not batch_id:
            raise ValueError("请指定工作区或批次")
        page=db.feed(scope="lab:"+workspace_id if workspace_id else None,batch=batch_id,after=after,limit=limit)
        if not (batch_id and workspace_id):
            page["compare_path"]="/compare?"+("batch="+batch_id if batch_id else "workspace="+workspace_id)
        return page
    return {
        "edit_tasks":Tool("Update pending tasks together. Use current task_id and edit_id from list_queue. "
            "If any started or changed, none are modified.",
            obj(dict(items=dict(array(edit),minItems=1,maxItems=100)),["items"]),queue.edit,True),
        "failed_tasks":Tool("List failed jobs eligible for explicit recovery for seven days. A retry ID means already retried.",
            obj(dict(batch_id=ID,limit=integer(1,100))),lambda **kw:dict(items=db.failed(**kw))),
        "retry_failed":Tool("Enqueue only missing frames of specified failed jobs after checking ComfyUI and the gallery. "
            "New random draws are possible. Use the same new batch_id for an identical retry.",
            obj(dict(task_ids=dict(array(ID),minItems=1,maxItems=100),batch_id=ID,confirm=FLAG),
                ["task_ids","batch_id","confirm"]),queue.retry,True),
        "save_study":Tool("Create a persistent isolated workspace with name and optional changes or from_tab. "
            "To edit, provide workspace_id and revision. Does not mutate a live tab. No render.",
            obj(dict(**target,name=TEXT,from_tab=ID,changes=obj(profile))),lab.save,True),
        "list_studies":Tool("List independent generation workspaces. No browser required.",
            obj({}),lambda:dict(items=db.drafts())),
        "get_study":Tool("Read an independent draft and revision.",obj(dict(workspace_id=ID),["workspace_id"]),
            lambda workspace_id:db.draft(workspace_id)),
        "delete_study":Tool("Delete only the specified independent draft. Jobs and outputs are kept.",
            obj(target,list(target)),lambda workspace_id,revision:db.drop(workspace_id,revision),True),
        "preview_study":Tool("Read-only preview of independent prompts or a matched matrix of seeds and variants "
            "or LoRA sweep. No browser or GPU submission.",obj(experiment,list(target)),lab.execute),
        "submit_study":Tool("Explicitly enqueue a headless batch or controlled benchmark using the same options as "
            "preview_study. Use a new batch_id or replay an identical request with its original ID.",
            obj(dict(**experiment,batch_id=ID),[*target,"batch_id"]),lab.execute,True),
        "batch_results":Tool("Page through saved task to gallery links for a batch or independent workspace.",
            obj(dict(batch_id=ID,workspace_id=ID,after=integer(0),limit=integer(1,100))),results),
        "trace_prompt":Tool("Match prompt terms in a live draft, independent workspace or gallery record.",
            obj(dict(client_id=ID,workspace_id=ID,name=TEXT)),trace),
        "compare_runs":Tool("Compare saved results by batch_id, workspace_id or names, grouping execution times by variant. "
            "Returns a local visual comparison path. Statistics cover the returned page.",
            obj(dict(names=dict(array(TEXT),minItems=1,maxItems=100),batch_id=ID,workspace_id=ID,after=integer(0),limit=integer(1,100))),
            lambda **kw:compare(gallery,db,**kw)),
        "performance":Tool("Read local RAM, GPU, measured timings and failure diagnostics on demand; no GPU job.",
            obj(dict(limit=integer(1,50))),lambda limit=12:report_status(db,generation.config,limit))
    }


def studio_tools(workspace, queue, generation, tags, gallery):
    def read(client_id=None):
        return public_workspace(workspace.read(client_id))

    def search_tags(q="", group="all", page=1, page_size=20, **filters):
        results = tags.query(group=group, q=q, page=page, page_size=page_size, **filters)
        return dict(scalars(results, ("page", "page_size", "total", "has_more")),
                    items=[workspace_card(item) for item in results["items"]])

    def search_gallery(q="", page=1, page_size=10, **filters):
        results = gallery.list_runs(query=q, page=page, page_size=page_size, **filters)
        return dict(scalars(results, ("page", "page_size", "total", "page_count")),
                    items=[result_summary(item) for item in results["items"]])

    def get_task(task_id, after=0, limit=10, include_parameters=False):
        detail = queue.inspect(task_id, after, limit=limit, include_prompt=True, include_parameters=include_parameters)
        detail.pop("error", None)
        detail["results"] = [result_summary(item) for item in detail["results"]]
        return detail

    def models():
        fields = generation.editor_defaults()
        return dict(loras=local_controls.available(), limits=fields["generation_limits"],
                    workflows=[scalars(item, ("id", "label")) for item in fields["workflows"]])

    def submit(batch_id, **body):
        receipt, created = workspace.batch(batch_id, body)
        return dict(receipt, created=created)

    return {
        **editor_tools(workspace),
        **lab_tools(workspace,queue,generation,gallery),
        "move_task": Tool("Move a pending task before or after another pending task without interrupting generation.",
                          obj(dict(task_id=ID, target_id=ID, position=choices(["before","after"])),
                              ["task_id","target_id","position"]), queue.move, writes=True),
        "list_facets": Tool("Get the web library's filter groups and values.", obj(dict(group=choices(["all",*GROUPS]))),
                            lambda group="all": tags.facets(group=group, sidebar=True)),
        "list_workspaces": Tool("List live Studio tabs and their revisions. No draft text.", obj({}), workspace.sessions),
        "get_workspace": Tool("Read a tab or the focused Studio draft, generation settings and last command ACK.",
                              obj(dict(client_id=ID)), read),
        "edit_workspace": Tool("Edit the specified draft through Studio. Use ids or words for add/set, ids for remove, "
                               "group for replace, counts for random, mix or pin for configure. Does not generate. "
                               "Check get_workspace.last_result against the returned id.", EDIT,
                               lambda **body: workspace.command(body), writes=True),
        "search_tags": Tool("Find local library cards by Chinese or English text. Return IDs for draft edits.",
                            obj(dict(**PAGE, group=choices(["all", *GROUPS]), source=TEXT, image=TEXT,
                                     sort=TEXT, filters=array(TEXT), seed=TEXT, liked_ids=array(TEXT))), search_tags),
        "list_models": Tool("List local compatible LoRAs, workflow IDs and parameter limits. No downloads.",
                            obj({}), models),
        "preview_batch": Tool("Preview final prompts with the current workflow, LoRAs and negative prompt. "
                              "Items replace draft tags. No submission, file write or GPU use.",
                              obj(dict(**TARGET, batch=BATCH), [*TARGET, "batch"]),
                              lambda **body: workspace.preview(**body, prepare_prompt=generation.prepare_prompt)),
        "submit_batch": Tool("Enqueue independent prompts using this tab's settings. Requires generation enabled. "
                             "Use a new 32-digit lowercase hex batch_id. Reuse that ID only for an identical retry.",
                             obj(dict(**TARGET, batch_id=ID, batch=BATCH), [*TARGET, "batch_id", "batch"]),
                             submit, writes=True),
        "get_batch": Tool("Read progress by batch ID, including after the tab closes.",
                          obj(dict(batch_id=ID), ["batch_id"]), lambda batch_id: workspace.batch(batch_id)[0]),
        "list_queue": Tool("List active and pending jobs, persistence, pause and restart readiness. Set "
                           "include_parameters to read all original inputs in the same snapshot.",
                           obj(dict(include_parameters=FLAG)), queue.status),
        "control_queue": Tool("Pause after the current job, resume, export a local backup, or prepare_restart "
                              "to stop admitting jobs and resume pending work on next launch. Wait for "
                              "ready_for_restart. Only after checking ComfyUI and the gallery, use task_id "
                              "to skip_unconfirmed or retry_unconfirmed, then resume explicitly.",
                              obj(dict(action=choices(QUEUE_ACTIONS), task_id=ID), ["action"]),
                              queue.control, writes=True),
        "get_task": Tool("Read progress and outputs. Set include_parameters to read the original queued inputs, "
                         "including tags, settings, random options and disabled LoRAs. Cleared after completion.",
                         obj(dict(task_id=ID, after=integer(0), limit=integer(1, 50), include_parameters=FLAG),
                             ["task_id"]), get_task),
        "cancel_task": Tool("Cancel only the specified Studio task. pending rejects a started job. "
                            "remaining skips subsequent images. all also stops current work for that task.",
                            obj(dict(task_id=ID, mode=choices(["pending", "remaining", "all"])),
                                ["task_id", "mode"]), queue.cancel, writes=True),
        "cancel_tasks": Tool("Cancel the specified pending IDs as one operation. Reject the whole selection "
                             "if a job has started. Include current_id only to also stop that exact running job.",
                             obj(dict(pending_ids=dict(array(ID), minItems=1, maxItems=100), current_id=ID),
                                 ["pending_ids"]), queue.cancel_many, writes=True),
        "search_gallery": Tool("Search local generated images separately from the tag library. Return metadata only.",
                               obj(dict(**PAGE, tags=array(TEXT), trash=FLAG, favorites=FLAG)), search_gallery),
    }
