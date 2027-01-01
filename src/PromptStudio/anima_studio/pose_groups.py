"""One browse category per pose card. Original categories still drive the mixer."""

GESTURE = "手势与指向 (Hand gestures)"
ARM = "手臂与手位 (Hands & arms)"
TORSO = "头部与躯干 (Head & torso)"
LEG = "腿部与伸展 (Legs & stretches)"
STAND = "站立与移动 (Standing & motion)"
SIT = "坐姿与跪蹲 (Sitting & kneeling)"
LIE = "卧姿与趴姿 (Lying & prone)"
WEAR = "服饰与发型 (Clothes & hair)"
PROP = "持物与道具 (Props & holding)"
DAILY = "日常行为 (Daily actions)"
DUO = "多人互动 (Interaction)"
POSE = "招牌姿势 (Signature poses)"
CONTACT = "亲密动作 (Intimacy)"

# Keep nearby movements together even when the library grows.
ORDER = (STAND, SIT, LIE, TORSO, ARM, GESTURE, LEG, DAILY, WEAR, PROP, DUO, POSE, CONTACT)

# The sidebar, word directory and scroll rail use these same parent sections.
BROWSE_SECTIONS = (
    ("基础姿势", "Basic poses", (SIT, LIE, TORSO)),
    ("手势", "Hand gestures", (GESTURE,)),
    ("手臂姿势", "Arm poses", (ARM,)),
    ("腿部姿势与移动", "Legs and motion", (LEG, STAND)),
    ("日常行为", "Daily actions", (DAILY, WEAR)),
    ("物体互动", "Object interaction", (PROP,)),
    ("多人互动", "Interaction", (DUO, CONTACT)),
    ("招牌动作", "Signature poses", (POSE,)),
)

# Match the subject of the action first. A prop held by someone differs
# from holding someone's hand. A named sign differs from a hand position.
_BY_SOURCE = {
    "手势与手臂": GESTURE, "站立与动态": STAND, "坐姿": SIT,
    "卧姿与趴姿": LIE, "道具与携物": PROP, "整理服饰与发型": WEAR,
    "双人与互动": DUO, "日常与其它": DAILY,
}

_OVERRIDES = {
    GESTURE: (
        "paw pose", "claw pose", "shadow puppet", "slit throat (gesture)", "pinky out",
        "fox shadow puppet", "inward v", "shaka sign", "middle w", "money gesture",
        "fig sign", "shocker (gesture)", "kuji-in", "akanbe", "heart arms",
    ),
    ARM: (
        "armpits", "armpit peek", "outstretched hand", "crossed arms", "convenient arm",
        "flapping", "reaching", "presenting armpit", "belly grab", "grabbing",
        "spread arms", "outstretched arm", "outstretched arms",
    ),
    TORSO: (
        "convenient head", "shrugging", "bent over", "leaning forward", "humpbacked",
        "head back", "bowing", "leaning", "leaning back", "leaning to the side",
        "head rest", "head tilt", "head down", "cowering", "slouching", "twisted torso",
        "arched back", "folded",
    ),
    LEG: (
        "convenient leg", "toe-point", "legs up", "spread legs", "legs apart", "stretching",
        "full scorpion", "yoga", "scorpion pose", "crossed ankles", "leg up", "knees to chest",
        "legs over head", "outstretched leg", "split", "pigeon pose", "leg lift",
        "standing split", "chest stand", "hugging own legs",
    ),
    DAILY: ("curtsey",),
    LIE: ("top-down bottom-up", "reclining", "prostration", "faceplant"),
    WEAR: ("open dress", "hat tip", "necktie grab", "presenting panties"),
    PROP: ("carrying under arm", "carrying over shoulder", "holding strap", "sheet grab"),
    DUO: (
        "arm hug", "arm around neck", "arms around neck", "arm grab", "holding hands",
        "fist bump", "high five", "noogie", "pinky swear", "back-to-back", "feeding",
    ),
    POSE: (
        "caramelldansen", "bunny pose", "tsuki ni kawatte oshioki yo", "kamina pose",
        "saturday night fever", "ohikaenasutte", "air guitar", "heart tail", "victory pose",
        "zombie pose", "the pose", "watson cross", "crucifixion", "shoujo kitou-chuu",
    ),
    CONTACT: (
        "caressing testicles", "through clothes", "neck biting", "necking", "kissing neck",
        "thigh straddling", "upright straddle", "straddling", "guided breast grab",
        "fingering through clothes", "hand in panties", "handjob gesture", "penetration gesture",
        "cunnilingus gesture", "fellatio gesture", "hands on another's breast",
    ),
}
_BY_PROMPT = {key: group for group, keys in _OVERRIDES.items() for key in keys}


def pose_category(tag):
    # Use only the primary term. Aliases sometimes name alternative postures.
    first = tag["raw"].partition(",")[0].strip().casefold().replace("_", " ")
    if first in _BY_PROMPT:
        return _BY_PROMPT[first]
    if "another's" in first:
        return DUO
    if first.startswith(("arm ", "arms ", "hand on ", "hands on ", "hand in ", "hands in ",
                         "hand between ", "hand to ")):
        return ARM
    original = next(iter(tag.get("categories", ())), "")
    return _BY_SOURCE.get(original.partition(" (")[0], original or DAILY)
