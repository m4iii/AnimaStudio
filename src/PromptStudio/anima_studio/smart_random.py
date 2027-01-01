"""Local, per-batch selection of compatible catalog cards. No inference or I/O."""
from collections import Counter, defaultdict
from functools import lru_cache
import random
import re
import secrets

from .prompting import _conflict_key, _fields, effective_prompt, has_r18_pick, tag_values
from .mix_actions import REGIONS, PARTNER_ACTIONS, action_groups, choose_actions
from .mix_clothing import PARTS, STYLES, SOCKS, SHOES, wardrobe_pool, outfit_candidates, piece, foot_constraints, token
from .mix_composition import Composition

LABELS = {"artist": "画风", "character": "角色", "scene": "场景", "clothing": "服装",
          "action": "动作", "style": "风格", "lighting": "光照", "composition": "构图"}
DEFAULT_LIMIT = 48
MAXIMUM = {"artist":10, "character":4, "scene":3, "clothing":len(PARTS), "action":len(REGIONS),
           "style":1, "lighting":1, "composition":1}


def join_tail(base, tail):
    if not tail.strip():
        return base
    separator = "" if not base.strip() or base.endswith("\n") else " " if base.rstrip().endswith((",", "，")) else ", "
    return base+separator+tail.strip()


def preview_fields(text):
    # Keep a comma followed by a line break as one separator. Empty fields
    # have no chip and therefore must not shift the indices on the screen.
    pending = ""
    for sep, word in _fields(text):
        if not word.strip():
            pending += sep + word
        else:
            yield pending + sep, word
            pending = ""


def join_preview_fields(fields):
    return "".join((sep if i else "") + word for i, (sep, word) in enumerate(fields)).strip()


def preview_removals(indices, count):
    if (not isinstance(indices, list) or not indices or len(indices) > count
            or any(type(i) is not int or not 0 <= i < count for i in indices)
            or len(set(indices)) != len(indices)):
        raise ValueError("试搭标签位置无效，请重新试搭")
    if len(indices) == count:
        raise ValueError("试搭标签已清空，请换一组")
    return set(indices)


def apply_preview_edit(edit, selected, prompt, parts, summary):
    """Remove specific occurrences from a replayed preview, without changing the next draw."""
    if not isinstance(edit, dict) or edit.get("original") != prompt:
        raise ValueError("试搭结果已变化，请重新试搭后再生成")
    fields = list(preview_fields(prompt))
    removed = preview_removals(edit.get("removed"), len(fields))
    kept = [field for i, field in enumerate(fields) if i not in removed]

    # The gallery also restores tags, prefix and description independently. Keep
    # those in sync with the edited prompt. Ignore escaping but keep weights.
    def key(word):
        return re.sub(r"\\([()])", r"\1", word.strip())

    touched = {key(fields[i][1]) for i in removed}
    remaining = Counter(key(word) for _, word in kept)

    def clean(text):
        if not text:
            return text
        seen, result = Counter(), []
        for sep, word in preview_fields(text):
            name = key(word)
            seen[name] += 1
            if name and (name not in touched or seen[name] <= remaining[name]):
                result.append((sep, word))
        return join_preview_fields(result)

    tags = []
    for tag in selected:
        original = raw(tag)
        value = clean(original)
        if not value:
            continue
        if value == original:
            tags.append(tag)
        else:
            # A partial preset can no longer be restored as the original card.
            for _, word in _fields(value):
                word = word.strip()
                tags.append({"id": f"preview-{len(tags)}", "type": "tag", "name": word,
                             "raw": word, "source_group": tag.get("source_group") or tag.get("type")})
    parts = {k: clean(v) for k, v in parts.items()}
    choices = [{**choice, "word": text} for choice in summary["choices"]
               if (text := clean(choice.get("word")))]
    summary = {**summary, "choices": choices, "count": len(kept), "appended": clean(summary["appended"]),
               "fixed_count": summary["fixed_count"] - sum(i < summary["fixed_count"] for i in removed)}
    return tags, join_preview_fields(kept), parts, summary


