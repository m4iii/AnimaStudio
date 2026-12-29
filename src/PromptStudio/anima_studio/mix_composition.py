"""Framing, scene and palette constraints for the additive random planner."""
from dataclasses import dataclass
from functools import lru_cache

# The first (tightest) applicable crop wins. A fixed crop never gets widened.
CROPS = (
    ("face", {"extreme close-up", "close-up", "close up", "closeup", "headshot", "face focus", "face only"}),
    ("upper", {"portrait", "upper body", "upper body only", "bust shot", "waist up", "waist-up", "medium shot"}),
    ("thigh", {"cowboy shot", "knee up", "knees up", "thigh up"}),
    ("lower", {"lower body", "legs focus", "feet focus"}),
    ("wide", {"full body", "full-body", "wide shot", "long shot", "full shot", "distant view"}),
)
HIDDEN = {
    "face": {"top", "bottom", "dress", "maid", "legs", "bare", "feet", "barefoot", "off"},
    "upper": {"bottom", "legs", "bare", "feet", "barefoot", "off"},
    "thigh": {"legs", "bare", "feet", "barefoot", "off"},
    "lower": {"top", "head", "accent", "dress", "maid"},
}
RESTING = {"bed", "on bed", "in bed", "lying on bed", "sitting on bed", "sofa", "on couch", "on sofa",
           "sitting on couch", "on back", "on side", "on stomach", "lying", "lying down", "reclining"}
COOL = {"blue", "green", "aqua", "purple", "navy", "cyan", "teal", "turquoise", "violet"}
WARM = {"red", "orange", "gold", "yellow", "pink", "brown", "beige", "tan", "ivory"}
NEUTRAL = {"black", "white", "grey", "gray", "silver"}
WARM_HINTS = {"warm colors", "warm muted colors", "warm lighting", "warm tones", "warm palette",
              "warm color palette", "warm light", "golden hour", "warm color scheme", "orange lighting"}
COOL_HINTS = {"cool colors", "cool muted colors", "cool lighting", "cool tones", "cool palette",
              "cool color palette", "cold lighting", "blue lighting", "cool color scheme", "blue theme"}
ALL_COLORS = WARM | COOL | NEUTRAL


@lru_cache(maxsize=4096)
def color(word):
    return next((part for part in word.split() if part in ALL_COLORS), "")


def hue(word):
    first = color(word)
    if first in WARM:
        return "warm"
    if first in COOL:
        return "cool"
    return ""


@dataclass(frozen=True)
class Composition:
    crop: str
    resting: bool
    hide_feet: bool
    palette: str
    muted: bool

    @classmethod
    def read(cls, words, blocked):
        crop = next((c for c, tokens in CROPS if words & tokens), "")
        resting = bool(words & RESTING)
        hide = bool(words & {"feet out of frame", "feet out of view", "cropped legs"})
        if not crop and blocked("full body"):
            hide = True
        warm, cool = bool(words & WARM_HINTS), bool(words & COOL_HINTS)
        palette = "" if warm == cool else "warm" if warm else "cool"
        muted = bool(words & {"muted colors", "warm muted colors", "cool muted colors", "desaturated",
                              "low saturation", "pastel colors", "muted palette"})
        return cls(crop, resting, hide, palette, muted)

    def clashes(self, words):
        if (self.palette == "warm" and words & COOL_HINTS or
                self.palette == "cool" and words & WARM_HINTS):
            return True
        if self.muted and words & {"vivid colors", "neon colors", "high saturation", "saturated colors"}:
            return True
        if self.crop and any(self.crop != c and words & labels for c, labels in CROPS):
            return True
        return False

    def garment_reason(self, slot, automatic):
        if slot in HIDDEN.get(self.crop, ()) or (self.hide_feet and slot in ("feet", "barefoot", "off")):
            return "当前景别看不到这个部位"
        if self.resting and automatic and slot == "feet" and self.crop != "wide":
            return "休息场景不强制搭配鞋履"
        return ""

    def allows_pose(self, move, automatic):
        if self.crop == "face":
            return move.uses == {"head"} or move.name in {"hand on own cheek", "hand to own mouth", "hand in hair"}
        if self.crop in ("upper", "thigh") and move.region == "lower":
            return False
        if self.crop == "upper" and move.region == "whole" and move.name not in {
                "stretching", "bowing", "reclining", "cuddling", "back-to-back"}:
            return False
        if self.crop == "lower" and move.region == "upper":
            return False
        if self.hide_feet and move.name in {"crossed ankles", "toe-point", "standing on one leg"}:
            return False
        if automatic and self.resting:
            if move.support and not move.support.intersection({"sit", "lie", "kneel"}):
                return False
            if move.name in {"glomp", "carry me", "standing on one leg", "fighting stance", "balancing"}:
                return False
        if automatic and self.crop != "lower" and move.name in {"hands on feet", "adjusting legwear"}:
            return self.crop not in {"upper", "thigh"}
        return True

    def color_score(self, word, accents):
        """Match explicit palettes first, then reuse an existing color family."""
        family = hue(word)
        if not family:
            return 0.6 if self.muted and color(word) in NEUTRAL else 0
        if self.palette and self.palette != family:
            return -12
        if self.muted and color(word) in {"red", "yellow", "orange", "aqua", "gold"}:
            return -2
        if accents and color(word) not in accents:
            return -6 if len(accents) >= 2 else -0.6
        return 1.0 if accents or family == self.palette else 0
