"""Action-only constraints. A body region is a drawing pool, not a conflict key."""
from dataclasses import dataclass
from .prompting import _conflict_key, _fields


REGIONS = {"upper": "上半身", "lower": "下半身", "whole": "整体"}


def words(s):
    return frozenset(s.split("|"))


LOWER = words("convenient leg|toe-point|crossed legs|indian style|kneeling|leg lift|legs up|seiza|sitting|"
              "spread legs|squatting|wariza|yokozuwari|sitting on lap|straddling|one knee|butterfly sitting|"
              "figure four sitting|lotus position|sitting on person|thigh straddling|upright straddle|standing|"
              "legs apart|standing on one leg|crossed ankles|leg up|knees to chest|outstretched leg|split")
WHOLE = words("caramelldansen|carrying over shoulder|cuddling|glomp|lifted by another|lifted by self|"
              "carry me|saturday night fever|ohikaenasutte|curtsey|victory pose|all fours|fetal position|"
              "fighting stance|hugging own legs|lying|on stomach|princess carry|top-down bottom-up|"
              "zombie pose|back-to-back|bowing|on back|on side|reclining|the pose|balancing|crawling|"
              "jumping|running|walking|wallwalking|prostration|chest stand|cowering|crucifixion|faceplant|"
              "battoujutsu stance|full scorpion|stretching|superhero landing|handstand|headstand|yoga|"
              "scorpion pose|folded|legs over head|pigeon pose|standing split|watson cross")
HEAD = words("head tilt|head back|head down|yawning|hair flip|smelling flower|convenient head")
TORSO = words("arched back|bent over|leaning forward|humpbacked|leaning|leaning back|leaning to the side|"
              "slouching|twisted torso|shrugging")
# Support requirements are intersected across all chosen actions. For example,
# waving permits any stance, while resting both hands on knees needs bent legs.
SITTING = "sitting|indian style|seiza|wariza|yokozuwari|lotus position|butterfly sitting|figure four sitting|sitting on lap|sitting on person"
REQUIRES = {
    "sit": SITTING,
    "stand": "standing|standing on one leg|fighting stance|bowing|curtsey|saturday night fever|standing split",
    "kneel": "kneeling|one knee|seiza|superhero landing",
    "squat": "squatting|cowering",
    "lie": "lying|on stomach|on back|on side|fetal position|faceplant|legs over head|the pose",
    "moving": "running|walking|jumping|wallwalking",
    "inverted": "handstand|headstand|chest stand|scorpion pose|full scorpion",
    "four": "all fours|crawling|prostration|top-down bottom-up",
    "sit/lie": "hugging own legs|reclining|knees to chest|legs up",
    "stand/sit/lie": "crossed legs|crossed ankles",
    "sit/squat/kneel": "hands on own knees|hand on own knee|hands on feet|arm support",
    "stand/lie/sit/moving": "leg lift|leg up|outstretched leg",
    "stand/lie/sit/kneel/squat": "legs apart|spread legs",
    "kneel/sit": "pigeon pose|straddling|thigh straddling|upright straddle",
    "stand/sit": "princess carry|carrying over shoulder|back-to-back|leaning|leaning back",
}
SUPPORT = {w: frozenset(s.split("/")) for s, values in REQUIRES.items() for w in words(values)}
SUPPORT["seiza"] = frozenset(("sit", "kneel"))
SUPPORT["toe-point"] = frozenset(("stand", "sit", "lie", "moving"))
SUPPORT["balancing"] = SUPPORT["victory pose"] = frozenset(("stand",))
SUPPORT["stretching"] = frozenset(("stand", "sit", "lie", "kneel"))
SUPPORT["bent over"] = SUPPORT["leaning forward"] = frozenset(("stand","sit","kneel","squat"))
SUPPORT["carry me"] = frozenset(("stand",))
SUPPORT["glomp"] = frozenset(("stand", "moving"))
# These are choreographed poses, not a free torso or a spare pair of legs.
# The search can still pick a different whole-body action to fill three slots.
COMPLETE_POSES = words("crucifixion|full scorpion|saturday night fever|ohikaenasutte|handstand|headstand|"
                       "chest stand|standing split|scorpion pose|caramelldansen|battoujutsu stance|"
                       "watson cross|superhero landing|pigeon pose|the pose|fetal position|prostration|"
                       "faceplant|folded|legs over head|yoga|zombie pose|split")
