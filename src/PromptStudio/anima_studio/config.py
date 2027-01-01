"""Local Studio settings and compatibility with saved single-workflow setups."""

import json
import re
from copy import deepcopy
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def project_path(value):
    # Joining an absolute Path automatically discards the application root.
    return ROOT / Path(value)


def workflow_binding(node_id, input_name):
    return ".".join((str(node_id), "inputs", str(input_name)))


def _defaults():
    controls = {"width": 1024, "height": 1536, "steps": 10, "cfg": 1}
    sockets = {"prompt": (11, "text"), "width": (12, "width"), "height": (12, "height"),
               "seed": (24, "seed"), "steps": (24, "steps"), "cfg": (24, "cfg")}
    standard = dict(
        source="workflows/Anima8.json",
        output="workflows/Anima8.generated.json",
        defaults=controls,
        input_bindings={key: workflow_binding(*route) for key, route in sockets.items()},
    )
    descriptions = dict(
        width="Output width in pixels.", height="Output height in pixels.",
        steps="Number of sampling steps.", cfg="Guidance strength.",
        seed="A blank binding preserves the seed saved in the graph.",
        prompt="Input receiving the positive text for this run.",
    )
    return {
        "server": dict(host="127.0.0.1", port=7862),
        "comfyui": dict(base_url="http://127.0.0.1:8188", client_id="anima-ui",
                        timeout_seconds=300, poll_interval_seconds=1),
        "llm": dict(base_url="", model="", api_key="", timeout_seconds=60),
        "workflow": dict(
            standard, default="anima8", input_binding_descriptions=descriptions,
            options=[dict(deepcopy(standard), id="anima8", label="Anima8")],
        ),
        "data": dict(tag_dir="data/anima_tools", generated_dir="data/generated",
                     image_cache_dir="data/image_cache", tag_file="data/tags.json",
                     manifest_file="data/source_manifest.json"),
        "image_cache": dict(timeout_seconds=45),
        "raw_prompt": dict(default_prefix="masterpiece, best quality, score_9, score_8, highres, 2025, newest, safe,"),
    }


DEFAULT_CONFIG = _defaults()


def deep_merge(base, override):
    merged = deepcopy(base)
    for key, patch in override.items():
        previous = merged.get(key)
        if isinstance(previous, dict) and isinstance(patch, dict):
            merged[key] = deep_merge(previous, patch)
        else:
            merged[key] = deepcopy(patch)
    return merged


def load_config(path=None):
    path = project_path(path or "config.json")
    if not path.is_file():
        return deepcopy(DEFAULT_CONFIG)
    loaded = json.loads(path.read_bytes())
    if not isinstance(loaded, dict):
        raise ValueError("配置文件顶层必须是 JSON 对象")
    merged = deep_merge(DEFAULT_CONFIG, loaded)
    return normalize_config(merged, loaded)


def normalize_config(config, loaded):
    settings = config.setdefault("workflow", {})
    changes = (loaded or {}).get("workflow") or {}
    normalize_workflow_entry(settings, changes)
    entries = changes.get("options")
    options = []
    if isinstance(entries, list):
        for index, entry in enumerate(entries):
            if isinstance(entry, dict):
                options.append(normalize_workflow_option(settings, entry, index))
    if not options:
        # The original format placed one graph directly in the workflow section.
        legacy = {key: value for key, value in settings.items()
                  if key not in ("options", "default", "input_binding_descriptions")}
        options.append(normalize_workflow_option(settings, legacy, 0, legacy=True))
    settings["options"] = options
    preferred = slugify(settings.get("default"))
    settings["default"] = next((entry["id"] for entry in options if entry["id"] == preferred), options[0]["id"])
    return config


def normalize_workflow_entry(workflow, loaded_workflow):
    bindings = workflow.setdefault("input_bindings", {})
    supplied = loaded_workflow.get("input_bindings") or {}
    for field, path in legacy_workflow_bindings(loaded_workflow).items():
        if field not in supplied:
            bindings[field] = path
    defaults = workflow.setdefault("defaults", {})
    for field in ("width", "height"):
        legacy = "default_" + field
        if legacy in loaded_workflow and field not in (loaded_workflow.get("defaults") or {}):
            defaults[field] = loaded_workflow[legacy]
    return workflow


def normalize_workflow_option(root_workflow, option, index, legacy=False):
    source = option.get("source") or root_workflow.get("source") or DEFAULT_CONFIG["workflow"]["source"]
    stem = Path(source).stem
    output = root_workflow.get("output") if legacy else None
    inherited = {key: root_workflow.get(key, {}) for key in ("input_bindings", "defaults")}
    result = deep_merge(inherited, option)
    result.update(
        id=slugify(option.get("id") or stem) or f"workflow-{index + 1}",
        label=str(option.get("label") or stem or f"Workflow {index + 1}"),
        source=source,
        output=option.get("output") or output or default_workflow_output(source),
    )
    return normalize_workflow_entry(result, option)


def default_workflow_output(source):
    graph = Path(source)
    suffix = ".generated" + (graph.suffix or ".json")
    return graph.with_suffix(suffix).as_posix()


def slugify(value):
    key = re.sub("[^a-z0-9_-]+", "-", str(value or "").lower())
    return key.strip("-")[:80]


def workflow_options(config):
    root = config.get("workflow", {})
    return root.get("options") or [root]


def workflow_option_by_id(config, workflow_id=None):
    entries = workflow_options(config)
    key = str(workflow_id or config.get("workflow", {}).get("default") or "").strip()
    if not key:
        return entries[0]
    candidates = {key, slugify(key)}
    for entry in entries:
        if str(entry.get("id")) in candidates:
            return entry
    raise ValueError(f"Workflow '{key}' is not configured.")


def workflow_option_payload(option):
    result = {k: option.get(k, "") for k in ("id", "source", "output")}
    result["label"] = option.get("label") or result["id"]
    defaults = option.get("defaults") or {}
    result["defaults"] = {k: defaults.get(k) for k in ("width", "height", "steps", "cfg")}
    return result


def workflow_option_payloads(config):
    return list(map(workflow_option_payload, workflow_options(config)))


def legacy_workflow_bindings(workflow):
    ports = (
        ("prompt", "prompt", "text"),
        ("seed", "seed", "seed"),
        ("size", "width", "width"),
        ("size", "height", "height"),
    )
    mapped = {}
    for origin, field, socket in ports:
        key = origin + "_node_id"
        node = workflow.get(key)
        if node:
            target = workflow.get(field + "_input_name", socket)
            mapped[field] = workflow_binding(node, target)
        elif field == "seed" and key in workflow:
            mapped[field] = ""
    return mapped
