"""Read local Anima Tools libraries without executing JavaScript or fetching media."""
from functools import lru_cache
import json
import os
import re
from pathlib import Path

from . import local_controls
from .prompting import _conflict_key, _fields

SOURCES = {
    "qianteng": "千藤的衣柜",
    "raven": "渡鸦的构图鉴",
    "composition_style": "凉夏之夜的构图风格",
}


def _rows(source, tools, user=None):
    if source not in SOURCES:
        return []
    text = (tools / "js" / f"{source}_data.js").read_text("utf-8-sig")
    # Tools emits a constant containing a JSON array followed by export statements.
    rows, _ = json.JSONDecoder().raw_decode(text, text.index("["))
    return rows


# A single pattern for the whole library. Compiling a different expression
# per filename made the first cache lookup redo thousands of compilations.
_ASSET_URL = re.compile(
    r"https://(?:cdn|fastly)\.jsdelivr\.net/gh/nregret/AnimaTags-DB@[0-9a-f]{40}/images/"
    r"([a-zA-Z0-9_-]+)/([a-zA-Z0-9_-]+)\.webp"
)


def _asset(source, row):
    if source not in SOURCES:
        return ""
    uid = row.get("id")
    src = row.get("preview")
    match = _ASSET_URL.fullmatch(src) if isinstance(src, str) else None
    if not match or match.groups() != (source, uid):
        return ""
    return src.replace("://cdn.jsdelivr.net/", "://fastly.jsdelivr.net/")


@lru_cache(maxsize=6)
def _preview_index(source, tools, modified):
    return {r["id"]: url for r in _rows(source, tools, None)
            if isinstance(r, dict) and (url := _asset(source, r))}


def preview_key(source, uid, tools=None):
    if source not in SOURCES:
        return ""
    tools = tools or local_controls.TOOLS
    try:
        stamp = (tools / "js" / f"{source}_data.js").stat().st_mtime_ns
        return _preview_index(source, tools, stamp).get(uid, "")
    except (OSError, ValueError, TypeError):
        return ""


_HAN = re.compile(r"[\u3400-\u9fff]")


def _localize(items, common):
    """Keep each original prompt and its exact weighted/escaped tokens intact."""
    data = json.loads(Path(__file__).with_name("tools_zh.json").read_bytes())
    terms, aliases = data["terms"], data["aliases"]
    parsed = []
    variants = {}
    for item in items:
        parts = [(s.strip(), _conflict_key(s)) for _, s in _fields(item["raw"]) if s.strip()]
        parsed.append(parts)
        # Several public entries may name the same word differently. Never use
        # a private preset title to translate or index another person's card.
        if item["source"] == "raven" and len(parts) == 1 and _HAN.search(item["name"]):
            variants.setdefault(parts[0][1], {}).setdefault(item["name"], None)
    for item, parts in zip(items, parsed):
        words = {}
        search = set()
        for raw, key in parts:
            names = variants.get(key, {})
            own = item["name"] if len(parts) == 1 and item["source"] == "raven" and _HAN.search(item["name"]) else ""
            candidates = (terms.get(key), own, common.get(key), *names)
            zh = next((v for v in candidates if v and _HAN.search(v)), "")
            if zh:
                words[raw] = zh
            search.update(v for v in candidates if v and v != zh)
            search.update(aliases.get(key, ()))
        item["tooltip_zh"] = words
        if search:
            item["search_aliases"] = sorted(search)
        if item["id"] in data["titles"]:
            item["name_zh"] = data["titles"][item["id"]]
        elif len(parts) == 1 and item["source"] != "my_tags" and not _HAN.search(item["name"]) and words:
            item["name_zh"] = words[parts[0][0]]


def _entries(rows, key):
    """Share the card format while keeping personal presets out of the community index."""
    seen = set()
    personal = key == "my_tags"
    for row in rows:
        if not isinstance(row, dict):
            continue
        uid, name, tags = (row.get(field) for field in ("id", "name", "tags"))
        if not all(isinstance(v, str) and v.strip() for v in (uid, name, tags)) or uid in seen:
            continue
        seen.add(uid)
        path = row.get("path" if personal else "categories")
        categories = [s.strip() for s in path if isinstance(s, str) and s.strip()] if isinstance(path, list) else []
        note = "" if personal else row.get("note")
        item = dict(id=f"tools-{key}-{uid}", source=key, name=name.strip(), raw=tags.strip(),
                    category=" / ".join(categories), note=note if isinstance(note, str) else "")
        if not personal and _asset(key, row):
            item["preview"] = f"/api/tools-preview/{key}/{uid}.webp"
        yield item


def read_my_tags(labels=None):
    """Read the current ComfyUI user library on demand, without creating any files."""
    user = Path(os.getenv("ANIMA_TOOLS_USER_DIR") or local_controls.ROOT / "Runtime/User")
    path = user / "anima_tools_my_tags" / "my_tags.json"
    try:
        data = json.loads(path.read_bytes())
    except FileNotFoundError:
        return {"items": []}
    if not isinstance(data, dict) or not isinstance(data.get("items", []), list):
        raise ValueError("Invalid personal library")
    items = list(_entries(data.get("items", []), "my_tags"))
    if items:
        _localize(items, labels or {})
    return {"items": items}


def read_library(tools=None, user=None, labels=None):
    # Older maintenance scripts pass user. This index only contains bundled libraries.
    if os.getenv("ANIMA_ENABLE_LOCAL_LIBRARIES") != "1":
        return dict(items=[], sources=[], missing=[])
    tools = tools or local_controls.TOOLS
    items, sources, missing = [], [], []
    for key, label in SOURCES.items():
        start = len(items)
        try:
            rows = _rows(key, tools)
            if not isinstance(rows, list):
                raise ValueError("Expected an array")
        except (OSError, ValueError):
            missing.append(label)
            rows = []
        items.extend(_entries(rows, key))
        sources.append(dict(value=key, label=label, count=len(items) - start))
    if labels is None:
        from .prompt_labels import build_labels
        path = local_controls.ROOT / "Datasets/catalog-zh.json"
        labels = build_labels(json.loads(path.read_bytes()).get("terms", {}), []) if path.is_file() else {}
    _localize(items, labels)
    return dict(items=items, sources=sources, missing=missing)
