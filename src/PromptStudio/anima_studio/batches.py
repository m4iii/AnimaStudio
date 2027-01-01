"""Compile independent prompts against one Studio workspace snapshot."""
import json

from .local_controls import SETTING_BOUNDS, bind_loras, normalize_setting, seed_text
from .prompting import _fields, effective_prompt


def batch_payloads(spec, state):
    """Keep draft tags out of independent prompts, including when the prefix is empty."""
    if not isinstance(spec, dict) or spec.keys() - {"items", "prefix", "negative_prompt", "count"}:
        raise ValueError("批量参数仅支持 items、prefix、negative_prompt、count")
    items = spec.get("items")
    if not isinstance(items, list) or not items:
        raise ValueError("items 必须是非空数组")
    prefix = spec.get("prefix", state.get("prefix"))
    negative = spec.get("negative_prompt", state.get("negative"))
    if not isinstance(prefix, str) or not isinstance(negative, str):
        raise ValueError("前缀与负向提示词必须是字符串")
    prefix = prefix.strip(" ,\n\r\t")
    settings, workflow, loras = state.get("settings"), state.get("workflow"), state.get("loras")
    if not isinstance(settings, dict) or not isinstance(workflow, str) or not workflow.strip():
        raise ValueError("缺少工作流或生成参数")
    if not isinstance(loras, list) or any(not isinstance(entry, dict) or
            entry.keys() - {"name", "enabled", "strength_model"} for entry in loras):
        raise ValueError("LoRA 列表无效")
    common = {k: normalize_setting(k, settings.get(k), allow_text=False) for k in SETTING_BOUNDS}
    common.update(kind="generate", submit_to_comfyui=True, use_llm=False,
                  workflow_id=workflow, loras=loras,
                  raw_prefix=prefix, negative_prompt=negative, prompt_mode="raw")
    jobs = []
    for n, item in enumerate(items, 1):
        if not isinstance(item, dict) or item.keys() - {"name", "prompt", "seed", "count",
                "workflow_id", "loras", "negative_prompt", "prefix", *SETTING_BOUNDS}:
            raise ValueError(f"第 {n} 项包含未知字段")
        local = common.copy()
        for key in SETTING_BOUNDS:
            if key in item:
                local[key] = normalize_setting(key, item[key], allow_text=False)
        mode = item.get("workflow_id", workflow)
        stack = item.get("loras", loras if mode == workflow else [])
        if (not isinstance(mode, str) or not mode.strip() or not isinstance(stack, list) or
                any(not isinstance(entry, dict) or entry.keys() - {"name", "enabled", "strength_model"}
                    for entry in stack)):
            raise ValueError(f"第 {n} 项的工作流或 LoRA 无效")
        head, neg = item.get("prefix", prefix), item.get("negative_prompt", negative)
        if not isinstance(head, str) or not isinstance(neg, str):
            raise ValueError(f"第 {n} 项需要字符串前缀与负向提示词")
        local.update(workflow_id=mode, loras=stack, raw_prefix=head.strip(" ,\n\r\t"), negative_prompt=neg)
        count = item.get("count", spec.get("count", 1))
        if type(count) is not int or count < 1:
            raise ValueError(f"第 {n} 项的 count 必须是正整数")
        name, prompt = item.get("name", str(n)), item.get("prompt")
        if not isinstance(name, str) or not name.strip() or not isinstance(prompt, str) or not prompt.strip(" ,\n\r\t"):
            raise ValueError(f"第 {n} 项需要有效名称和非空提示词")
        if not any(word.strip() for _, word in _fields(effective_prompt(prompt, neg))):
            raise ValueError(f"第 {n} 项没有有效提示词，请检查负向词")
        # The gallery uses these chips for display. Do not rebuild weighted text from them.
        tags = [dict(raw=word.strip(), name=word.strip(), type="tag")
                for _, word in _fields(prompt) if word.strip()]
        positive = ", ".join(filter(None, (local["raw_prefix"], prompt.strip())))
        seed = item.get("seed", settings.get("seed"))
        jobs.append((name, dict(local, count=count, tags=tags, final_prompt=positive,
                                seed=None if seed is None else seed_text(seed))))
    return jobs


def check_workflow(config, payload):
    """Validate shared controls once on a private graph without writing a workflow."""
    from .config import project_path, workflow_option_by_id

    option = workflow_option_by_id(config, payload["workflow_id"])
    try:
        source = project_path(option.get("source", "workflows/Anima8.json"))
        graph = json.loads(source.read_bytes())
        bind_loras(graph, option["id"], payload["loras"])
    except (OSError, KeyError, TypeError, AttributeError, json.JSONDecodeError) as exc:
        raise ValueError("无法读取工作流或 LoRA 配置，整批未提交") from exc
