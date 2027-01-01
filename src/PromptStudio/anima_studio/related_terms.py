"""Build the shared, unweighted term index strictly from public material card fields."""
import re
from collections import defaultdict

from .prompting import _conflict_key


def action_layer(category, word):
    if category.startswith("双人"):
        return "duo"
    if category.startswith("整理"):
        return "daily"
    if category.startswith("道具"):
        return "holding"
    if re.search(r"\b(?:arms?|elbows?|shoulders?|wrists?|akimbo)\b", word):
        return "arm"
    if re.search(r"\b(?:legs?|knees?|ankles?|feet|foot|walking|running|jumping)\b", word):
        return "leg"
    if re.search(r"\b(?:hands?|fingers?|thumbs?|fists?|palms?)\b", word):
        return "hand"
    if category.startswith("手势"):
        return "hand"
    return "daily" if category.startswith("日常") else "pose"


# Prefer an action or a compound noun over the object it names.
RULES = [
    ("background", r"^happy new year$"),
    ("composition", r"^(?:view from|looking up from|low-angle|high-angle|panoramic|aerial view)"),
    ("composition", r"^(?:from (?:above|below|behind|side)|pov|close.up|wide shot|dutch angle|fisheye|depth of field|perspective|low angle|high angle)\b"),
    ("holding", r"^(?:holding|carrying|wielding) "),
    ("daily", r"^(?:adjusting|wearing|sitting on|standing on|reaching|sleeping|lying on|leaning|against|riding|eating|reading|floating|playing) "),
    ("dress", r"\b(?:playboy bunny|swimsuit|bikini|bodysuit|leotard|onesie|bunnysuit|unitard|bodycon|lingerie|babydoll|jumpsuit|pajamas|apron|qipao|hanfu|cheongsam|maid outfit|costume|nightgown|sundress)$"),
    ("identity", r"\b(?:chef|dwarf|mermaid|archer|elf|bard|warrior|zombie|sorcerer|vampire|pirate|fortune teller|adventurer|ninja|cosplay\))$"),
    ("props", r"\b(?:knife|scythe|dagger|wand|magic staff|quiver|wrench|scissors|needle|bucket|pipe|bells|umbrella|lance|toy|plushie)$"),
    ("head", r"\b(?:hats?|hood|cap|headwear|bonnet|hairpin|hairclip|headband|headscarf|tiara|helmet|fedora|veil|beret|hair scrunchie)$"),
    ("head", r"\b(?:hair (?:decoration|ornament|ribbon|bow|clip|flower)|headgear|crown|hairband|headdress|goggles on head|earmuffs|on head)$"),
    ("accent", r"\b(?:tassels?|necklace|choker|necktie|scarf|gloves?|mittens|arm warmers?|wristband|wrist cuffs?|bangle|cuffs|ring|leg chain|armlet|brooch|gems?|gemstone|bowtie|jewelry|anklet|goggles|sunglasses|bag)$"),
    ("accent", r"\b(?:neckerchief|eyewear|eyepatch|goggles|earpiece|monocle|piercing|glasses|bow|ribbon|jewel|pendant|amulet|collar|pendants|scrunchie|pin|pouch|backpack|lanyard|mask|bracelet|sash|belt|badge|earrings?|ornaments?|accessories)$"),
    ("legs", r"\b(?:legwear|pantyhose|kneehighs?|garter belt|leg warmers?|garter straps?|thighhighs?|socks?|leggings|stockings|tights|tabi|gaiters)$"),
    ("feet", r"\b(?:boots?|heels|footwear|shoes?|sneakers|sandals|loafers)$"),
    ("dress", r"\b(?:kimono|costume|bodystocking|robe|habit|tabard|plugsuit|armor|uniform|suit|cloak dress|gown|dress|toga|dougi|tunics?)$"),
    ("bottom", r"\b(?:lowrise|bloomers|shorts|loincloth|miniskirt|skirt|trousers|pants|briefs|hakama|thong|panties)$"),
    ("inner", r"\b(?:bra|underwear|undershirt|corset|chemise|shirt|blouse|camisole)$"),
    ("outer", r"\b(?:jacket|cape|cloak|overcoat|haori|coat|shawl)(?: on shoulders)?$"),
    ("top", r"\b(?:vest|top|pullover|sweater|hoodie|tanktop|t-shirt|sweatshirt)$"),
    ("fabric", r"\b(?:plaid|checkered|lace|knit|transparent|denim|silk|leather|pattern|print|mesh|see-through|stripes)\b"),
    ("detail", r"\b(?:clothes|clothing|sleeves?|strap|outfit|collar|neckline|zipper|unzipped|shoulder cutout|skin tight|cutout|frills|belt loops|formal|backless|buttons|trim|topless|nude|waistline)\b"),
    ("animal", r"\b(?:tails?|ear fluff|ear tufts|animal ear fur)$"),
    ("hair", r"\b(?:hair|bun|ends|braids?|twintails?|ponytails?|hair strand|hair length|sideburns|sidelocks|undercut|fringe|bangs|haircut)$"),
    ("eyes", r"\b(?:eye|eyes|eyepupils|sclera|iris|irises|pupils?|eyelids?|eyelashes)$"),
    ("animal", r"\b(?:ears?|tails?|kyuubi|ear fluff|ear tufts|animal nose|whiskers)$"),
    ("specialFeatures", r"\b(?:furry|horns?|nonhuman|robot|android|fur|tentacles?|mechanical|antennae|wings?|fangs?|scales|elf ears|prosthetic|aura)\b"),
    ("identity", r"\b(?:queen|princess|kitten girl|girl|boy|woman|man|witch|soldier|race queen|miko|oni|fairy|angel|demon|idol|maid|teacher|nun|knight|hero|student|samurai|superhero|detective|cosplay|bishounen|bara)$"),
    ("features", r"\b(?:bust|scar|mole|scars|makeup|lips|tattoos?|facepaint|stubble|goatee|mustache|eyebrows?|fang|skin|muscles|nails|fingernails|navel|nose|chest|hand|head|shoulders?|torso|waist|legs?|hips?|feet|armpits?|thighs?|ear|cleavage|breasts?|sideboob|underboob|covered navel)\b"),
    ("gaze", r"^(?:looking|staring|gazing|winking|closed eye)"),
    ("mood", r"^(?:angry|happy|blush|crying|surprised|annoyed|embarrassed|sad|confused|scared|expressionless|nervous|shy|tears)\b"),
    ("weather", r"\b(?:sunset|sunrise|night|daytime|rain|rainy|snowfall|fog|haze|lightning|storm|blizzard|snowstorm|snowing|cloudy|windy|spring|summer|autumn|winter|clouds?)$"),
    ("light", r"\b(?:sunshine|light|lighting|glow|illuminated|sparkle|glitter|shadow|glowing|backlight|light beam|sunbeam|flare|iridescent|luminous|rays|sunlight|lights|reflections?|gradient|color palette|bloom|ray tracing)\b"),
    ("nature", r"\b(?:butterfl(?:y|ies)|leaves|leaf|flower|petals?|blossoms?|bouquet|bush|tree|plants?|roses?|lily|lilies|sunflowers?|tulips?|lotus|mushrooms?|bamboo|foliage|vines?|animals?|insects?|fireflies|dragonfly|fish|whale|dolphin|jellyfish|coral|cat|dog|fox|bunny|rabbit|snake|wolf|tiger|lion|deer|horses?|birds?|crows?|dove|pigeon|seagull|owl|eagle|ducks?|puppy|kitten|dragon|penguin|swan|pig|sheep|pokemon \(creature\))$"),
    ("props", r"\b(?:cabinets?|lanterns?|furniture|cushions?|bookshelves|bookshelf|pillows?|candles?|paintbrush|television|camera|speakers?|instruments?|saber|swords?|weapons?|axes?|daggers?|rifles?|grenades?|guns?|spear|chains?|shelves|knives|chainsaw|syringe|crystal|cards?|suitcase|board|statue|clocks?|toys?|dolls?|candlesticks?)$"),
    ("props", r"\b(?:fruit|books?|weapon|sword|guns?|staff|blades?|shield|arrows?|scabbard|sofa|couch|bed|pillow|sheet|coffee|mug|cup|table|toy|doll|teddy bear|towel|clock|chime|plate|food|glass|bottle|shelf|flag|umbrella|chair|notebook|bag|box|pen|pencil|basket|lantern|monitor|computer|phone|keyboard|vehicle|car|instrument|guitar|piano|headphones|balloon|cigarette|bicycle|paper|wand|mirror|ball|sign|bubbles?|vase|curtains?|parasol|candle|mask|book stack|stuffed animal)$"),
    ("art", r"\b(?:artstyle|style|illustration|painting|sketch|drawing|watercolor|pixel art|render|3d|artwork)$"),
]
RULES = [(layer, re.compile(pattern)) for layer, pattern in RULES]


