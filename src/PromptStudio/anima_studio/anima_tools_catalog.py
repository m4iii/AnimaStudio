"""Translate the six local JSON files into stable Studio card records."""

from hashlib import sha1
import re
from urllib.parse import quote

SOURCE_GROUPS = "artist character clothing scene action".split()
GROUPS = ["all"] + SOURCE_GROUPS
GROUP_LABELS = {key: key.capitalize() for key in GROUPS}
SOURCE_FILES = {key: key + ".json" for key in (*SOURCE_GROUPS, "character_official")}

SOURCE_REPO_NAME = "Comfyui-Anima-Tools"
ARTIST_ASSET_BASE = "https://raw.githubusercontent.com/nregret/AnimaTags-DB/1c4bf5bde9acba5b54396f0bdc9807f09b68bf9c/images/artist"
CHARACTER_THUMB_BASE = "https://blobs.animadex.net/Outputs/thumbs"


def adapt_split_sources(sources):
    cards = []
    triggers = sources.get("character_official")
    for kind in SOURCE_GROUPS:
        for row in sources.get(kind) or ():
            card = adapt_row(kind, row, triggers)
            if card is not None:
                cards.append(card)
    return cards


def adapt_row(group, row, official=None):
    if not isinstance(row, dict):
        return None
    if group == "character":
        return adapt_character(row, official or {})
    if group == "artist":
        return adapt_artist(row)
    if group in SOURCE_GROUPS:
        return adapt_prompt_item(group, row)
    return None


def _identity(kind, source_id, original_name, filename):
    # Persisted favorites and the preview index refer to these exact IDs.
    return dict(
        id=tag_id(kind, source_id, original_name),
        type=kind,
        source_group=kind,
        source=SOURCE_REPO_NAME,
        source_file=filename,
        source_id=source_id,
    )


def adapt_artist(row):
    name = clean_text(row.get("name"))
    if not name:
        return None
    source_id = clean_text(row.get("id"))
    if not source_id:
        source_id = stable_hash(name)[:16]
    # Preserve stable IDs from the original dataset. Only the encoded tag needs
    # literal parentheses. ComfyUI treats unescaped parentheses as weights.
    display = clean_artist_name(name)
    raw = "@" + display.replace("(", r"\(").replace(")", r"\)")
    return {
        **_identity("artist", source_id, name, "js/data.js"),
        "name": display,
        "raw": raw,
        "aliases": ["@" + display] if display != raw[1:] else [],
        "keywords": ["artist"],
        "tooltip_tags": [raw],
        "image": f"{ARTIST_ASSET_BASE}/{source_id}-p1.webp",
        "image_p2": f"{ARTIST_ASSET_BASE}/{source_id}-p2.webp",
        "filter_values": {},
        "uniqueness_score": float_value(row.get("uniqueness_score")),
        "post_count": int_value(row.get("post_count")),
    }


def _character_title(name, series):
    return ", ".join(filter(None, (name, series)))


def adapt_character(row, official):
    name, copyright_name = (clean_text(row.get(k)) for k in ("name", "copyright"))
    if not name:
        return None
    official_data = {}
    if isinstance(official, dict):
        record = official.get(character_key(name, copyright_name))
        if isinstance(record, dict):
            official_data = record
    raw = clean_text(official_data.get("trigger")) or _character_title(name, copyright_name)
    source_id = character_key(name, copyright_name)
    # Local outfit presets belong to this card, outside the random clothing pool.
    outfits = []
    outfit_terms = []
    for label, values in (official_data.get("outfits") or {}).items():
        pieces = clean_list(values)
        if not label.strip() or not pieces:
            continue
        outfits.append({
            "id": tag_id("outfit", source_id, label), "type": "clothing",
            "name": label, "raw": ", ".join(pieces), "source_group": "character-outfit",
        })
        outfit_terms.extend(pieces)
    official_tags = clean_list(official_data.get("tags"))
    properties = {key: clean_text(row.get(key)) for key in ("gender", "hair", "eye")}
    fallback_tags = clean_list([
        properties["gender"],
        *(f"{properties[k]} {suffix}" for k, suffix in (("hair", "hair"), ("eye", "eyes")) if properties[k]),
    ])
    tooltip_tags = clean_list([raw, *outfit_terms, official_tags or fallback_tags])
    aliases = clean_list([copyright_name, *properties.values(), official_tags])
    return {
        **_identity("character", source_id, name, "js/character_data.js"),
        "raw": raw,
        "name": name,
        "aliases": aliases[:32],
        "keywords": clean_list([official_tags, "character", copyright_name] + [o["name"] for o in outfits]),
        **({"outfits": outfits} if outfits else {}),
        "tooltip_tags": tooltip_tags,
        "post_count": int_value(row.get("post_count")),
        "copyright": copyright_name,
        "image": character_thumb_url(name, copyright_name),
        **properties,
        "filter_values": {
            **{k: clean_list([v]) for k, v in properties.items()},
            "series": clean_list(copyright_name),
        },
    }