# Some records are filed under gestures or posture, even though an action
# needs a second participant. Also recognize their aliases on fixed chips.
PARTNER_ACTIONS = words("fist bump|pinky swear|high five|holding hands|handshake|shaking hands|"
                        "neck biting|necking|kissing neck|arm around neck|arms around neck|"
                        "carrying over shoulder|carry me|hugging another|thigh straddling|"
                        "sitting on lap|sitting on person|arm hug|princess carry|glomp|back-to-back|cuddling|"
                        "noogie|feeding|lifted by another|arm held back|arm grab")
AMBIGUOUS = words("w|holding|grabbing|tying|lifted by self|carrying under arm|holding strap|hand glasses")
EVERYDAY = words("standing|sitting|standing on one leg|kneeling|crossed legs|crossed ankles|legs apart|"
                 "waving|head tilt|arms crossed|arms behind back|arms at sides|hand on hip|hand on own cheek|"
                 "hand in hair|shading eyes|holding flower|adjusting hair|thumbs up|hands on hips|salute|"
                 "outstretched arm|outstretched hand|pointing|hands behind back|smelling flower|"
                 "own hands clasped|shushing|hair flip|head down|head back|hand up|hand on own chest|"
                 "stretching|bowing|walking|jumping|reclining|lying|running")
BOTH_ARMS = words("all fours|handstand|headstand|chest stand|crawling|hugging own legs|princess carry|"
                  "fetal position|prostration|fighting stance|carrying over shoulder|superhero landing|"
                  "faceplant|zombie pose|curtsey|caramelldansen|crucifixion|the pose|scorpion pose|"
                  "victory pose|saturday night fever|battoujutsu stance|full scorpion")
BOTH_LEGS = words("handstand|headstand|chest stand|crawling|all fours|fetal position|hugging own legs|"
                  "prostration|standing split|superhero landing|running|walking|wallwalking|scorpion pose|"
                  "pigeon pose|the pose|top-down bottom-up|legs over head|curtsey|fighting stance")
LEG_SHAPE = words("crossed legs|crossed ankles|spread legs|legs apart|legs up|leg up|leg lift|knees to chest|"
                  "outstretched leg|standing on one leg|split|toe-point")
# Stance alone cannot distinguish a balanced bow from a one-legged one.
BALANCE = words("bowing|balancing|victory pose|curtsey|fighting stance|princess carry|carrying over shoulder|carry me|glomp")
UNSTEADY = words("crossed ankles|crossed legs|standing on one leg|toe-point|leg up|leg lift|outstretched leg")
TRAVEL = words("running|walking|jumping|wallwalking|glomp")
STILL = words("standing|sitting|one knee|kneeling|squatting|reclining|on side|on stomach|on back|lying")
# Specific props, costume changes and choreographed poses are available
# via search. In automatic mixes prefer gestures that stand on their own.
GENERAL = EVERYDAY | words(
    "arms up|arm up|spread arms|outstretched arms|reaching|beckoning|hand on own face|"
    "hair tucking|hair twirling|hand on own head|hand on own shoulder|hand on own forehead|"
    "hand to own mouth|hands on own knees|hand on own knee|hands on own face|heart hands|"
    "finger heart|rubbing eyes|yawning|hand in pocket|hands in pockets|clenched hand|"
    "cupping hands|open hand|pointing up|head rest|leaning forward|leaning back|leaning to the side|"
    "handshake|holding hands|fist bump|high five|arm hug|back-to-back|glomp|carry me|cuddling|"
    "one knee|squatting|seiza|outstretched leg|toe-point|lotus position|on side|on back|on stomach|"
    "hugging own legs|balancing|victory pose|curtsey|jumping|sitting|standing")