# Equivalent spellings share a key, but only the original spelling is emitted.
ALIASES = {"indoor": "indoors", "outdoor": "outdoors", "daytime": "day",
           "nighttime": "night", "night time": "night", "close up": "close-up",
           "dusk": "sunset", "dawn": "sunrise", "fall": "autumn",
           "long sleeve": "long sleeves", "short sleeve": "short sleeves",
           "grey hair": "gray hair",
           "grey eyes": "gray eyes", "no people": "no humans"}
AXES = {
    "place": ("indoors", "outdoors"),
    "time": ("day", "night", "sunset", "sunrise"),
    "location": ("hospital", "laboratory", "classroom", "bedroom", "bathroom", "office",
                 "restaurant", "kitchen", "beach", "desert", "forest", "street", "rooftop"),
    "season": ("spring", "summer", "autumn", "winter"),
    "weather": ("clear sky", "overcast"),
    "pose": ("standing", "sitting", "kneeling", "lying", "squatting", "walking", "running", "jumping"),
    "frame": ("close-up", "upper body", "full body", "wide shot", "cowboy shot"),
    "angle": ("from above", "from below", "eye level"),
    "view": ("from behind", "from front", "from side"),
    "sleeve": ("long sleeves", "short sleeves", "sleeveless"),
    "hair length": ("very short hair", "short hair", "medium hair", "long hair", "very long hair"),
    "mouth": ("closed mouth", "open mouth"),
    "eyes": ("closed eyes", "open eyes", "one eye closed"),
    "look": ("looking at viewer", "looking away", "looking back", "looking down", "looking up"),
    "hands": ("arms up", "arms crossed", "arms behind back", "arms at sides", "hands on hips"),
}
# Some phrases imply a constraint without being synonyms of the label.
FACTS = defaultdict(dict)
for axis, words in AXES.items():
    for word in words:
        FACTS[word][axis] = word
for axis, value, terms in (
    ("place", "indoors", "bedroom|classroom|hospital room|kitchen|bathroom|living room|office|laboratory"),
    ("place", "outdoors", "beach|forest|park|desert|garden|street|rooftop"),
    ("location", "hospital", "hospital room|hospital bed"),
    ("location", "cafe", "cafe|café|coffee shop|vintage cafe counter"),
    ("location", "bath", "onsen|hot spring|hot springs|public bath"),
    ("location", "pit", "pit hole"),
    ("location", "train", "train interior|inside train|train cabin"),
    ("place", "indoors", "train interior|inside train|train cabin|vintage cafe counter"),
    ("time", "day", "morning|afternoon|midday|noon"),
    ("pose", "lying", "on back|on side|on stomach|lying down"),
    ("pose", "sitting", "seiza|sitting on chair|sitting on bed"),
    ("time", "night", "night sky|starry sky|moonlight|midnight"),
    ("climate", "cold", "snow|snowing|winter|winter clothes|winter coat|snowfield|down jacket"),
    ("climate", "hot", "summer|tropical|swimsuit|bikini|swim trunks|summer dress"),
    ("activity", "water", "swimming|diving|underwater"),
    ("activity", "land", "office|classroom|bedroom|living room|kitchen|street|forest|desert"),
    ("legs", "skirt", "skirt|pleated skirt|short skirt|long skirt|miniskirt"),
    ("legs", "pants", "pants|trousers|jeans|sweatpants"),
    ("legs", "shorts", "shorts|short shorts|denim shorts"),
    ("people", "none", "no humans"),
    ("people", "present", "solo|couple|multiple girls|multiple boys|group|crowd"),
    ("size", "one", "solo"),
    ("size", "many", "couple|multiple girls|multiple boys|group|crowd|holding hands|hugging another"),
    ("girls", "many", "multiple girls"),
    ("boys", "many", "multiple boys"),
):
    for word in terms.split("|"):
        FACTS[word][axis] = value
for word in PARTNER_ACTIONS:
    FACTS[word]["size"] = "many"

# Keep events and transformations available to an explicit scene search.
# They change the subject itself, so do not use them as a generic background.
SPECIAL_SCENE = re.compile(r"\b(?:x-ray film|glowing ribs|half monster|raw flesh|split body|blood|"
                           r"massive explosion|pit hole|dismemberment)\b")
HARD_AXES = {"people":"人数", "size":"人数", "girls":"人数", "boys":"人数", "others":"人数",
             "legwear":"鞋袜", "shod":"鞋袜"}


