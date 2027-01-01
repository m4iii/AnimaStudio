"""Filter and ordering descriptions shared by the catalog and sidebar."""

from collections import Counter
import re
import unicodedata


# The first ID for a field is its initial direction. Keep the existing API
# IDs so bookmarked filters and older Studio pages can still use them.
SORT_FIELDS = {
    "works": (("works-desc", "作品数从多到少"), ("works-asc", "作品数从少到多")),
    "rating": (("rating-desc", "评分从高到低"), ("rating-asc", "评分从低到高")),
    "name": (("name-asc", "名称 A–Z"), ("name-desc", "名称 Z–A")),
    "favorite": (("favorite-desc", "收藏优先"), ("favorite-asc", "未收藏优先")),
    "id": (("id-desc", "收录从新到旧"), ("id-asc", "收录从旧到新")),
    "random": (("random", "随机浏览"),),
    "catalog": (("catalog", "按分类"),),
}
SORT_DEFINITIONS = {
    "artist": ("works", "rating", "name", "favorite", "random"),
    "character": ("catalog", "works", "name", "favorite", "random"),
    "all": ("catalog", "name", "favorite", "random"),
    **{group: ("catalog", "id", "name", "favorite", "random") for group in ("clothing", "scene", "action")},
}


FACET_DEFINITIONS = {
    "artist": [
        {"id": "render", "label": "画面表现"},
        {"id": "color", "label": "色彩饱和度"},
        {"id": "light", "label": "明暗"},
        {"id": "contrast", "label": "对比度"},
        {"id": "detail", "label": "细节密度"},
        {"id": "temperature", "label": "冷暖倾向"},
        {"id": "genre", "label": "风格与形式"},
        {"id": "medium", "label": "绘画媒材"},
        {"id": "technique", "label": "表现技法"},
    ],
    "character": [
        {"id": "gender", "label": "Gender", "searchable": True, "limit": None},
        {"id": "hair", "label": "Hair", "searchable": True, "limit": None},
        {"id": "eye", "label": "Eyes", "searchable": True, "limit": None},
        {"id": "series", "label": "Series", "searchable": True, "limit": None},
    ],
    "clothing": [
        {"id": "category", "label": "Category", "searchable": True, "limit": None},
        {"id": "trait", "label": "Trait", "searchable": True, "limit": None},
    ],
    "scene": [
        {"id": "category", "label": "Category", "searchable": True, "limit": None},
        {"id": "trait", "label": "Trait", "searchable": True, "limit": None},
    ],
    "action": [
        dict(id="category", label="Category", searchable=False, limit=60),
        {"id": "trait", "label": "Trait", "searchable": True, "limit": None},
    ],
}

VALUE_LABELS = {
    "gender": {"1boy": "Male", "1girl": "Female", "1other": "Ambiguous", "no humans": "Non-Human"}
}


def facet_definitions(group):
    return [field.copy() for field in FACET_DEFINITIONS.get(group, ())]


def sort_options(group):
    return [{"id": key, "label": label, "field": field}
            for field in SORT_DEFINITIONS.get(group, ()) for key, label in SORT_FIELDS[field]]


def default_sort(group):
    fields = SORT_DEFINITIONS.get(group)
    return SORT_FIELDS[fields[0]][0][0] if fields else ""


def is_sortable_group(group):
    return group in SORT_DEFINITIONS


def parse_filter_params(values):
    selected = {}
    for entry in values or ():
        key, _, value = str(entry).partition(":")
        key, value = key.strip(), value.strip()
        if key and value:
            selected.setdefault(key, set()).add(value)
    return selected


def tag_filter_values(tag, facet):
    raw = (tag.get("filter_values") or {}).get(facet)
    if not raw:
        return []
    values = [raw] if isinstance(raw, str) else raw
    return [str(v).strip() for v in values if v is not None and str(v).strip()]


def label_for_value(facet, value, translations=None):
    value = str(value)
    zh = (translations or {}).get(facet, {}).get(value)
    if isinstance(zh, dict):
        return f"{zh['en']} · {zh['zh']}"
    if zh:
        return f"{value} · {zh}"
    if facet in {"genre", "medium", "technique", "category", "render"}:
        return value
    labels = VALUE_LABELS.get(facet, {})
    return labels.get(value) or value.replace("_", " ").title()


def facet_search_text(value):
    return re.sub(r"[\s_./·:()!-]+", "", unicodedata.normalize("NFKC", value).casefold())


def facet_payload(items, group, facet=None, query="", translations=None):
    definitions = [d for d in facet_definitions(group) if not facet or d["id"] == facet]
    query = facet_search_text(query or "")
    payload = []
    for definition in definitions:
        facet_id = definition["id"]
        counts = Counter(v for tag in items for v in tag_filter_values(tag, facet_id))
        # Keep "male" out of "female" and "lace" out of "necklace". Longer
        # work titles can still share a prefix in the series list.
        exact = set()
        if query and (facet_id=="gender" or (group=="clothing" and facet_id=="trait")):
            for value, spec in (translations or {}).get(facet_id, {}).items():
                if isinstance(spec, dict) and any(query == facet_search_text(word)
                        for word in (value, spec["en"], spec["zh"], *spec.get("search", []))):
                    exact.add(value)
        values = []
        for value, count in counts.items():
            if exact and value not in exact:
                continue
            label = label_for_value(facet_id, value, translations)
            spec = (translations or {}).get(facet_id, {}).get(value)
            aliases = spec["aliases"] if isinstance(spec, dict) else []
            search = spec.get("search", []) if isinstance(spec, dict) else []
            if query and not any(query in facet_search_text(s) for s in (value, label, *aliases, *search)):
                continue
            option = {"value": value, "label": label, "count": count}
            if aliases:
                option["aliases"] = aliases
            if search:
                option["search"] = search
            values.append(option)
        values.sort(key=lambda option: (-option["count"], option["label"].lower()))
        limit = definition.get("limit", 40)
        payload.append(dict(definition, values=values[:limit], total=len(values)))
    return payload
