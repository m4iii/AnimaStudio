"""Build one outfit from the filtered local clothing vocabulary, never concatenate cards."""
from collections import defaultdict
from urllib.parse import quote

from .prompting import _conflict_key, _fields
from .mix_composition import color, hue

PARTS = {"top":"上装", "bottom":"下装", "legs":"腿袜", "feet":"鞋履", "head":"头饰", "accent":"配饰"}
STYLES = ("mix", "separates", "dress", "maid", "none")
SOCKS = ("auto", "white", "black", "short", "bare")
SHOES = ("auto", "shoes", "off", "barefoot")
NOUNS = {
    "head": "hat|beret|cap|beanie|hair bow|hairclip|hair flower|hair ribbon|hairband|headband|hair ornament|maid headdress|crown|sun hat|witch hat|headwear",
    "top": "blouse|shirt|t-shirt|sweater|cardigan|hoodie|crop top|tank top|camisole|jacket|coat|sweatshirt|turtleneck|blazer|vest|top|poncho|tunic|pullover",
    "bottom": "skirt|miniskirt|pants|shorts|jeans|trousers|culottes|sweatpants|short shorts|long skirt|pleated skirt",
    "dress": "dress|gown|sundress|kimono|yukata|jumpsuit|overalls|cheongsam|uniform|leotard|swimsuit|bikini|bodysuit|serafuku|suit|romper",
    "maid": "maid|maid dress|maid outfit",
    "legs": "thighhighs|stockings|socks|pantyhose|tights|kneehighs|leggings|legwear|ankle socks|knee socks|thighhigh",
    "feet": "shoes|boots|footwear|sandals|heels|high heels|loafers|sneakers|slippers|flats|mary janes|pumps|geta|flip-flops",
    "accent": "necktie|bowtie|scarf|choker|necklace|earrings|pendant|brooch|bracelet|gloves|apron|belt|bow tie",
}
BY_NOUN = {name:slot for slot,items in NOUNS.items() for name in items.split("|")}
COLORS = "black white gray grey red pink purple green blue yellow orange brown navy silver gold aqua beige tan ivory".split()
# Only sample self-contained pieces. The rest of a raw card can describe anatomy,
# pose, framing, or other unselected parts and must never be pulled along.
MODIFIERS = set(COLORS + ("long short mini pleated plaid flared frilled layered striped floral polka dot summer winter "
    "rain formal casual sport sports athletic oversized cropped collared sailor sleeveless ribbed knitted knit denim "
    "leather fur lace evening cocktail ballroom wedding china chinese hooded puffy puff loose buttoned button-up "
    "ankle knee thigh high heeled heel platform combat sneakers wide brim school military maid sun witch hair "
    "elbow fingerless round heart silk wool woolen off-shoulder off shoulder high-waist dark light pastel frilly").split())
FIXED = {"barefoot":"barefoot", "bare feet":"barefoot", "no shoes":"off", "shoeless":"off",
         "bare foot":"barefoot", "barefeet":"barefoot", "without shoes":"off", "sockless":"bare",
         "bare legs":"bare", "no socks":"bare", "no legwear":"bare", "no footwear":"off",
         "nude":"none", "naked":"none", "no clothes":"none", "completely nude":"none",
         "topless":"no-top", "no shirt":"no-top", "bottomless":"no-bottom", "no pants":"no-bottom"}
BLOCKS = {"dress":{"top","bottom"}, "maid":{"top","bottom"}, "barefoot":{"legs","feet"},
          "bare":{"legs"}, "off":{"feet"}, "none":set(PARTS), "no-top":{"top"}, "no-bottom":{"bottom"}}
ALIASES = {"white":"白丝", "black":"黑丝", "short":"短袜", "bare":"光腿", "barefoot":"光脚",
           "off":"不穿鞋", "shoes":"穿鞋", "maid":"女仆装", "dress":"连衣装", "none":"不穿衣物"}


def piece(word, sample=False):
    if word in FIXED:
        return FIXED[word]
    parts = word.split()
    for n in (2,1):
        if len(parts)<n:
            continue
        slot = BY_NOUN.get(" ".join(parts[-n:]))
        if slot and (not sample or set(parts[:-n]) <= MODIFIERS):
            return slot
    return ""