def fixed_error(group, first, second):
    return ValueError(f"固定提示词{group}冲突 · {first} 与 {second}。请检查固定标签和补充描述。")


COLOR = re.compile(r"(black|white|gray|grey|red|orange|brown|yellow|blonde|green|blue|purple|pink|aqua|silver|gold|navy blue|light blue|dark blue) "
                   r"(hair|eyes|skirt|dress|shirt|jacket|pants|shorts|sweater|coat|thighhighs|stockings|gloves|shoes|background)$")
NUMBER = re.compile(r"(\d+)\+?(girl|boy|other)s?$")

# Favor shared motifs across different groups without banning neutral pairings.
THEMES = {
    "coast": "beach|pool|swim|ocean|sea|bikini|surf|seaside|underwater|summer|sandals|sun hat",
    "winter": "snow|winter|ice|scarf|coat|mittens|sweater|skating|mountain|boots",
    "school": "school|classroom|library|book|reading|student|serafuku|desk|writing|backpack",
    "work": "office|suit|blazer|necktie|business|computer|laptop|typing|city",
    "sport": "sport|sportswear|track|running|jogging|gym|tennis|sneakers|jersey|jumping|stadium|baseball",
    "fantasy": "fantasy|magic|knight|armor|castle|elf|sword|cape|staff|wizard|witch|dragon",
    "festival": "kimono|yukata|hakama|shrine|festival|lantern|torii|fireworks|cherry blossoms",
    "home": "home|sofa|bed|bedroom|living room|sleep|pajamas|blanket|lying|pillow|nightgown",
    "formal": "ballroom|gown|chandelier|tuxedo|formal|wedding|bouquet|dancing|palace",
    "nature": "garden|flowers|flower|forest|grass|park|picnic|sundress|straw hat|tree",
    "rain": "rain|raincoat|umbrella|puddle|rainy|wet",
}
THEME_WORDS = defaultdict(set)
for theme, words in THEMES.items():
    for word in words.split("|"):
        THEME_WORDS[word].add(theme)


def terms(text):
    for _, raw in _fields(text or ""):
        key = _conflict_key(raw)
        if key:
            yield key, raw.strip()


def unique_terms(parts):
    result = {}
    for text in parts:
        for key, raw in terms(text):
            result.setdefault(key, raw)
    return result


def semantic_fields(keys):
    # A weighted group consumes one budget entry but each member constrains
    # random selection. Do not split literal/escaped parentheses in names.
    for key in keys:
        yield key
        if key.startswith("(") and key.endswith(")") and "," in key:
            inner = re.sub(r":\s*[+-]?[\d.]+\s*$","",key[1:-1])
            yield from semantic_fields(part for part,_ in terms(inner))


def raw(tag):
    return tag.get("raw") or tag.get("name") or ""


@lru_cache(maxsize=8192)
def facts(word):
    word = ALIASES.get(word, word)
    result = dict(FACTS.get(word, {}))
    result.update(foot_constraints(word))
    color = COLOR.fullmatch(word)
    if color:
        result["color " + color[2]] = "gray" if color[1] == "grey" else color[1]
        result.update(FACTS.get(color[2], {}))
    count = NUMBER.fullmatch(word)
    if count:
        result["people"] = "present"
        result[count[2]+"s"] = count[1]
        if count[1] != "1":
            result["size"] = "many"
    motifs = set(THEME_WORDS.get(word, ()))
    for part in word.split():
        motifs.update(THEME_WORDS.get(part, ()))
    return result, motifs


def clash(axis, a, b):
    pair = {a, b}
    if a == b:
        return False
    if axis == "hair length" and a.removeprefix("very ") == b.removeprefix("very "):
        return False
    if axis == "look":
        return pair in ({"looking at viewer", "looking away"}, {"looking up", "looking down"})
    if axis in ("boys", "girls") and "many" in pair:
        return "1" in pair
    return True


