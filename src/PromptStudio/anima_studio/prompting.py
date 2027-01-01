"""Prepare selected tags for the local generator or the optional text model."""

import re
from unicodedata import normalize


def _fields(text):
    """Yield original separators and intact fields, including escaped commas and weight groups."""
    start, depth, escaped, separator = 0, 0, False, ""
    for i, char in enumerate(text):
        if escaped:
            escaped = False
        elif char == "\\":
            escaped = True
        elif char in "([{":
            depth += 1
        elif char in ")]}":
            depth = max(0, depth-1)
        elif depth == 0 and char in ",，\n":
            yield separator, text[start:i]
            start, separator = i+1, char
    yield separator, text[start:]


def _conflict_key(word):
    word = re.sub(r"\\([()])", r"\1", normalize("NFKC", word))
    key = re.sub(r"[\s_]+", " ", word.strip().lower()).strip()
    while key.startswith("(") and key.endswith(")") and not re.search(r"[,\n]", key):
        inner = re.sub(r":\s*[+-]?(?:\d+\.?\d*|\.\d+)$", "", key[1:-1]).strip()
        if not inner:
            break
        key = inner
    return key


def has_r18_pick(tags, active):
    """Only an explicit positive library pick counts, never a matching free-text word."""
    for tag in tags or ():
        if tag.get("source_group") != "r18" and not str(tag.get("id", "")).startswith("r18-"):
            continue
        key = _conflict_key(tag.get("raw") or tag.get("name") or "")
        if key and key != "safe" and key in active:
            return True
    return False


def effective_prompt(positive, negative, tags=()):
    """Mask excluded words in the output only. Keep the source and negative prompt intact."""
    blocked = {_conflict_key(word) for _, word in _fields(negative or "") if word.strip()}
    if tags and "safe" not in blocked:
        active = {_conflict_key(word) for _, word in _fields(positive)} - blocked
        if "safe" in active and has_r18_pick(tags, active):
            blocked.add("safe")
    if not blocked:
        return positive
    kept, changed = [], False
    for separator, word in _fields(positive):
        key = _conflict_key(word)
        if key in blocked or ("multiple boys" in blocked and re.fullmatch(r"(?:[2-9]|\d{2,})\+?boys", key)):
            changed = True
        else:
            kept.append((separator if kept else "") + word)
    return "".join(kept).strip() if changed else positive


def tag_values(tags):
    # Match the stable order used by the workbench. Within a group keep pick order.
    def slot(tag):
        if tag.get("raw") in {"1girl","1boy","1other","solo","no humans","multiple girls","multiple boys"}:
            return 0
        return {"character":1, "artist":2}.get(tag.get("type"), 3)
    return [tag.get("raw") or tag.get("name") for tag in sorted(tags, key=slot)
            if tag.get("raw") or tag.get("name")]


def join_prompt_parts(*parts):
    fields = []
    for part in parts:
        if not part:
            continue
        fragments = part if isinstance(part, (list, tuple)) else str(part).split(",")
        for fragment in fragments:
            clean = str(fragment or "").strip(" \n\t\r,")
            if clean:
                fields.append(clean)
    return ", ".join(fields)


def build_raw_prompt(raw_prefix, tags, extra_direction):
    selected = tag_values(tags)
    return join_prompt_parts(raw_prefix, selected, extra_direction)


def clean_llm_output(value):
    text = str(value or "").strip()
    if text.startswith("```") and text.endswith("```"):
        text = re.sub(r"^\w+[ \t]*\r?\n", "", text[3:-3]).strip()
    return text.strip('"').strip()


def build_llm_user_message(tags, extra_direction):
    selected = ", ".join(tag_values(tags))
    direction = str(extra_direction or "").strip()
    return (
        "Write one finished Anima image prompt. Retain the selected tags and "
        "incorporate the additional direction. Return only the prompt.\n"
        f"Selected tags: {selected}\nAdditional direction: {direction}"
    )