def standalone_key(raw):
    """Tooltip imports may split '(a, b:1.2)' into '(a' and 'b:1.2)'."""
    key = _conflict_key(raw)
    # A year in a title such as "reverse:1999" is not a prompt weight.
    key = re.sub(r"\(([^()]+):\s*[+-]?(?:\d{1,2}|\d*\.\d+)\)", r"\1", key)
    if key.startswith("{") and key.endswith("}"):
        key = re.sub(r":\s*[+-]?[\d.]+$", "", key[1:-1]).strip()
    if key.count("(") > key.count(")") and key.startswith("("):
        key = key[1:].strip()
    if key.count("(") < key.count(")") and key.endswith(")"):
        key = re.sub(r"(?::\s*[+-]?[\d.]+)?\)$", "", key).strip()
    # Some scene descriptions have a list of examples in parentheses.
    if key.count("(") == key.count(")") + 1 and " (" in key:
        key += ")"
    if key == r"\||/":
        return key  # A named hand gesture in the action library.
    # Never turn a broken group, prompt operator or a full card into one chip.
    if (key.count("(") != key.count(")") or re.search(r"[,，\n{}\[\]]|:\s*[+-]?(?:\d{1,2}|\d*\.\d+)$", key)
            or not any(c.isalnum() for c in key)):
        return ""
    return key


def related_terms(tags):
    """One layer per field. Prefer explicit work credits and pose categories."""
    names, works = set(), set()
    fields = defaultdict(dict)
    for card in tags:
        kind = card["type"]
        if kind == "artist":
            continue
        if kind == "character":
            names.add(_conflict_key(card["name"]))
            if card.get("copyright"):
                works.add(_conflict_key(card["copyright"]))
        category = next(iter(card.get("filter_values", {}).get("category") or []), "")
        for raw in card.get("tooltip_tags", ()):
            fields[kind].setdefault(raw, category)
    owners = {}
    for kind, default in (("action", "pose"), ("clothing", "detail"),
                          ("scene", "background"), ("character", "features")):
        for raw, category in fields[kind].items():
            word = standalone_key(raw)
            if not word or word in names or word in owners:
                continue
            if word in works:
                layer = "work"
            elif kind == "action":
                layer = action_layer(category, word)
            else:
                layer = next((key for key, pattern in RULES if pattern.search(word)), default)
            owners[word] = layer
    groups = defaultdict(list)
    for word, layer in sorted(owners.items()):
        groups[layer].append(word)
    return dict(sorted(groups.items()))