class Context:
    def __init__(self, axes=None, motifs=()):
        self.axes = dict(axes or {})
        self.motifs = set(motifs)

    def add(self, words, *, fixed=False):
        warning = None
        for word in words:
            attributes, motifs = facts(word)
            self.motifs.update(motifs)
            for axis, value in attributes.items():
                if axis in self.axes:
                    previous, first = self.axes[axis]
                    if clash(axis, previous, value):
                        if not fixed:
                            return first, word
                        if axis in HARD_AXES:
                            raise fixed_error(HARD_AXES[axis], first, word)
                        # Preserve the first soft preference and still process
                        # independent constraints on this same word.
                        warning = warning or (first, word)
                        continue
                    if previous != "many":
                        continue
                self.axes[axis] = value, word
        if self.has("size", "one"):
            subjects = [self.axes[k][1] for k in ("girls", "boys", "others") if k in self.axes]
            if len(subjects) > 1:
                if fixed:
                    raise fixed_error("人数", "solo", " + ".join(subjects))
                return "solo", " + ".join(subjects)
        return warning

    def has(self, axis, value):
        return self.axes.get(axis, (None,))[0] == value


def character_traits(tag):
    if tag.get("gender"):
        yield tag["gender"]
    for field, suffix in (("hair", " hair"), ("eye", " eyes")):
        if tag.get(field):
            yield tag[field] + suffix


def group_for(tag):
    if tag.get("source_group") == "character-outfit":
        return "clothing"
    if tag.get("type") in LABELS:
        return tag["type"]
    if raw(tag).lstrip().startswith("@"):
        return "artist"
    return None


