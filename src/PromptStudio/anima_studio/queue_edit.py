"""Edit a private copy of one queued request. No rendering, graph writes or dispatch."""
from copy import deepcopy
import math

from .local_controls import MAX_LORA_WEIGHT, SETTING_BOUNDS, normalize_setting, seed_text
from .prompting import _fields
from .queue_store import encode_payload
from .smart_random import MAXIMUM, join_preview_fields, preview_fields, preview_removals


COMMON = {"count", "workflow_id", "seed", "loras", "negative_prompt", "submit_to_comfyui",
          "raw_prefix", "extra_direction", *SETTING_BOUNDS}
MIX = {"base_prompt", "random_extra", "random_limit", "clothing_parts", "action_parts",
       "outfit", "random_queries", "random_filters", *(g + "_count" for g in MAXIMUM)}
TEXT = {"raw_prefix", "extra_direction", "base_prompt", "random_extra", "final_prompt"}


def stack(items):
    if not isinstance(items, list):
        raise ValueError("LoRA 列表无效")
    seen = set()
    for item in items:
        if not isinstance(item, dict) or item.keys() - {"name", "enabled", "strength_model"}:
            raise ValueError("LoRA 参数无效")
        name = item.get("name")
        weight = item.get("strength_model", 1)
        if not isinstance(name, str) or not name.strip() or name in seen:
            raise ValueError("LoRA 名称为空或重复")
        if (type(item.get("enabled", True)) is not bool or type(weight) not in (int, float)
                or abs(weight) > MAX_LORA_WEIGHT or not math.isfinite(weight)):
            raise ValueError("LoRA 开关或权重无效")
        seen.add(name)
    return items


def retag(payload, source, key):
    # Preserve intact cards, translations and explicit selections. Do not
    # attribute deleted words to the saved image or turn a prefix into a pick.
    def words(text):
        return [part.strip() for _, part in _fields(text or "") if part.strip()]

    fields = words(source)
    present = set(fields)
    claimed = set(words(payload.get("raw_prefix")) + words(payload.get("extra_direction")))
    kept = []
    for tag in payload.get(key) or []:
        parts = words(tag.get("raw") or tag.get("name"))
        if parts and present.issuperset(parts):
            kept.append(tag)
            claimed.update(parts)
    for word in fields:
        if word not in claimed:
            artist = word.startswith("@")
            kept.append(dict(raw=word, name=word[1:] if artist else word, type="artist" if artist else "tag"))
            claimed.add(word)
    payload[key] = kept


def remove_trial_words(payload, indices):
    """Map this edit's visible positions back to the first, reproducible draw."""
    preview = payload.get("queue_preview")
    edit = payload.get("random_preview_edit")
    if not payload.get("random_plan_seed") or not isinstance(preview, str) or not preview:
        raise ValueError("没有可修改的首张试搭")
    if edit is not None and (not isinstance(edit, dict) or not isinstance(edit.get("original"), str)):
        raise ValueError("首张试搭记录无效")
    original = preview if edit is None else edit["original"]
    fields = list(preview_fields(original))
    removed = set() if edit is None else preview_removals(edit.get("removed"), len(fields))
    visible = [i for i in range(len(fields)) if i not in removed]
    if edit is not None and join_preview_fields(fields[i] for i in visible) != preview.strip():
        raise ValueError("首张试搭已变化，请重新打开任务")
    removed.update(visible[i] for i in preview_removals(indices, len(visible)))
    payload["random_preview_edit"] = dict(original=original, removed=sorted(removed))
    payload["queue_preview"] = join_preview_fields(f for i, f in enumerate(fields) if i not in removed)


def edited_payload(kind, original, changes):
    random = kind == "random"
    allowed = COMMON | (MIX | {"preview_remove"} if random else {"final_prompt"})
    if not isinstance(changes, dict) or not changes or changes.keys() - allowed:
        raise ValueError("请只修改这项任务的生成参数")
    payload = deepcopy(original)
    for key, value in changes.items():
        if key == "preview_remove":
            continue
        if key in SETTING_BOUNDS:
            value = normalize_setting(key, value, allow_text=False)
        elif key == "seed":
            value = None if value is None else seed_text(value)
        elif key == "submit_to_comfyui" and type(value) is not bool:
            raise ValueError("提交选项无效")
        elif key == "workflow_id" and (not isinstance(value, str) or not value.strip()):
            raise ValueError("请选择工作流")
        elif key == "loras":
            value = stack(value)
        elif key == "negative_prompt" and value is None:
            payload.pop(key, None)  # Inherit the workflow. An explicit empty string is different.
            continue
        elif key in TEXT | {"negative_prompt"} and not isinstance(value, str):
            raise ValueError("提示词须为文本")
        elif key in ("random_queries", "random_filters"):
            if not isinstance(value, dict) or value.keys() - MAXIMUM.keys():
                raise ValueError("随机筛选分组无效")
            for item in value.values():
                if key == "random_queries" and not isinstance(item, str):
                    raise ValueError("随机搜索词无效")
                if key == "random_filters" and (not isinstance(item, list) or not all(isinstance(s, str) for s in item)):
                    raise ValueError("随机筛选条件无效")
        payload[key] = value

    if "workflow_id" in changes and payload.get("workflow_id") != original.get("workflow_id") and "loras" not in changes:
        payload["loras"] = []
    if "final_prompt" in changes:
        payload.pop("positive_source", None)
        retag(payload, payload["final_prompt"], "tags")
    if random:
        if "base_prompt" in changes:
            retag(payload, payload["base_prompt"], "base_tags")
        if changes.keys() & (MIX | {"raw_prefix", "extra_direction", "workflow_id", "negative_prompt"}):
            if "preview_remove" in changes:
                raise ValueError("搭配条件已变化，首张将重新抽取")
            # A preview deletion is indexed into the original draw and is
            # invalid after the inputs to that draw change.
            for key in ("random_preview_edit", "random_plan_seed", "queue_preview"):
                payload.pop(key, None)
        elif "preview_remove" in changes:
            remove_trial_words(payload, changes["preview_remove"])
        if "outfit" in changes and (not isinstance(payload["outfit"], dict)
                                    or payload["outfit"].keys() - {"style", "legs", "feet"}):
            raise ValueError("穿搭选项无效")
    encode_payload(payload)
    return payload
