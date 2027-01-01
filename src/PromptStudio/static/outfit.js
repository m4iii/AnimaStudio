"use strict";
// This panel reads the real editor (or its pinned subset). Only explicit exclusions
// are stored here. All additions use the editor's normal tag and card handling.
const outfitPanel = (() => {
  const layers = [
    {id:"sets", label:"套装", cardsOnly:true},
    {id:"head", label:"头饰", off:"不戴头饰",
      exclude:"headwear|hat|hair ornament|hair accessory|hair bow|hair ribbon|headband|hairband|hairclip|crown",
      nouns:"beret|cap|beanie|bonnet|hairpin|hairpins|hair pin|hair clip|hair clips|hair flower|hair accessories|hair ornaments|headdress|tiara|headpiece|headscarf|head dress|hair stick|head wreath|hair scrunchie|hair beads|headwear ribbon|flower wreath|hair bun cover|earmuffs|veil|head veil|helmet",
      picks:{"hat":"帽子","beret":"贝雷帽","headband":"发带","hair ornament":"发饰","hair flower":"发花","crown":"皇冠"}},
    {id:"inner", label:"内搭", nouns:"shirt|blouse|t-shirt|tank top|camisole|undershirt|crop top|tube top|halter top",
      picks:{"shirt":"衬衫","blouse":"女式衬衫","t-shirt":"T 恤","camisole":"吊带衫","tank top":"背心"}},
    {id:"top", label:"上装", nouns:"sweater|hoodie|sweatshirt|pullover|turtleneck|tunic|top|vest",
      picks:{"sweater":"毛衣","hoodie":"卫衣","turtleneck":"高领衫","vest":"马甲"}},
    {id:"dress", label:"连身装", nouns:"dress|gown|sundress|kimono|yukata|jumpsuit|overalls|cheongsam|uniform|leotard|swimsuit|bikini|bodysuit|serafuku|suit|romper|maid outfit|bunny suit|playboy bunny|bunnysuit|one-piece swimsuit",
      picks:{"dress":"连衣裙","long dress":"长款连衣裙","gown":"礼服","kimono":"和服","jumpsuit":"连体衣"}},
    {id:"outer", label:"外搭", off:"不穿外套", exclude:"coat|jacket|cardigan|blazer|poncho|cape|cloak",
      nouns:"overcoat|parka|windbreaker|raincoat|shawl|outerwear|haori|mantle|capelet",
      picks:{"jacket":"夹克","open jacket":"敞开夹克","long coat":"长外套","cardigan":"开衫","cape":"披风","blazer":"西装外套"}},
    {id:"bottom", label:"下装", nouns:"skirt|miniskirt|pants|shorts|jeans|trousers|culottes|sweatpants|skort|hakama",
      picks:{"skirt":"半身裙","pleated skirt":"百褶裙","long skirt":"长半裙","jeans":"牛仔裤","shorts":"短裤"}},
    {id:"legs", label:"腿袜", off:"不穿腿袜", exclude:"legwear|thighhighs|stockings|socks|pantyhose|tights|kneehighs|leggings",
      nouns:"thighhigh|knee-highs|thigh-highs|leg warmers",
      picks:{"white thighhighs":"白色过膝袜","black thighhighs":"黑色过膝袜","socks":"短袜","pantyhose":"连裤袜"}},
    {id:"feet", label:"鞋履", off:"不穿鞋", exclude:"footwear|shoes|boots|sandals|heels|sneakers|loafers|slippers",
      nouns:"flats|mary janes|pumps|geta|flip-flops|sneaker|shoe|boot",
      picks:{"loafers":"乐福鞋","boots":"靴子","sneakers":"运动鞋","sandals":"凉鞋","high heels":"高跟鞋"}},
    {id:"accent", label:"配饰", off:"不戴配饰", exclude:"jewelry|necklace|earrings|bracelet|brooch|choker|pendant|scarf|necktie|bowtie|gloves|wrist cuffs",
      nouns:"apron|belt|bow tie|bangle|armlet|neck ribbon|wristband|bracelets|earring|collar",
      picks:{"scarf":"围巾","necklace":"项链","earrings":"耳环","gloves":"手套","bracelet":"手链","necktie":"领带"}},
  ];
  const groups = new Map([
    ["clothing",["服装",{fabric:"材质",detail:"细节"}]],
    ["appearance",["外观",{character:"角色",people:"人数与性别",age:"年龄与年龄感",identity:"身份",hair:"发型",hairColor:"发色",eyes:"眼睛",eyeColor:"瞳色",features:"身体特征",animal:"兽耳与尾巴",specialFeatures:"特殊特征"}]],
    ["expression",["表情",{expressionCombo:"表情组合",smile:"笑容",mood:"情绪",gaze:"眼神",mouth:"嘴型脸颊",special:"特殊表情"}]],
    ["action",["动作",{actionCombo:"动作组合",pose:"姿势",hand:"手势",arm:"手臂",leg:"腿部",daily:"日常",holding:"物体互动",duo:"多人互动",reaction:"身体反应",signature:"招牌动作"}]],
    ["scene",["场景",{sceneCombo:"场景组合",background:"背景",weather:"时间与天气",nature:"动植物",composition:"构图",props:"道具"}]],
    ["style",["画风",{work:"作品参考",workStyle:"画风预设",artist:"画师",art:"画法",light:"色彩光影",quality:"画质与细节"}]],
  ]);
  const cardsOnly=new Set(["expressionCombo","actionCombo","sceneCombo","workStyle","artist"]);
  for (const l of layers) l.group="clothing";
  for (const [group,[,members]] of groups) {
    for (const [id,label] of Object.entries(members)) layers.push({id,label,group,cardsOnly:cardsOnly.has(id)});
  }
  const nouns = new Map(), translations = new Map(), rows = new Map();
  const excluded = new Set();
  let current = "clothing", dictionary = new Map(), supplemental = new Map(), presetLayers = new Map(), legwearModifiers = new Set();
  const normalize = raw=>conflictKey(promptWordKey(raw));
  for (const layer of layers.filter(l=>l.nouns)) {
    for (const word of [layer.nouns,layer.exclude].filter(Boolean).join("|").split("|")) nouns.set(word,layer.id);
    for (const [word,zh] of Object.entries(layer.picks)) translations.set(word,zh);
  }
  // Some collections group words by where they occur (e.g. ear shape under
  // earrings). A token's meaning must be the same when typed or picked from a card.
  const exact=new Map();
  for (const [id,values] of Object.entries({
    features:"sharp teeth|freckles|tattoo|facial mark|makeup|lipstick|bare legs|single bare shoulder|flat chest|curvy|skin indentation|skindentation|thigh gap|exposed midriff",
    animal:"animal ear fluff|ears down|notched ear|ears through headwear|kyuubi|kyubi|multiple tails|nine tails|kitsune|cat ears|fox ears",
    specialFeatures:"halo|halo behind head|body fur|claws|fangs|fang|antennae|fins|whisker markings|third eye",
    age:"baby|infant|toddler|child|children|childlike|underage|minor|young girl|young boy|little girl|little boy|young|preteen|teen|teenage|teenager|adolescent|loli|shota|adult|young adult|mature female|mature male|middle-aged|elderly|old man|old woman|aged up|aged down|age difference",
    quality:"masterpiece|best quality|high quality|normal quality|low quality|highres|absurdres|high resolution|extremely detailed|intricate details|ultra-detailed",
    rating:"safe|sensitive|nsfw|explicit",
    people:"solo|solo focus|no humans|multiple girls|multiple boys|multiple others|male focus|female focus|mixed gender|group|crowd",
    identity:"virtual youtuber|magical girl|dancer|detective|female butler|phantom thief|witch|zombie|maid|miko|nurse|gyaru|onee gyaru|tomboy|yandere|forest protector",
    hair:"ahoge|hair ears|hair horns|hair wings|hair between horns|hair through headwear|twin tails|twin drills|tentacle hair|single side bun|alternate hair length (shorter)|alternate hair length (longer)",
    hairColor:"alternate hair color|colored inner hair|streaked hair|split-color hair|two-tone hair|gradient hair|rainbow hair|multicolored hair",
    eyeColor:"alternate eye color|heterochromia|multicolored eyes|two-tone eyes|gradient eyes|rainbow eyes",
    eyes:"tareme|tsurime|uneven eyes|mismatched irises|no pupils|eyelashes",
    gaze:"unusually open eyes|her eyes are closed|raised eyebrows|raised inner eyebrows|dilated pupils|constricted pupils",
    special:"heart-shaped pupils|star-shaped pupils",
    mouth:"tongue out|blushing|her cheeks flushed|slightly parted lips",
    mood:"apathetic|cheerful",
    pose:"head tilt|wariza|yokozuwari|dynamic pose|kneeling on the floor",
    hand:"index fingers together|paw pose|v|v sign|peace sign|finger heart|heart hands|covering mouth|hand over mouth|covering own eyes|covering one eye|facepalm|wave|waving",
    arm:"elbows on table|hands up|arms behind back|hands behind back|hugging own legs|hand under shirt|chin rest|covering breasts|raised arms|raised arm|arms above|arms behind|one arm up|outstretched hand|outstretched hands|hands outstretched|akimbo",
    leg:"crossed ankles|on tiptoes",
    duo:"grabbing another's shirt|handholding",
    daily:"rubbing eyes|wiping tears|mask pull|shirt lift|shirt tug|shirt hold|shorts pull|pants pull|skirt lift|presenting panties|adjusting panties",
    head:"hat with ears|fake animal ears|hat over eyes|hair belt|hair scarf|hair scrunchie|headgear|hood|tress ribbon|eyewear on head",
    accent:"tail scrunchie|ankle scrunchie|thigh scrunchie|nose ring|bespectacled|ear piercing|chain|waist tie|neck corset|bandaid|arm garter",
    detail:"sleeves past wrists|sleeves past fingers|off shoulder|oversized clothes|oversized|sleeveless|strapless|highleg|high neck|side slit|open chest|center opening|pelvic curtain|lapels|zipper|breast pocket|shirt bow|dress bow|dress ribbon|dress flower|frills|belted waist|cinched waist|shirt tucked in|shirt partially tucked in|shirt rolled up|shirt around waist|hood up|hood down",
    fabric:"see-through|houndstooth|black and white stripes|multicolored stripes|shiny clothes|striped clothes|metallic shine",
    props:"hand fan|open folding fan|beer can|cup|plate|book|open book|camera|water bottle|candle|computer|mirror|glowstick|torch|flashlight|keychain|drink|chair|table|desk|couch|pillow|bookshelf|lantern|wooden lantern|chandelier|bed|sofa|car",
    background:"indoor|outdoor|window|windows|curtains|curtain|sea|night sky|sand|railing|power lines|smoke|stairs|rock|ripples|on bed|clouds|mountainous horizon",
    nature:"tree|plant|grass|autumn leaves|cherry blossoms|golden foliage|moss|vines|branch|falling leaves|trees|cat|dog|fox|wolf|rabbit|bird|rose|bat (animal)|whale shark",
    weather:"wind|windy|winter|summer|spring|autumn|rain|raining|rainy|snow|snowing|snow flurries|sunny|cloudy|foggy|foggy morning|dawn|sunrise|morning|day|daytime|noon|afternoon|evening|sunset|twilight|dusk|night|nighttime|midnight",
    light:"monochrome|greyscale|limited palette|spot color|sepia|high contrast|saturated|colorful|neon palette|neon lights|hue shifting|light rays|lens flare|bloom|caustics|chromatic aberration|overexposure|diffraction spikes|drop shadow|chiaroscuro|glowing|reflection|light particles|bokeh|warm tone|vintage tone",
    art:"soft shading|fantasy style|90s retro|glitch|paper texture|canvas texture"
  })) for (const word of values.split("|")) exact.set(word,id);
  // Match the longest noun at the end of a short tag. For example, a fox ear
  // hairband, fox ears and a fox ear piercing belong to three different rows.
  for (const [id,values] of Object.entries({
    head:"fascinator|hair tie|hair accessories|headphones|headset|headgear|kanzashi|hat decoration",
    inner:"bra|sports bra|bralette|corset|bustier|underwear",
    top:"bikini top|waistcoat",
    bottom:"bikini bottom|swim trunks|swim briefs|underskirt|overskirt|slacks|sarong|petticoat|panties",
    dress:"microdress|half-dress|ao dai|dirndl|pinafore|qipao|sari|hanfu|nightgown|babydoll|negligee|unitard",
    outer:"peacoat|tailcoat|happi|pelerine|shrug",
    feet:"brogues|espadrilles|sabatons",
    legs:"tabi",
    accent:"ear ornament|ear bow|ear piercing|ear cuffs|ear ribbon|ear flower|ear chain|earphones|earpiece|ear covers|tail ribbon|tail bow|tail ornament|obi|sash|ascot|mittens|glasses|sunglasses|mask|tie|watch|tote|anklet|pouch|garters|pocket watch|arm warmers|gauntlets|holster|cravat|knee pad",
    detail:"sailor collar|shirt collar|clerical collar|peter pan collar|high collar|sleeves|lapels|hemline|hem|cutout|shoulder pads|waistband|coattails|neckline",
    fabric:"fur trim|gold trim|silver trim|stripes|latex|lace|denim|leather|velvet|silk|texture|patterns|motifs",
    features:"skin|breasts|pectorals|eyebrows|thighs|cleavage|scar|scar on face|scar across eye|armpit|armpits|nails|covered navel",
    animal:"ear fluff|tail|tails",
    specialFeatures:"horn|horns|antlers|wings|halo",
    nature:"butterfly|butterflies|birds|tree|trees|blossoms|leaves|plants",
    eyes:"eyelashes|pupils|irises",
    smile:"smile|laugh",
    mood:"expression",
    light:"lighting|color palette|color scheme|tones|colors|shadow|shadows|backlight|city lights|sparkle",
    background:"architecture|brick wall|wooden floor",
    props:"lamp|wand|microphone|hammock|potted plant|picture frame|monitor|books|clock|container"
  })) for (const word of values.split("|")) nouns.set(word,id);
  function inferLayer(word) {
    if (exact.has(word)) return exact.get(word);
    if (/^\d{1,3}[- ]years?[- ]old$/.test(word)) return "age";
    if (/^score [1-9]$/.test(word)) return "quality";
    if (/\bhair (?:clips?|pins?|ornaments?) worn\b/.test(word)) return "head";
    // The catalog also contains handles beginning with punctuation. Leave
    // the face tag @_@ to the expression dictionary.
    if (/^@[^,，\n]+$/u.test(word) && word!=="@ @") return "artist";
    if (!word || /^(?:@|no |without |not )|[,，\n():]/.test(word)) return "";
    if (/^\d+\+?(?:girl|boy|other)s?$/.test(word)) return "people";
    if (/^(?:cat|fox|horse|demon|wolf|rabbit|dog|dragon|shark) girl$/.test(word)) return "identity";
    if (/^(?:black|white|red|blue|green|pink|purple|orange|yellow|gold|silver) ribbon$/.test(word)) return "accent";
    if (/^(?:(?:black|white|red|blue|green|pink|purple|orange|yellow|gold|silver) )?(?:flowers?|petals)$/.test(word)) return "nature";
    if (/^(?:wall|floor)$/.test(word)) return "background";
    // Interpret the action before its object. "Holding a hat" is not wearing it.
    if (/^holding hands\b/.test(word)) return "duo";
    if (/^(?:holding|carrying) (?!own |another|person|multiple people|legwear|sock\b)/.test(word)) return "holding";
    if (/^(?:putting on|taking off|adjusting|tying) (?:headwear|hat|jacket|coat|shirt|skirt|footwear|shoes|gloves|necktie|thighhighs?|pantyhose)$/.test(word)) return "daily";
    if (/^(?:arms?|hands?) (?:above head|raised|behind (?:back|head)|on (?:hips?|waist))$/.test(word)) return "arm";
    if (/^(?:wearing|holding|carrying|hands?|elbows?|arms?|looking|grabbing|hugging|pov|adjusting|covering|listening|cupping) /.test(word)) return "";
    if (/(?:^| )fake (?:\w+ )?ears$/.test(word)) return "head";
    if (/(?:^| )ears$/.test(word) && !word.includes(" with ears")) return /^(?:ears|pointy ears|long pointy ears|pierced ears|human ears)$/.test(word) ? "features" : "animal";
    if (/^(?:(?:very )?(?:long|short) )?(?:(?:dark|light|pale|golden|deep) )?(?:black|white|gr[ae]y|blue|green|red|yellow|pink|orange|purple|aqua|brown|blonde?|silver|gold(?:en)?|amber|violet|teal|turquoise|hazel|crimson) (?:hair|eyes)$/.test(word))
      return word.endsWith("hair") ? "hairColor" : "eyeColor";
    if (/(?:^| )(?:ponytail|twintails|braids?|bangs|sidelocks|hair bun)$/.test(word)) return "hair";
    if (/^(?:mole under (?:eye|mouth)|bare (?:hips|arms|shoulders?)|(?:dark-skinned|muscular) (?:male|female))$/.test(word)) return "features";
    const parts = word.split(" ");
    if (parts.length>8) return "";
    for (let count=Math.min(3,parts.length);count;count--) {
      const id = nouns.get(parts.slice(-count).join(" "));
      if (id) return id;
    }
    return "";
  }
  function classify(word) { return dictionary.get(word) || inferLayer(word) || supplemental.get(word); }
  const blocks = word=>excluded.size>0 && excluded.has(classify(word));
  function additions(text) {
    if (!excluded.size) return [];
    const extra = new Set(layers.filter(l=>excluded.has(l.id)).flatMap(l=>l.exclude.split("|")));
    // Include the exact selected variants so both the editor and server can
    // match a weighted/coloured item without changing its source or its card.
    for (const word of promptParts(text).map(normalize)) if (blocks(word)) extra.add(word);
    for (const word of promptParts(negativeInput.value).map(normalize)) extra.delete(word);
    return [...extra];
  }
  function negative(text) {
    const base = negativeInput.value;
    const extra = additions(text);
    return extra.length ? changePromptText(base,extra.join(", "),true) : base;
  }
  function snapshot() { return excluded.size ? [...excluded] : undefined; }
  function restore(value) {
    excluded.clear();
    for (const {id,off} of layers) if (off && Array.isArray(value) && value.includes(id)) excluded.add(id);
    if (excluded.size && !dictionary.size) outfitPicker.warm();
  }
  function negativeTag(layer) {
    return {name:"负向 · "+layer.off, raw:layer.exclude.split("|").join(", "), removeNegative:()=>apply(layer.id,false)};
  }
  function negativeChips() {
    return layers.filter(l=>excluded.has(l.id)).map(negativeTag);
  }
  function apply(id,off) {
    if (off) excluded.add(id);
    else excluded.delete(id);
    displayEffectivePrompt();
    renderSelected();
    syncTooltipWords();
    r18Library.sync();
    studioDraft.schedule();
  }
  function showGroup(group) {
    current=group;
    for (const button of byId("outfitTabs").children)
      button.setAttribute("aria-pressed",String(button.dataset.group===group));
    for (const layer of layers) rows.get(layer.id).row.hidden = layer.group!==group;
    randomMixer.sync();
  }
  function mount() {
    for (const [group,[name]] of groups) {
      const tab=document.createElement("button");
      tab.type="button";
      tab.textContent=name;
      tab.dataset.group=group;
      tab.setAttribute("aria-pressed",String(group===current));
      tab.onclick=()=>showGroup(group);
      byId("outfitTabs").append(tab);
    }
    for (const layer of layers) {
      const {id,label,group}=layer;
      const row = document.createElement("div");
      row.className = "outfit-row";
      row.dataset.layer = id;
      row.hidden=group!==current;
      row.innerHTML = '<span class="outfit-name">'+label+'</span><div class="outfit-items"></div>'+
        '<button type="button" class="outfit-add icon" id="outfit-'+id+'" aria-haspopup="dialog" aria-controls="outfitPicker" aria-label="添加'+label+'">'+studioIcon("plus")+'</button>';
      const button=row.querySelector(".outfit-add");
      row.classList.toggle("wide",group!=="clothing");
      row.classList.toggle("long-label",group==="appearance" || group==="scene");
      button.title="添加"+label;
      button.onclick=()=>outfitPicker.open(layer,button);
      rows.set(id,{row,button,info:row.querySelector(".outfit-items"),words:[],items:[]});
      byId("outfitRows").append(row);
    }
  }
  function isOutfitSet(tag) {
    // A word picked from a card keeps its library source. Only the card itself
    // can represent a set, and editing it down to one term leaves a single item.
    if (tag.type!=="clothing" && !(tag.type==="tools" && (tag.source_group==="qianteng" || presetLayers.get(tag.id)==="sets"))) return false;
    const parts=promptParts(tag.raw || "").map(normalize).filter(word=>word && !legwearModifiers.has(word));
    return new Set(parts).size>1;
  }
  function cardLayer(tag,parts) {
    if (tag.type==="tag") return "";
    if (tag.type==="character" || tag.type==="artist") return tag.type;
    if (isOutfitSet(tag)) return "sets";
    if (new Set(parts.map(normalize)).size<2) return "";
    if (workStyles.isPreset(tag)) return "workStyle";
    if (tag.type==="action") return "actionCombo";
    if (tag.type==="scene") return "sceneCombo";
    const preset=presetLayers.get(tag.id);
    return preset && preset!=="sets" ? preset : "";
  }
  function warning(id,words) {
    // Wearing states and actions describe the socks, not another pair.
    if (id==="legs") words=words.filter(word=>!legwearModifiers.has(word));
    if (words.length<2 || id==="fabric" || id==="detail") return "";
    const specific = words.filter(w=>!words.some(other=>other.endsWith(" "+w)));
    if (specific.length<2) return "描述重复";
    // Accessories may share the row. Warn only about incompatible types.
    if (id==="accent") return "";
    if (id==="head" && !specific.every(w=>/(?:^| )(hat|cap|beret|bonnet|beanie|crown|tiara)$/.test(w))) return "";
    return "同层可能冲突";
  }
  function fillChips(info,layer,items,active,fallback) {
    info.replaceChildren();
    if (active) {
      const tag = negativeTag(layer);
      info.append(tagChip(tag.name,"",tag.raw,"移除 "+tag.name,tag.removeNegative));
    }
    for (const {raw,zh,blocked,cardId,name} of items) {
      if (cardId) {
        info.append(tagChip(name,zh,raw,"移除 "+name,()=>{
          const card=state.selected.get(cardId);
          if (card) toggleTag(card);
        }));
        continue;
      }
      const chip = promptWordChip(raw,{[raw]:zh},"移除 ",event=>{
        removePositiveWord(raw,{random:!byId("randomActions").hidden});
        if (event.detail===0) (info.querySelector("button") || fallback).focus({preventScroll:true});
      });
      if (blocked) {
        chip.classList.add("excluded");
        chip.querySelector("span").title = "已排除 · "+raw;
      }
      info.append(chip);
    }
  }
  function renderItems(layer,items,issue,active) {
    const entry = rows.get(layer.id), {info,button} = entry;
    entry.items=items;
    const key = JSON.stringify([items,issue,active]);
    if (entry.rendered===key) return;
    entry.rendered = key;
    info.title = items.map(item=>item.raw).join(", ");
    fillChips(info,layer,items,active,button);
    if (!active && !items.length) info.textContent = "—";
    if (issue) {
      const note = document.createElement("small");
      note.textContent = issue;
      info.append(note);
    }
  }
  function sync(text) {
    if (!rows.size) mount();
    const grouped = new Map(layers.map(l=>[l.id,[]]));
    const base = new Set(promptParts(negativeInput.value).map(normalize));
    const singles = new Map(), local = new Map(), selectedKeys = new Set(), primary = new Set();
    const random=!byId("randomActions").hidden;
    for (const tag of state.selected.values()) {
      if (random && !state.fixed.has(tag.id)) continue;
      const raw=tag.raw || tag.name || "", parts=promptParts(raw).map(s=>s.trim()).filter(Boolean);
      for (const part of parts) selectedKeys.add(promptWordKey(part));
      if (tag.type==="tag") singles.set(promptWordKey(raw),tag);
      const id=cardLayer(tag,parts);
      if (id) {
        // Only the primary name is represented by the card chip itself.
        // Keep all related fields independently editable in their own rows.
        const key=id==="character" || id==="artist" ? promptWordKey(parts[0]) : "";
        if (key) primary.add(key);
        grouped.get(id).push({cardId:tag.id,name:displayName(tag),zh:tagZh(tag),raw,word:key});
      }
      rememberLabels(tag.tooltip_zh,local);
    }
    const seen = new Set(), other=[];
    for (const part of promptParts(text)) {
      const raw = part.trim(), key = promptWordKey(raw), word = conflictKey(key);
      if (!key || seen.has(key) || primary.has(key)) continue;
      const id = classify(word);
      // Rating fields stay in the prompt. They have no outfit row or picker.
      if (id==="rating") continue;
      if (id==="quality" && !selectedKeys.has(key)) continue;
      if (!id && !selectedKeys.has(key)) continue;
      seen.add(key);
      const single = singles.get(key);
      const zh = (single && tagZh(single)) || wordZh(raw,local) || translations.get(word) || "";
      (grouped.get(id) || other).push({raw,word,zh,blocked:excluded.has(id) || base.has(word)});
    }
    const extraRow=byId("outfitOther"), extraItems=byId("outfitOtherItems");
    extraRow.hidden=!other.length;
    byId("outfitOtherCount").textContent=other.length;
    const signature=JSON.stringify(other);
    if (extraItems.dataset.signature!==signature) {
      extraItems.dataset.signature=signature;
      fillChips(extraItems,null,other,false,extraRow.querySelector("summary"));
    }
    for (const layer of layers) {
      const {id,group} = layer, items = grouped.get(id);
      const entry = rows.get(id), {row} = entry;
      const words = entry.words = [...new Set(items.map(item=>item.word).filter(Boolean))];
      const active = excluded.has(id), visible = words.filter(w=>!base.has(w));
      const issue = active || group!=="clothing" ? "" : warning(id,visible);
      row.classList.toggle("restricted",active);
      row.classList.toggle("conflict",!!issue);
      renderItems(layer,items,issue,active);
    }
    const dresses = rows.get("dress").words;
    const hint=byId("outfitHint");
    hint.textContent = current==="clothing" && !excluded.has("outer") && dresses.length>1 && dresses.some(w=>/(?:^| )gown$/.test(w)) ?
      "礼服属于连身装。想搭一件敞开的外衣，可以在外搭中选「敞开夹克」或「长外套」。" :
      !byId("randomActions").hidden ? "这里添加的标签会固定到每张图。" : "";
    hint.hidden=!hint.textContent;
    if (byId("outfitPicker").open) outfitPicker.sync();
    const extra = additions(text);
    byId("outfitNegative").hidden = !extra.length;
    byId("outfitNegative").textContent = extra.length ? "服装搭配追加 · "+extra.join(", ") : "";
  }
  byId("outfitPanel").addEventListener("toggle",()=>{
    if (byId("outfitPanel").open) outfitPicker.warm();
  });
  return {sync,snapshot,restore,negative,negativeChips,blocks,excludes:id=>excluded.has(id),
    layers,apply,fillChips,inferLayer,items:id=>rows.get(id)?.items || [],
    layerFor:raw=>classify(normalize(raw)),
    index({terms,presets,lists,extraTerms}) {
      dictionary=terms;
      supplemental=extraTerms || new Map();
      presetLayers=new Map();
      for (const [id,entries] of presets)
        for (const {tag} of entries) presetLayers.set(tag.id,id);
      legwearModifiers=new Set(lists.get("legs")
        .filter(({record:{path}})=>path[0]==="袜子" && (path[1]==="动作互动" || path[1]==="穿戴状态"))
        .map(({record})=>normalize(record.row.parts[0])));
      if (excluded.size) displayEffectivePrompt();
      randomMixer.sync();
    },
    get active() { return excluded.size>0; }};
})();