class RandomPlan:
    """One request owns one RNG, filtered pool snapshot and small recent history."""
    def __init__(self, payload, prefix, negative):
        self.additive = "base_prompt" in payload
        self.prefix = prefix
        self.extra = payload.get("extra_direction") or ""
        self.negative = negative or ""
        self.excluded = set(dict(terms(self.negative)))
        self.excluded = set(semantic_fields(self.excluded))
        self.limit = payload.get("random_limit", DEFAULT_LIMIT)
        if type(self.limit) is not int or not 8 <= self.limit <= 120:
            raise ValueError("随机提示词上限应为 8 至 120 之间的整数")
        self.seed = payload.get("random_plan_seed") or secrets.token_hex(12)
        if not isinstance(self.seed, str) or not re.fullmatch(r"[0-9a-f]{24}", self.seed):
            raise ValueError("试搭编号无效，请重新试搭")
        self.rng = random.Random(self.seed)
        self.fixed = payload.get("base_tags" if self.additive else "fixed_tags") or []
        if not isinstance(self.fixed, list) or any(not isinstance(t, dict) or not isinstance(raw(t), str) for t in self.fixed):
            raise ValueError("已有标签格式异常，请重新选择")
        self.pinned = {group_for(tag) for tag in self.fixed}
        self.named = []
        self.notes = []
        self.counts = {}
        self.parts, self.regions = [], []
        self.wear = {}
        if self.additive:
            for group, maximum in MAXIMUM.items():
                value = payload.get(group+"_count",0)
                if type(value) is not int or value<0 or value>maximum:
                    raise ValueError(f"{LABELS[group]}追加数量应在 0 到 {maximum} 之间")
                self.counts[group] = value
            self.parts = self.slots(payload,"clothing",PARTS)
            self.regions = self.slots(payload,"action",REGIONS)
            prefs = payload.get("outfit") or {}
            if not isinstance(prefs,dict):
                raise ValueError("穿搭选项格式异常")
            for name, options in (("style",STYLES), ("legs",SOCKS), ("feet",SHOES)):
                value = prefs.get(name,options[0])
                if value not in options:
                    raise ValueError("穿搭选项无效")
                self.wear[name] = value
            content = payload["base_prompt"]
            tail = payload.get("random_extra","")
            if not isinstance(content,str) or not isinstance(tail,str):
                raise ValueError("正向提示词格式异常")
            self.source = join_tail(content,tail)
            protected = unique_terms([self.source])
        else:
            # Older tabs send selected pins rather than the edited positive.
            protected = unique_terms([*tag_values(self.fixed), self.extra, self.prefix])
            if any(key.startswith("@") for key in protected):
                self.pinned.add("artist")
        # Only the current draw's positive pins can mask safe. An unchecked
        # manual pick and a word with the same spelling from another tab cannot.
        if "safe" in protected and has_r18_pick(self.fixed, {k for k in protected if not self.blocked(k)}):
            protected.pop("safe")
        self.base = {k: v for k, v in protected.items() if not self.blocked(k)}
        self.base_size = (sum(1 for _ in terms(effective_prompt(self.source, self.negative, self.fixed)))
                          if self.additive else len(self.base))
        if len(protected) != len(self.base):
            self.notes.append(f"负向提示词排除了 {len(protected)-len(self.base)} 项")
        if self.base_size > self.limit:
            raise ValueError(f"已有正向提示词共 {self.base_size} 项，超过 {self.limit} 项。请提高上限或精简内容")
        self.context = Context()
        self.constraints = dict.fromkeys(semantic_fields(self.base))
        for key in self.constraints:
            conflict = self.context.add([key], fixed=self.additive)
            if conflict:
                message = f"已有内容冲突 · {conflict[0]} 与 {conflict[1]}"
                if not self.additive:
                    raise ValueError(message)
                if message not in self.notes:
                    self.notes.append(message+"，原文已保留")
        self.narrowed = {g for g in LABELS if (payload.get("random_filters") or {}).get(g) or
                         (payload.get("random_queries") or {}).get(g)}
        self.pools = None
        self.recent = defaultdict(list)
        self.served = Counter()
        self.skipped = []
        self.choices = []

    def slots(self, payload, group, labels):
        count = self.counts[group]
        requested = payload.get(group+"_parts",list(labels)[:count])
        if (not isinstance(requested,list) or any(not isinstance(k,str) or k not in labels for k in requested)
                or len(requested)!=count or len(set(requested))!=count):
            raise ValueError(f"{LABELS[group]}部位与数量不匹配，请重新选择")
        return [k for k in labels if k in requested]

    def remember(self, key, value, size):
        self.recent[key].append(value)
        del self.recent[key][:-max(1,size)]

    def fit_word(self, context, word):
        trial = Context(context.axes,context.motifs)
        if trial.add([word]):
            return None,0
        return trial, len(context.motifs & facts(word)[1])

    def blocked(self, key):
        return key in self.excluded or ("multiple boys" in self.excluded and
                                        re.fullmatch(r"(?:[2-9]|\d{2,})\+?boys", key))

    def identify_character(self, lookup):
        # Pasting or editing a prompt can turn a character card into single
        # chips. A bare common name like "rose" is insufficient evidence.
        if "character" in self.pinned:
            return
        for word in self.constraints:
            tag = lookup.get(word)
            if tag and ("(" in word or " " in word or _conflict_key(tag.get("copyright", "")) in self.base):
                self.named.append(tag)
        if self.named:
            self.pinned.add("character")
            if not self.additive:
                self.notes.append("识别到角色名，已跳过随机角色")

    def prepare(self, pools, records, moves=None, translations=None):
        # Restored drafts contain compact character cards without their color fields.
        self.pools = pools
        reference = {t["id"]: t for t in records}
        characters = self.named or [reference.get(t.get("id"), t) for t in self.fixed if group_for(t) == "character"]
        if self.additive:
            self.characters = characters
            self.layout = Composition.read(set(self.constraints), self.blocked)
            if self.context.has("size","one") and len({t.get("id") or raw(t) for t in characters})>1:
                raise fixed_error("人数","solo","多个固定角色")
            self.moves = moves or {}
            self.translations = translations or {}
            self.actions = action_groups(pools.get("action",()),self.moves)
            self.wardrobe = wardrobe_pool(pools.get("clothing",()))
            self.nonwear = {k for t in characters for k,_ in terms(raw(t))}
            self.nonaction = {k for t in self.fixed if group_for(t) in ("scene","artist","clothing","character")
                              for k,_ in terms(raw(t))}
            # A background preset sometimes includes a specific costume or
            # pose in its raw text. Draw only background terms from that card.
            if "scene" in pools:
                scenes = []
                for tag in pools["scene"]:
                    values = [(k,v) for k,v in terms(raw(tag))]
                    if "scene" not in self.narrowed and any(SPECIAL_SCENE.search(k) for k,v in values):
                        continue
                    kept = [v for k,v in values if not piece(k,sample=True) and piece(k) not in ("legs","feet","bottom") and
                            (k not in self.moves or k in {"wave","palm"})]
                    if kept:
                        scenes.append(tag if len(values)==len(kept) else {**tag,"raw":", ".join(kept)})
                pools["scene"] = scenes
            counts = [m for word in self.constraints if (m:=NUMBER.fullmatch(word))]
            self.subject_limit = (sum(int(m[1]) for m in counts)
                                  if counts and not any("+" in m[0] for m in counts)
                                  and not self.base.keys() & {"multiple girls","multiple boys"} else None)
            return
        if len(characters) > 1 and self.context.has("size", "one"):
            raise ValueError("已固定多个角色，与 solo 冲突。请只固定一位角色或取消 solo")
        if self.context.has("people", "none") and ({"character","clothing","action"} & self.pinned):
            raise ValueError("no humans 与固定的人物、服装或动作冲突，请检查固定内容")
        if len(characters) == 1:
            # Never rewrite pinned traits to match catalog defaults.
            for trait in character_traits(characters[0]):
                for axis, value in facts(trait)[0].items():
                    if not self.blocked(trait):
                        self.context.axes.setdefault(axis, (value, trait))
        for group in ("clothing", "scene", "action"):
            if sum(group_for(t) == group for t in self.fixed) > 1:
                raise ValueError(f"已固定多张{LABELS[group]}卡。请保留一张，其他细节可单独固定为标签")

    def evaluate(self, tag, context, used, room):
        group = tag["type"]
        words = unique_terms([raw(tag)])
        added = words.keys() - used
        if not added or any(self.blocked(w) for w in added):
            return None
        if self.additive and group in ("scene", "composition", "lighting", "style"):
            if self.layout.clashes(added):
                return None
        trial = Context(context.axes, context.motifs)
        if group == "character":
            if next(iter(words)) in used:
                return None
            traits = list(character_traits(tag))
            gender = tag.get("gender")
            # A character's metadata describes a member, not the total head count.
            if any(self.blocked(t) for t in traits):
                return None
            if not gender and ({"1boy", "1girl"} & self.excluded or "girls" in trial.axes or "boys" in trial.axes):
                return None
            if ((gender == "1boy" and "girls" in trial.axes and "boys" not in trial.axes) or
                    (gender == "1girl" and "boys" in trial.axes and "girls" not in trial.axes)):
                return None
            traits = [t for t in traits if not (t == "1girl" and "girls" in trial.axes or
                                                 t == "1boy" and "boys" in trial.axes)]
            traits_test = Context(trial.axes, trial.motifs) if self.additive else trial
            if traits_test.add(traits):
                return None
        if group == "action" and any("Duo & Interaction" in s for s in tag.get("categories", ())):
            if trial.add(["couple"]):
                return None
        if trial.add(words):
            return None
        if len(added) > room:
            return "long"
        common = context.motifs & set().union(*(facts(w)[1] for w in words))
        score = 3 * min(len(common), 2) + min(len(words)-len(added), 2)
        if group == "character":
            score += sum(2 for t in traits if t in used)
        if group == "action" and ("clothing" in self.pools or "clothing" in self.pinned):
            for item in ("glasses", "hat", "tie", "skirt", "jacket", "gloves", "shirt", "dress", "scarf", "hood"):
                if any(w.endswith(" " + item) for w in words):
                    if not any(w == item or w.endswith(" " + item) for w in used):
                        return None
                    score += 2
        return score, trial, added

    def choose(self, group, context, used, room, reserve):
        pool = self.pools[group]
        if not pool:
            return None, "筛选后无候选"
        best = fallback = None
        too_long = False
        # Only sample a small window of the large artist/character pools. Expand
        # progressively on rare combinations so a valid filtered match isn't lost.
        window = 8 if group == "artist" else 72
        seen = set()
        while True:
            indices = (self.rng.sample(range(len(pool)), window) if window < len(pool) else range(len(pool)))
            for i in indices:
                if i in seen:
                    continue
                seen.add(i)
                tag = pool[i]
                result = self.evaluate(tag, context, used, room)
                if result == "long":
                    too_long = True
                elif result:
                    score, trial, added = result
                    score += self.rng.random() * 2
                    if tag["id"] in self.recent[group]:
                        score -= 10
                    entry = (score, tag, trial, added)
                    if len(added) <= room - reserve:
                        if best is None or score > best[0]:
                            best = entry
                    elif fallback is None or score > fallback[0]:
                        fallback = entry
            if (best is not None and best[0] >= 0) or window >= len(pool) or (room <= reserve and fallback is not None):
                break
            window *= 4
        return best or fallback, "剩余长度不足" if too_long else "无兼容项"

    def draw(self):
        if self.additive:
            return self.additive_draw()
        selected = list(self.fixed)
        self.choices, self.skipped = [], []
        context, used = self.context, set(self.base)
        groups = sorted(self.pools, key=lambda g: (g not in self.narrowed, list(LABELS).index(g)))
        if context.has("people", "none"):
            for group in ("character", "clothing", "action"):
                if group in groups:
                    groups.remove(group)
                    self.skipped.append(LABELS[group]+" · 已限定无人场景")
        for i, group in enumerate(groups):
            room = self.limit - len(used)
            reserve = sum(bool(self.pools[g]) for g in groups[i+1:])
            pick, reason = self.choose(group, context, used, room, reserve) if room else (None, "已达上限")
            if pick is None:
                self.skipped.append(LABELS[group]+" · "+reason)
                continue
            _, tag, context, added = pick
            used.update(added)
            selected.append(tag)
            self.choices.append({"group": LABELS[group], "name": tag.get("name_zh") or tag["name"]})
            last = self.recent[group]
            last.append(tag["id"])
            del last[:-max(1, min(12, len(self.pools[group]) - 1))]
        if not self.choices and not any(effective_prompt(v, self.negative).strip(" ,，\n")
                                        for v in [*tag_values(self.fixed), self.extra]):
            raise ValueError("没有可用的搭配。"+("，".join(self.skipped) or "请开启随机类别或固定标签"))
        return selected

    def wardrobe_and_pose(self, context, used, remaining, selected, groups):
        """Fund an outfit and compatible poses together, then reclaim unused space."""
        options = outfit_candidates(self, context, used) if "clothing" in groups else []
        has_actions = "action" in groups
        seats = sum(bool(self.actions[r]) for r in self.regions) if has_actions else 0
        # At least one main garment if possible. At one remaining field alternate
        # between the two groups instead of permanently privileging apparel.
        first = bool(options) and (remaining > 1 or self.served["clothing"] < self.served["action"])
        reserve = min(seats, max(0, remaining - int(first)))
        pending = []

        def commit(item, space):
            nonlocal remaining
            slot, label, word = item
            needs_frame = (slot in ("feet", "barefoot") and not self.layout.crop
                           and not self.layout.hide_feet and not self.blocked("full body")
                           and (has_actions or len(self.parts) > 1))
            if space <= 0:
                return False
            if needs_frame:
                if space >= 2:
                    framing = token("full body", "全身")
                    framing["source_group"] = "composition"
                    selected.append(framing)
                    used.add("full body")
                    self.choices.append({"group":"构图", "name":"全身", "word":"full body"})
                    remaining -= 1
                elif self.wear["feet"] == "auto" and "clothing" not in self.narrowed:
                    return False
            zh = self.translations.get(word, "")
            selected.append(token(word, zh))
            used.add(word)
            self.choices.append({"group":label, "name":zh or word, "word":word})
            self.remember(slot, word, 6)
            self.served[slot] += 1
            remaining -= 1
            return True

        # Leave room for all requested body regions. Only committed items
        # can satisfy a pose such as "adjusting eyewear".
        for item in options:
            if not commit(item, remaining - reserve):
                pending.append(item)
        if has_actions:
            before = len(selected)
            choose_actions(self, context, used, remaining, selected)
            added = len(selected) - before
            self.served["action"] += int(added > 0)
            remaining -= added
        # No reroll of earlier items and no duplicate if a gesture did not fit.
        omitted = 0
        for item in pending:
            if not commit(item, remaining):
                omitted += 1
                self.skipped.append(item[1] + (" · 缺少全身构图位置" if remaining else " · 已达上限"))
        self.served["clothing"] += int(len(options) > omitted)

    def additive_draw(self):
        selected = list(self.fixed)
        self.choices, self.skipped = [], []
        context, used = self.context, set(self.constraints)
        self.skip_wear = set(self.nonwear)
        self.skip_moves = set(self.nonaction)
        self.layout = Composition.read(used, self.blocked)
        groups = [g for g in self.pools if self.counts.get(g)]
        requested = dict(self.counts)
        if context.has("people","none"):
            for group in ("character","clothing","action"):
                if group in groups:
                    groups.remove(group)
                    self.skipped.append(LABELS[group]+" · 已限定无人场景")
        if "character" in groups:
            capacity = 1 if context.has("size","one") else self.subject_limit
            if capacity is not None:
                requested["character"] = min(requested["character"],max(0,capacity-len(self.characters)))
            if requested["character"]!=self.counts["character"]:
                self.skipped.append("角色 · 依照已有角色和人数要求，最多追加 "+str(requested["character"])+" 位")
        # Artists cost a single field each. Select the background before clothes
        # so that its motifs inform the pieces, then pose the assembled subject.
        def room():
            return self.limit-self.base_size-(len(used)-len(self.constraints))

        # Protect later groups from the old "best fallback" that consumed
        # every remaining field. A card must fit as a whole.
        early = [g for g in ("artist","character","scene","style","lighting","composition")
                 if g in groups and requested[g] and self.pools[g]]
        for g in groups:
            if requested[g] and g not in ("action","clothing") and not self.pools[g]:
                self.skipped.append(LABELS[g]+" · 筛选后无候选")
        poses = sum(bool(self.actions[r]) for r in self.regions) if "action" in groups else 0
        body = (["action"] if poses else []) + (["clothing"] if "clothing" in groups and self.wardrobe else [])
        for pos, group in enumerate(early):
            later = body + early[pos+1:]
            for i in range(requested[group]):
                # The first complete pick in a group takes precedence over
                # repeats. Rotate even across groups when the budget is tiny.
                queue = sorted(later + ([group] if not i else []), key=self.served.__getitem__)
                protected = set(queue[:room()]) - {group}
                budget = room() - len(protected)
                reserve = max(0, poses - 1) if "action" in protected else 0
                if i:
                    budget = max(0, budget - reserve)
                    reserve = 0
                pick, reason = self.choose(group,context,used,budget,reserve) if budget else (None,"已达上限")
                if pick is None:
                    self.skipped.append(f"{LABELS[group]} · 追加 {i}/{requested[group]}，{reason}")
                    break
                _, tag, context, added = pick
                if group in ("character","artist","scene"):
                    self.skip_wear.update(added)
                    self.skip_moves.update(added)
                used.update(added)
                self.layout = Composition.read(used, self.blocked)
                selected.append(tag)
                self.choices.append({"group":LABELS[group],"name":tag.get("name_zh") or tag["name"],
                                     "word":raw(tag)})
                if i == 0:
                    self.served[group] += 1
                self.remember(group,tag["id"],min(12,len(self.pools[group])-1))
        if "clothing" in groups or "action" in groups:
            self.wardrobe_and_pose(context, used, room(), selected, groups)
        return selected

    def compose(self, selected):
        if self.additive:
            # Never re-sort, deduplicate, or re-insert fields the user removed
            # from their editor. Only newly drawn text is normalized.
            additions = unique_terms(raw(t) for t in selected[len(self.fixed):])
            appended = ", ".join(v for k,v in additions.items() if k not in self.constraints and not self.blocked(k))
            source = join_tail(self.source,appended)
            count = sum(1 for _ in terms(effective_prompt(source, self.negative, self.fixed)))
            if not count:
                raise ValueError("没有可用的正向词，请选择标签或开启随机追加")
        else:
            ordered = unique_terms([self.prefix, *tag_values(selected), self.extra])
            source = ", ".join(self.base.get(k, v) for k, v in ordered.items())
            count = len(unique_terms([effective_prompt(source, self.negative, self.fixed)]))
            appended = ""
        if count > self.limit:
            raise ValueError(f"提示词超过 {self.limit} 项，请重新试搭")
        summary = {"seed": self.seed, "count": count, "limit": self.limit, "fixed_count": self.base_size,
                   "choices": self.choices, "notes": self.notes + self.skipped, "appended": appended}
        if self.additive:
            summary["requested"] = {"counts":dict(self.counts), "clothing_parts":list(self.parts),
                                    "action_parts":list(self.regions), "outfit":dict(self.wear)}
        return source, summary
