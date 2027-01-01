"""One local vocabulary for prompt terms. Do not change saved prompt strings."""
import json
from pathlib import Path
import re
from .prompting import _conflict_key, _fields

COMMON = {
    "masterpiece":"杰作", "best quality":"最佳质量", "high quality":"高质量",
    "worst quality":"最差质量", "low quality":"低质量", "jpeg artifacts":"JPEG 压缩痕迹",
    "highres":"高分辨率", "lowres":"低分辨率", "absurdres":"超高分辨率", "newest":"最新",
    "recent":"近期", "safe":"全年龄", "solo":"单人", "no humans":"无人类角色",
    "1girl":"一名女性","1boy":"一名男性","1other":"一名其他性别角色",
    "multiple girls":"多名女性","multiple boys":"多名男性","male focus":"男性主体",
    "adult":"成年人","adult woman":"成年女性","adult man":"成年男性","mature female":"成熟女性",
    "illustration":"插画", "blurry":"模糊", "sepia":"棕褐色调", "watermark":"水印",
    "no shoes":"不穿鞋", "bare legs":"光腿", "barefoot":"光脚", "nude":"裸体",
    "very long black hair":"超长黑发", "blunt bangs":"齐刘海", "sidelocks":"鬓发",
    "sailor collar":"水手领","kuji-in":"九字印",
    **{f"score {i}":f"质量评分 {i}" for i in range(1,11)},
    **{str(i):f"{i} 年" for i in range(2000,2031)},
}

def read_phrase_labels():
    # Older installations may not yet have the extra display vocabulary.
    path = Path(__file__).resolve().parents[1] / "static" / "prompt-zh.json"
    try:
        data = json.loads(path.read_bytes())
    except (OSError, ValueError):
        return {}
    return {_conflict_key(term): label for term, label in data.items()
            if isinstance(label, str) and label} if isinstance(data, dict) else {}


PHRASE_LABELS = read_phrase_labels()


def build_labels(terms, cards):
    lookup = {}
    # Some upstream tooltip arrays split weighted groups at every comma.
    for word,zh in terms.items():
        if zh:
            key = _conflict_key(word)
            lookup.setdefault(key,zh)
            if key==word.lower().replace("_"," "):
                lookup[key] = zh
    lookup.update(COMMON)
    for key, label in PHRASE_LABELS.items():
        lookup.setdefault(key, label)
    for card in cards:
        if card["type"]=="artist":
            continue
        for _,word in _fields(card["raw"]):
            key = _conflict_key(word)
            if not key or key in lookup or "," not in word:
                continue
            labels = [terms.get(w.strip()) or lookup.get(_conflict_key(w)) for w in word.split(",")]
            if all(labels):
                lookup[key] = "、".join(labels)
    return lookup
