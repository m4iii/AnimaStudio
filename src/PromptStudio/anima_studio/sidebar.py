"""Presentation groups over the original catalogue. Stored prompts and filter keys stay intact."""
from collections import defaultdict
from functools import reduce
from operator import or_

from .catalog_filters import tag_filter_values

# Each row is one choice. Different rows can be combined. These IDs only
# identify UI controls. A query still uses one trait:... per chosen value.
TRAITS = {
    "clothing": [
        ("cut", "款式与剪裁", "miniskirt|short shorts|sleeveless|halterneck|side slit|backless|off-shoulder|collarbone|apron"),
        ("fabric", "面料与质感", "lace|silk|leather|latex|translucent"),
        ("trim", "领口与装饰", "collar|tie|bow tie|ribbon|lacing|tie fastening"),
        ("accessory", "配饰与手套", "necklace|choker|glasses|gloves"),
        ("legs", "袜子与腿饰", "bare legs|thighhighs|kneehighs|pantyhose|garter straps|garter belt"),
        ("shoes", "鞋子", "high heels|boots"),
    ],
    "scene": [
        ("setting", "室内与户外", "indoor|outdoor"),
        ("place", "地点", "home|classroom|street|city|forest|sea|ruins|space"),
        ("time", "时间与季节", "day|night|sunrise|sunset|winter"),
        ("weather", "天气", "rainy|snowy|fog|stormy"),
        ("nature", "自然景物", "sky|stars|water|flower|greenery|nature|fire"),
        ("lighting", "光线与色调", "sunlight|light rays|shadow|moonlight|neon|glow|sparkles|dark|white|cool colors"),
        ("mood", "风格与氛围", "cozy|japanese|cyber|horror|surreal|fantasy|monster|magic|abstract|artistic|scifi|minimalist"),
    ],
}

# The two lower sections share a disclosure, but keep their independent controls.
ARTIST = [
    ("genre", "风格与形式", None),
    ("medium", "绘画媒材", None),
    ("technique", "表现技法", None),
    ("render", "线条与上色", "线条与细节"),
    ("detail", "细节密度", "线条与细节"),
    ("color", "饱和度", "色彩与光影"),
    ("temperature", "冷暖", "色彩与光影"),
    ("light", "明暗", "色彩与光影"),
    ("contrast", "对比度", "色彩与光影"),
]
VISUAL_ALIASES = {
    "大块平涂": "flat color cel shading 平涂", "柔和渐变": "gradient soft shading 渐变",
    "明暗边界清晰": "hard edges shadows 硬边", "深色线条突出": "dark outlines 深色线稿",
    "线条较淡": "light outlines 淡线", "高饱和": "saturated vivid 浓彩 高饱和配色",
    "低饱和": "desaturated muted 淡彩 低饱和配色", "中等饱和": "medium saturation",
    "偏亮": "bright 明亮", "偏暗": "dark 暗调", "中间调": "midtone",
    "低对比": "low contrast", "中等对比": "medium contrast", "高对比": "high contrast",
    "简练": "simple minimal 简练细节", "中等细节": "medium detail", "细密": "detailed 密集细节",
    "相对偏暖": "warm 暖色", "相对偏冷": "cool 冷色", "冷暖居中": "neutral 中性色",
    "Q 版": "chibi 萌系", "铅笔": "pencil", "四格漫画": "four panel", "漫画": "manga",
}
VISUAL_ORDER = {
    "color": ("低饱和", "中等饱和", "高饱和"),
    "temperature": ("相对偏冷", "冷暖居中", "相对偏暖"),
    "light": ("偏暗", "中间调", "偏亮"),
    "contrast": ("低对比", "中等对比", "高对比"),
    "detail": ("简练", "中等细节", "细密"),
}
# Stronger signals are still available by exact lookup or a saved filter link.
STRONG_SIGNALS = {"低饱和配色", "高饱和配色", "密集细节", "简练细节"}


def sidebar_fields(group, facets, items):
    by_id = {f["id"]: f for f in facets}
    if group == "action":
        return [dict(by_id["category"], label="姿势分类", flat=True, searchable=False)]
    if group in TRAITS:
        result = [dict(by_id["category"], label="穿搭类型" if group == "clothing" else "场景类型", collapsed=True)]
        remaining = {v["value"]: v for v in by_id["trait"]["values"]}
        for key, label, names in TRAITS[group]:
            values = [remaining.pop(name) for name in names.split("|") if name in remaining]
            if values:
                result.append(dict(id="trait."+key, label=label, values=values, total=len(values), searchable=True, collapsed=True))
        # New vocabulary remains accessible before it has been assigned a row.
        if remaining:
            result.append(dict(by_id["trait"], values=list(remaining.values()), total=len(remaining)))
        return result
    if group != "artist":
        return facets
    aliases = defaultdict(set)
    for tag in items:
        for item in tag.get("media", ()):
            if item["frequent"]:
                aliases[item["label"]].add(item["tag"].replace("_", " "))
    result = []
    for key, label, section in ARTIST:
        field = dict(by_id[key], label=label, section=section, searchable=True, collapsed=True)
        field["hint"] = ("按原始 P1、P2 两张样图的共同表现筛选。" if section else
                         "按 Danbooru 作品标签筛选。至少出现 8 次，且占这位画师收录作品的 25% 以上。")
        if key in VISUAL_ORDER:
            order = VISUAL_ORDER[key]
            field["values"].sort(key=lambda v: order.index(v["value"]) if v["value"] in order else len(order))
        for item in field["values"]:
            value = item["value"]
            item["search"] = sorted(aliases[value]) + [VISUAL_ALIASES.get(value, "")]
            if key == "render" and value in STRONG_SIGNALS:
                item["precise"] = True
        result.append(field)
    return result


BROWSE_GROUPS = frozenset((*TRAITS, "artist", "character", "action"))


class Sidebar:
    """Small membership index for counts when replacing a single choice."""
    def __init__(self, group, facets, items):
        self.group = group
        self.fields = sidebar_fields(group, facets, items)
        self.all = (1 << len(items)) - 1
        self.masks = {}
        self.keys = {}
        # One bit per artist/card, not a second copy of its metadata.
        buffers = {}
        for field in self.fields:
            key = field["id"]
            raw = key.split(".")[0]
            for option in field["values"]:
                self.keys[raw, option["value"]] = key
                buffers[raw, option["value"]] = bytearray((len(items)+7)//8)
        for i, tag in enumerate(items):
            for raw in tag["filter_values"]:
                for v in tag_filter_values(tag, raw):
                    data = buffers.get((raw, v))
                    if data is not None:
                        data[i//8] |= 1 << (i%8)
        for (raw, value), data in buffers.items():
            key = self.keys[raw, value]
            self.masks.setdefault(key, {})[value] = int.from_bytes(data, "little")

    def counts(self, filters, base):
        chosen = defaultdict(list)
        others = defaultdict(set)
        for field, values in filters.items():
            for value in values:
                key = self.keys.get((field, value))
                if key:
                    chosen[key].append(self.masks[key][value])
                elif self.group == "character" and field in self.masks:
                    # Character options are fully indexed. An unknown value in a
                    # saved OR selection matches no cards but must not veto the rest.
                    chosen[field].append(0)
                else:
                    others[field].add(value)
        candidates = base(others)
        active = {k: reduce(or_, masks) for k, masks in chosen.items()}
        result = {}
        for key, options in self.masks.items():
            scope = candidates
            for other, selected in active.items():
                if other != key:
                    scope &= selected
            row = {name: (scope & mask).bit_count() for name, mask in options.items()}
            row[""] = scope.bit_count()
            result[key] = row
        return result