def adapt_prompt_item(group, row):
    candidates = (clean_text(row.get(field)) for field in ("name", "name_zh", "id"))
    name = next(filter(None, candidates), "")
    tokens = row.get("tags") or row.get("name")
    raw = prompt_tags(tokens)
    if not (raw and name):
        return None
    source_id = clean_text(row.get("id") or row.get("original_id"))
    if not source_id:
        source_id = stable_hash(":".join((group, raw)))[:16]
    categories, traits = (clean_list(row.get(key)) for key in ("categories", "traits"))
    tooltip_tags = clean_list(row.get("tags") or raw)
    return {
        **_identity(group, source_id, name, source_file_for_group(group)),
        "raw": raw,
        "name": name,
        "aliases": clean_list([row.get("name_zh"), row.get("tags_zh")])[:16],
        "keywords": clean_list([categories, traits, group])[:48],
        "tooltip_tags": tooltip_tags,
        "image": clean_text(row.get("preview")).replace("https://cdn.jsdelivr.net/gh/", "https://fastly.jsdelivr.net/gh/"),
        "original_id": clean_text(row.get("original_id")),
        "categories": categories,
        "traits": traits,
        "filter_values": dict(category=categories, trait=traits),
    }


def source_file_for_group(group):
    stem = {"clothing": "clothing", "scene": "background", "action": "pose"}.get(group)
    return f"js/{stem}_data.js" if stem else ""


def character_key(name, copyright_name):
    return "||".join(map(normalize_prompt_token, (name, copyright_name)))


def normalize_prompt_token(value):
    return clean_text(value).replace("_raw_:", "").strip().lower()


def character_thumb_url(name, copyright_name):
    encoded = quote(_character_title(name, copyright_name), safe="")
    return CHARACTER_THUMB_BASE + "/" + encoded + ".webp"


def prompt_tags(value):
    fields = clean_list(value)
    return ", ".join(fields)


def clean_list(values):
    """Remove repeated fields while preserving the order of nested keyword lists."""
    sequence = (list, tuple, set)
    result = []
    for item in values if isinstance(values, sequence) else (values,):
        if isinstance(item, sequence):
            result.extend(clean_list(item))
            continue
        for field in clean_text(item).split(","):
            word = field.strip()
            if word and word not in result:
                result.append(word)
    return result


def clean_artist_name(value):
    return re.sub(r"\\([()])", r"\1", clean_text(value))


def clean_text(value):
    return str(value).strip() if value is not None else ""


def _number(value, convert):
    try:
        return convert(value)
    except (ValueError, TypeError, OverflowError):
        return convert(0)


def int_value(value):
    return _number(value, int)


def float_value(value):
    return _number(value, float)


def tag_id(group, source_id, name):
    components = group, slugify(source_id), stable_hash(name)[:8]
    return "-".join(components)[:140]


def slugify(value):
    chunks = re.findall("[a-z0-9]+", clean_text(value).lower())
    return "-".join(chunks) or "item"


def stable_hash(value):
    content = value if isinstance(value, bytes) else str(value).encode("utf-8")
    return sha1(content, usedforsecurity=False).hexdigest()