def foot_constraints(word):
    # Shoeless says nothing about socks. Barefoot makes both slots unavailable.
    slot = piece(word)
    if slot == "barefoot":
        return {"shod":"no", "legwear":"no"}
    if slot in ("off", "feet"):
        return {"shod":"no" if slot == "off" else "yes"}
    if slot in ("bare", "legs"):
        return {"legwear":"no" if slot == "bare" else "yes"}
    return {}


def wardrobe_pool(cards):
    pools = defaultdict(dict)
    for card in cards:
        for _,word in _fields(card["raw"]):
            key = _conflict_key(word)
            slot = piece(key, sample=True)
            if slot in NOUNS or slot == "barefoot":
                pools[slot].setdefault(key, card["id"])
    return pools


def occupancy(keys):
    occupied = {}
    for key in keys:
        slot = piece(key)
        if slot:
            for part in BLOCKS.get(slot,(slot,)):
                occupied.setdefault(part,key)
    return occupied


def token(word, zh=""):
    return {"type":"tag","name":word,"raw":word,"name_zh":zh,"source_group":"clothing",
            "source":"Prompt Tags","id":"prompt-tag-"+quote(word, safe="~()*!.'-")}


def candidates(pools, slot, option):
    if slot == "barefoot":
        return pools.get("barefoot",{})
    if slot in ("bare","off","none"):
        return [{"bare":"bare legs","off":"no shoes","none":"nude"}[slot]]
    options = pools.get(slot,{})
    if option in ("white","black"):
        return [w for w in options if w.startswith(option+" ") and w.endswith(("thighhighs","pantyhose","stockings"))]
    if option == "short":
        return [w for w in options if w.endswith("socks") and "knee" not in w]
    if slot == "dress":
        return [w for w in options if w.endswith(("dress","gown"))]
    return options


def fits_setting(slot, word, used, context, layout):
    """Automatic accents need a reason to be in the outfit."""
    if layout.resting:
        if slot == "head" and not word.endswith(("hairband", "headband", "hairclip", "hair bow", "hair ribbon", "hair flower")):
            return False
        if slot == "accent" and not word.endswith(("earrings", "necklace", "pendant", "bracelet", "choker")):
            return False
        if word.endswith(("coat", "jacket", "vest", "uniform", "suit", "gown")):
            return False
    if word.endswith("apron") and not ({"maid", "kitchen", "cooking", "baking", "cafe"} & used):
        return False
    if "military" in word and not ({"military", "military uniform", "uniform"} & used):
        return False
    if word.endswith(("witch hat","crown")) and "fantasy" not in context.motifs:
        return False
    if word.endswith(("necktie", "bowtie", "bow tie")) and not any(
            k.endswith(("shirt","blouse","suit","uniform","vest","blazer")) for k in used):
        return False
    if word.endswith("belt") and (layout.crop == "upper" or not any(
            k.endswith(("skirt","pants","jeans","shorts","dress","trousers")) for k in used)):
        return False
    if context.has("climate", "hot") and word.endswith(("coat","scarf","sweater","fur hat","boots")):
        return False
    if context.has("climate", "cold") and word.endswith(("sandals","shorts","tank top")):
        return False
    return True