RELAXED = words("head tilt|hand on own cheek|rubbing eyes|yawning|arms behind head|leaning back|"
                "hand in hair|head rest|sitting|crossed legs|crossed ankles|kneeling|seiza|"
                "stretching|reclining|lying|on side|on back")
# Catalog aliases are search terms. Do not emit contradictory variants such as
# crossed legs (sitting), crossed legs (lying) in a single generated prompt.
CANONICAL = {"crossed arms": "arms crossed", "all fours": "on all fours", "leg up": "leg lift"}
NOT_MOVES = words("armpits|through clothes|convenient leg|convenient arm|convenient head|armpit peek|hand on another's|heart tail|heart tail duo")


@dataclass(frozen=True)
class Move:
    name: str
    region: str
    uses: frozenset
    support: frozenset
    duo: bool = False


def describe(name, duo=False):
    region = "lower" if name in LOWER else "whole" if name in WHOLE else "upper"
    if region == "upper":
        uses = {"head" if name in HEAD else "torso" if name in TORSO else "arms"}
    elif region == "lower":
        uses = {"shape" if name in LEG_SHAPE else "stance"}
    else:
        uses = {"whole"}
    if name in BOTH_ARMS:
        uses.add("arms")
    if name in BOTH_LEGS:
        uses.add("shape")
    if name in ("carry me", "glomp", "cuddling"):
        uses.add("arms")
    if name == "glomp":
        uses.update(("torso", "shape"))
    if name in {"bowing","fetal position","all fours","crawling","handstand","headstand","prostration",
                "on stomach","on back","on side","reclining","stretching","cowering"}:
        uses.add("torso")
    if name in {"headstand","faceplant","prostration","head rest"}:
        uses.add("head")
    if name in {"indian style","wariza","seiza","yokozuwari","lotus position","figure four sitting","butterfly sitting","one knee"}:
        uses.add("shape")
    return Move(CANONICAL.get(name, name),region,frozenset(uses),SUPPORT.get(name,frozenset()),
                duo or name in PARTNER_ACTIONS)


def action_index(items):
    lookup = {}
    for item in items:
        if item.get("type") != "action":
            continue
        names = [_conflict_key(v) for _,v in _fields(item["raw"]) if v.strip()]
        if not names or names[0] in NOT_MOVES:
            continue
        duo = any("Duo & Interaction" in c for c in item.get("categories", ()))
        duo |= any(name in PARTNER_ACTIONS for name in names)
        duo |= any(key in names[0] for key in ("another", "duo", "trio", "on lap", "on person"))
        move = describe(names[0],duo)
        for name in [move.name,*names]:
            lookup.setdefault(name, move)
    # Useful aliases from single chips and handwritten prompts.
    for key, name in (("sitting on chair","sitting"), ("sitting on bed","sitting"),
                      ("sitting on floor","sitting"), ("standing on two legs","standing"),
                      ("legs crossed","crossed legs"), ("hands crossed","arms crossed")):
        if name in lookup:
            lookup[key] = lookup[name]
    return lookup


def compatible(move, active):
    support = move.support
    for prior in active:
        if move.name in COMPLETE_POSES or prior.name in COMPLETE_POSES:
            return False
        if prior.name == move.name or prior.uses & move.uses:
            return False
        if move.duo and prior.duo:
            return False
        pair = {move.name, prior.name}
        if (pair & BALANCE and pair & UNSTEADY) or (pair & TRAVEL and pair & STILL):
            return False
        if prior.support:
            support = support & prior.support if support else prior.support
            if not support:
                return False
    return True


def action_groups(items, lookup):
    groups = {region:[] for region in REGIONS}
    seen = set()
    for tag in items:
        phrase = next((s for _,s in _fields(tag["raw"]) if s.strip()),"")
        move = lookup.get(_conflict_key(phrase))
        if move and move.name not in seen:
            groups[move.region].append((move,tag))
            seen.add(move.name)
    return groups


