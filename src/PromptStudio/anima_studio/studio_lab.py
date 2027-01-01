"""Independent submissions share the web queue, validation, and gallery, never a live tab's draft."""
from collections import Counter, defaultdict
from hashlib import sha256
import json
import math
from statistics import median
from urllib.parse import urlencode

from .local_controls import SETTING_BOUNDS
from .prompting import _conflict_key, _fields
from .tasks import StudioError


def words(text):
    return [s.strip() for _,s in _fields(text or "") if s.strip()]


def sources(state):
    parts=state.get("prompt_parts") or {}
    lookup=defaultdict(list)
    def add(text,origin):
        for word in words(text):
            origins=lookup[_conflict_key(word)]
            if origin not in origins:
                origins.append(origin)
    add(parts.get("raw_prefix",state.get("prefix")),"前缀")
    add(parts.get("extra_direction",state.get("extra")),"补充描述")
    for card in state.get("tags") or []:
        if isinstance(card,dict):
            name=card.get("name_zh") or card.get("name") or card.get("id")
            group=card.get("source_group") or card.get("type") or "标签"
            if not card.get("id") and group=="tag":
                origin="输入词条"
            else:
                origin=" · ".join(str(s) for s in (group,name,card.get("id")) if s)
            add(card.get("raw") or card.get("name"),origin)
    final=state.get("final_prompt",state.get("prompt",""))
    counts=Counter(_conflict_key(w) for w in words(final))
    result=[]
    for word in words(final):
        key=_conflict_key(word)
        result.append(dict(word=word,sources=lookup.get(key,["手写或未记录来源"]),occurrences=counts[key]))
    omitted=[dict(word=w,sources=lookup.get(_conflict_key(w),[]))
             for w in words(parts.get("positive_source")) if not counts[_conflict_key(w)]]
    return dict(items=result,omitted=omitted,
                evidence="按保存的标签、前缀及补充描述匹配。多个来源同时列出，旧记录可能缺少来源。")


def saved_sources(gallery,name):
    run=gallery.get_run(name)
    return sources({**run.get("metadata",{}),"final_prompt":run["final_prompt"]})


class Lab:
    def __init__(self, workspace, queue, generation):
        self.ws=workspace
        self.queue=queue
        self.db=queue.records
        self.generation=generation

    def save(self, *, name=None, workspace_id=None, revision=None, from_tab=None, changes=None):
        if bool(workspace_id)!=bool(revision) or (workspace_id and from_tab):
            raise ValueError("更新时指定工作区编号和版本。复制网页请新建工作区")
        if workspace_id:
            original=self.db.draft(workspace_id,revision)
            state=original["state"]
            if name is None:
                name=original["name"]
        elif from_tab:
            tab=self.ws.read(from_tab)
            if not tab["connected"] or tab["pending"]:
                raise ValueError("请等页面同步完成")
            src=tab["state"]
            state=dict(workflow=src["workflow"],settings={k:src["settings"].get(k) for k in (*SETTING_BOUNDS,"seed")},
                       negative=src.get("negative",""),loras=src.get("loras",[]),
                       prompt=src.get("prompt",""),prefix="")
        else:
            data=self.generation.editor_defaults()
            workflow=data["workflow"]["id"]
            state=dict(workflow=workflow,negative=data["negative_defaults"].get(workflow,""),
                       prompt="",prefix="",loras=[],settings=dict(image_width=data["image_size"]["width"],
                       image_height=data["image_size"]["height"],seed=None,**data["sampling"]))
        changes=dict(changes or {})
        for k in (*SETTING_BOUNDS,"seed"):
            if k in changes:
                state["settings"][k]=changes.pop(k)
        if changes.get("workflow",state["workflow"])!=state["workflow"]:
            state["loras"]=[]
            if "negative" not in changes:
                state["negative"]=self.generation.prompt_negative({},changes["workflow"]) or ""
        state.update(changes)
        # Validate against the real configured graph without writing or dispatching it.
        self.ws.prepare({"items":[{"prompt":state["prompt"] or "test"}]},state)
        return self.db.write(name or "",state,workspace_id,revision)

    def jobs(self, workspace_id, revision, batch=None, seeds=None, variants=None, sweep=None):
        state=self.db.draft(workspace_id,revision)["state"]
        if batch is not None and (seeds or variants or sweep):
            raise ValueError("独立提示词批次和对照实验请分开提交")
        if batch is None:
            if (variants or sweep) and not seeds:
                raise ValueError("对照实验请提供相同的一组 Seed")
            if variants and sweep:
                raise ValueError("请选择一种对照方式")
            if sweep:
                if state["workflow"]!="custom":
                    raise ValueError("测试 LoRA 请使用自定义工作流")
                variants=[]
                for weight in sweep["weights"]:
                    stack=[dict(l) for l in state["loras"]]
                    layer=next((l for l in stack if l["name"]==sweep["name"]),None)
                    if layer is None:
                        layer={"name":sweep["name"]}
                        stack.append(layer)
                    layer.update(enabled=True,strength_model=weight)
                    variants.append(dict(name="LoRA × "+str(weight),loras=stack))
            variants=variants or [{"name":"基准"}]
            samples=seeds or [state["settings"]["seed"]]
            if len(set(v["name"] for v in variants))!=len(variants):
                raise ValueError("每个方案请使用不同名称")
            if len(samples)*len(variants)>100:
                raise ValueError("一次对照最多 100 张")
            batch={"items":[dict({"prompt":state["prompt"],**v},seed=seed)
                            for seed in samples for v in variants]}
        if len(batch["items"])>100:
            raise ValueError("独立工作区单批最多 100 个任务")
        return self.ws.prepare(batch,state)

    def execute(self, workspace_id, revision, *, batch_id=None, **spec):
        key=sha256(json.dumps([workspace_id,revision,spec],sort_keys=True,allow_nan=False).encode()).digest()
        if batch_id:
            old,_=self.queue.batch(batch_id,key)
            if old:
                return dict(old,created=False)
        jobs=self.jobs(workspace_id,revision,**spec)
        if not batch_id:
            rows=[]
            for name,p in jobs:
                rows.append(dict(name=name,**{k:p[k] for k in (*SETTING_BOUNDS,"workflow_id","seed","count",
                                "loras","negative_prompt")},final_prompt=self.generation.prepare_prompt(p)["final_prompt"]))
            return dict(items=rows,image_count=sum(r["count"] for r in rows),submitted=False)
        with self.db.lock:
            self.db.draft(workspace_id,revision)
            receipt,created=self.queue.batch(batch_id,key,jobs,scope="lab:"+workspace_id)
            return dict(receipt,created=created)