def outfit_candidates(plan, context, used):
    """Build a coherent, ordered outfit without spending the pose budget."""
    used = used.copy()
    options = []
    accents = {color(w) for w in used if piece(w) and hue(w)}
    prefs = plan.wear
    parts = set(plan.parts)
    busy = occupancy(used-plan.skip_wear)
    pools = plan.wardrobe
    style, socks, shoes = prefs["style"], prefs["legs"], prefs["feet"]
    show_legs = ("legs" in parts and socks in ("white","black","bare") or
                 any(piece(k) in ("bare","legs") and not k.endswith("socks") for k in used))
    if style == "none":
        # Explicit opt-in only. Never infer undress from an empty or filtered slot.
        named = "character" in plan.pinned or "character" in plan.pools
        adult = used & {"adult","adult woman","adult man","adult female","adult male","mature female","mature male"}
        blocked = {"photorealistic","photo","realistic","safe","child","young","underage","teen","loli","shota","clothed"}
        if named or not adult or used & blocked or busy:
            plan.skipped.append("不穿衣物 · 限明确成年的原创插画，且原词不能含服装、角色或写实等冲突条件")
            return []
        slots = [("none", "none")]
    else:
        slots = []
        both = {"top","bottom"} <= parts and not ({"top","bottom"} & busy.keys())
        if style in ("dress","maid") and not both:
            plan.skipped.append(ALIASES[style]+" · 需要同时留出上下装")
            parts -= {"top","bottom"}
        if style=="mix" and both:
            outfit_types = ["separates"]*3 + ["dress"]*2
            if not plan.layout.resting:
                outfit_types.append("maid")
            style = plan.rng.choice([s for s in outfit_types if pools.get(s if s!="separates" else "top")] or ["separates"])
        if both and style in ("dress","maid"):
            slots.append((style,style))
            parts -= {"top","bottom"}
        if "feet" in parts and shoes=="barefoot":
            if "legs" in parts and socks not in ("auto","bare"):
                plan.skipped.append("光脚 · 与指定腿袜冲突")
                parts.remove("feet")
            else:
                slots.append(("barefoot","barefoot"))
                parts -= {"legs","feet"}
        elif ("feet" in parts and shoes=="auto" and "legs" in parts and socks=="auto"
              and not ({"legs","feet"} & busy.keys()) and pools.get("barefoot")
              and not plan.layout.garment_reason("feet", True)
              and not context.has("climate","cold") and plan.rng.random() < (.55 if "coast" in context.motifs else .15)):
            slots.append(("barefoot","auto"))
            parts -= {"legs","feet"}
        for part in PARTS:
            if part in parts:
                option = prefs.get(part,"auto")
                slots.append((option if option in ("bare","off") else part, option))

    # Fill explicitly selected options first. Then cover the main outfit
    # before secondary details. Rotate accessories that lost a slot last time.
    def priority(item):
        slot, option = item
        if (slot in ("feet","legs","off","bare","barefoot") and option != "auto"
                or slot in ("dress","maid") and prefs["style"] != "mix"):
            return (0, 0)
        if slot in ("dress","maid","top","bottom","none"):
            return (1, plan.served[slot])
        return (2, plan.served[slot])

    slots.sort(key=priority)
    for slot, option in slots:
        needs = BLOCKS.get(slot,{slot})
        label = PARTS.get(slot,ALIASES.get(slot,slot))
        if needs & busy.keys():
            reason = next(busy[s] for s in PARTS if s in busy and s in needs)
            plan.skipped.append(label+" · 已有 "+reason)
            continue
        automatic = ("clothing" not in plan.narrowed and
                     (option == "auto" or slot in ("dress", "maid") and prefs["style"] == "mix"))
        reason = plan.layout.garment_reason(slot, automatic)
        if reason:
            plan.skipped.append(label+" · "+reason)
            continue
        best = None
        for word in candidates(pools,slot,option):
            if automatic and not fits_setting(slot, word, used, context, plan.layout):
                continue
            if plan.layout.crop == "face" and slot == "accent" and not word.endswith(("earrings","choker","necklace")):
                continue
            if word in used or plan.blocked(word) or any(word.endswith(" "+n) for n in plan.excluded if n in BY_NOUN):
                continue
            if "maid" in word and slot not in ("maid",) and "maid" not in used:
                continue
            if slot=="bottom" and show_legs and word.endswith(("pants","jeans","trousers")):
                continue
            if slot=="legs" and any(key.endswith(("pants","jeans","trousers")) for key in used) and not word.endswith("socks"):
                continue
            if (slot=="top" and word.endswith(("sweater","coat","jacket","hoodie")) and "sleeveless" in used):
                continue
            trial, matches = plan.fit_word(context,word)
            if trial is None:
                continue
            score = 2*matches + plan.rng.random()*2 + plan.layout.color_score(word, accents)
            if word in plan.recent[slot]:
                score -= 4
            if "maid" in used and word in ("maid headdress","white apron","maid apron","black shoes","mary janes"):
                score += 5
            if style=="maid" and slot=="legs" and word.startswith(("white ","black ")):
                score += 1
            if best is None or score>best[0]:
                best = (score, word, trial)
        if best is None:
            if option=="auto" and slot=="barefoot":
                slots.extend([("legs","auto"),("feet","auto")])
            elif slot in ("dress","maid") and prefs["style"]=="mix":
                slots.extend([("top","auto"),("bottom","auto")])
            else:
                plan.skipped.append(label+" · 无相容的候选")
            continue
        _, word, context = best
        options.append((slot, label, word))
        if hue(word):
            accents.add(color(word))
        used.add(word)
        busy.update(dict.fromkeys(needs,word))
    return options