def choose_actions(plan, context, used, room, chosen):
    """Try entire combinations; a bad first upper-body draw must not starve legs."""
    current = {plan.moves[key] for key in used-plan.skip_moves if key in plan.moves}
    avoid = {plan.moves[key] for key in plan.excluded if key in plan.moves}
    regions = list(plan.regions)
    single = context.has("size","one") or "solo" in used or getattr(plan, "subject_limit", None) == 1
    automatic = "action" not in getattr(plan,"narrowed",())
    paired = (context.has("size","many") or (getattr(plan, "subject_limit", None) or 0) > 1
              or len(getattr(plan, "characters", ())) > 1 or any(m.duo for m in current))
    layout = getattr(plan, "layout", None)
    pools = {}
    for region in regions:
        pool = []
        for move,tag in plan.actions[region]:
            if move in avoid or plan.blocked(move.name) or not compatible(move, current):
                continue
            if move.duo and (single or (automatic and not paired)):
                continue
            if layout and not layout.allows_pose(move, automatic):
                continue
            if automatic and (move.name in AMBIGUOUS or move.name.startswith("\\") or
                              single and move.name in {"straddling","upright straddle"}):
                continue
            if automatic and move.name not in GENERAL:
                continue
            if "safe" in used and any(k in move.name for k in
                    ("panties","underwear","undressing","condom","genital","testicles","breast","handjob",
                     "through clothes","fellatio","cunnilingus","penetration","shocker","on own ass","on ass")):
                continue
            if any(plan.blocked(_conflict_key(part)) for _,part in _fields(tag["raw"])):
                continue
            # Clothing adjustments are usable only if the referenced item exists.
            if any(move.name.startswith(ref+" ") and not any(k==ref or k.endswith(" "+ref) for k in used)
                   for ref in ("skirt","dress","kimono","necktie","bikini","hat")):
                continue
            if move.name=="adjusting legwear" and not any(k.endswith(("socks","pantyhose","stockings","thighhighs")) for k in used):
                continue
            if move.name=="adjusting eyewear" and not any(k.endswith(("glasses","eyewear","goggles")) for k in used):
                continue
            pool.append((move,tag))
        plan.rng.shuffle(pool)
        if automatic:
            preferred = RELAXED if layout and layout.resting else EVERYDAY
            if preferred is RELAXED or plan.rng.random() < .65:
                pool.sort(key=lambda x: x[0].name not in preferred)
        pool.sort(key=lambda x: x[0].name in plan.recent[region])
        pools[region] = pool
    # With enough room, start with scarce poses. Under pressure give each
    # requested region a turn across the batch, including the large upper pool.
    served = getattr(plan, "served", {})
    if room < sum(bool(pools[r]) for r in regions):
        order = sorted(regions, key=lambda r: served.get(r, 0))
    else:
        order = sorted(regions, key=lambda r: len(pools[r]))
    best = {}
    goal = min(room,sum(bool(pools[r]) for r in regions))

    def visit(i, picks):
        nonlocal best
        if len(picks)>len(best):
            best = picks.copy()
        if len(best)>=goal or len(picks)+len(order)-i<=len(best):
            return
        region = order[i]
        for move,tag in pools[region]:
            if compatible(move,[*current,*(m for m,_ in picks.values())]):
                picks[region] = move,tag
                visit(i+1,picks)
                del picks[region]
                if len(best)>=goal:
                    return
        visit(i+1,picks)

    visit(0,{})
    for region in regions:
        label = REGIONS[region]+"动作"
        if region not in best:
            why = ("筛选后无候选" if not plan.actions[region] else
                   "与构图、人数或已有动作不符" if not pools[region] else
                   "已达上限" if room<=len(best) else "没有相容的动作")
            plan.skipped.append(label+" · "+why)
            continue
        move,tag = best[region]
        chosen.append({**tag, "raw":move.name})
        used.add(move.name)
        plan.choices.append({"group":label,"name":tag.get("name_zh") or tag["name"],"word":move.name})
        plan.remember(region,move.name,8)
        served[region] = served.get(region, 0) + 1