def compare(gallery,db,*,names=None,batch_id=None,workspace_id=None,after=0,limit=40):
    if sum(map(bool,(names,batch_id,workspace_id)))!=1:
        raise ValueError("请选择一个批次、一个独立工作区或指定作品")
    if names and (len(names)>100 or after):
        raise ValueError("一次最多比较 100 件作品")
    if batch_id or workspace_id:
        scope=None
        if workspace_id:
            db.draft(workspace_id)
            scope="lab:"+workspace_id
        page=db.feed(scope=scope,batch=batch_id,after=after,limit=limit)
        rows=page["items"]
    else:
        rows=[{"name":name} for name in names]
        page=dict(more=False,after=0)
    result=[]
    groups=defaultdict(list)
    missing=[]
    bases={}
    for row in rows:
        try:
            run=gallery.get_run(row["name"])
        except (OSError,ValueError):
            missing.append(row["name"])
            continue
        if names:
            row.update(db.by_name(row["name"]))
        meta=run.get("metadata",{})
        wf=run.get("workflow",{})
        prompt=run.get("final_prompt","")
        settings=dict(seed=str(wf.get("seed") or "") if wf.get("seed")!=0 else "0",
                      workflow=wf.get("id"),negative=wf.get("negative_prompt"),
                      loras=[{k:l.get(k) for k in ("name","enabled","strength_model")} for l in wf.get("loras") or []],
                      **{k:run.get("image_size",{}).get(k) for k in ("width","height")},
                      **{k:run.get("sampling",{}).get(k) for k in ("steps","cfg")})
        current=words(prompt)
        group=(row.get("batch_id"),settings["seed"]) if not names else "selection"
        first,tokens,reference=bases.setdefault(group,(settings,current,row["name"]))
        plus=list((Counter(current)-Counter(tokens)).elements())
        minus=list((Counter(tokens)-Counter(current)).elements())
        diff=dict(reference=reference,changed=[k for k in settings if settings[k]!=first[k]],added=plus,removed=minus,
                  reordered=current!=tokens and not plus and not minus)
        timing=row.get("timing") or meta.get("comfyui",{}).get("timing",{})
        seconds=timing.get("execution_s")
        label=row.get("label") or "默认"
        # Cached results should not make a benchmark look faster.
        if isinstance(seconds,(int,float)) and seconds>0 and not row.get("reused") and not row.get("saving_only") and not timing.get("cached_sampler"):
            groups[label].append(seconds)
        result.append(dict(name=row["name"],label=label,task_id=row.get("task_id"),batch_id=row.get("batch_id"),settings=settings,
                           prompt=prompt,diff=diff,timing=timing,reused=bool(row.get("reused")),
                           images=[i["asset_path"] for i in run.get("images",[]) if i.get("asset_path")]))
    timings={label:dict(n=len(vals),median_s=round(median(vals),3),
                        p95_s=sorted(vals)[math.ceil(.95*len(vals))-1]) for label,vals in groups.items()}
    query=urlencode({"batch":batch_id} if batch_id else {"workspace":workspace_id} if workspace_id else {"name":names},doseq=True)
    if workspace_id and len({r["batch_id"] for r in result})>1:
        timings={}  # Variant names across separate experiments may have different meanings.
    return dict(items=result,missing=missing,more=page["more"],after=page["after"],timings=timings,
                compare_path="/compare?"+query)
