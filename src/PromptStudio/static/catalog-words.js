"use strict";

// Local word picks do not change the card or random-selection catalogs.
const catalogWords = (() => {
  const {searchKey} = toolsLibrary;
  const levels = ["termCategory","termTopic","termBranch"];
  const countedGroups = new Set(["words-artist","words-character","words-clothing","words-scene"]);
  const characterCategory="角色图鉴";
  // The source also files characters under hair colours and shared names.
  // Use its explicit work credit, retaining those collections as subgroups.
  const characterCollections=new Set(["白毛","金毛","蓝发","粉毛","爱丽丝"]);
  const workAliases=new Map([
    ["星穹铁道","崩坏：星穹铁道"],["碧蓝档案","蔚蓝档案"],
    ["Fate系列","Fate"],["命运-冠位指定","Fate"],["Fate/EXTRA","Fate"],
    ["女皇之刃","女王之刃"],["真女神转生","真·女神转生"],["水星领航员（漫画）","水星领航员"],
    ["爱丽丝（爱丽丝梦游仙境）","爱丽丝梦游仙境"],["个人势虚拟主播","独立虚拟主播"],
    ["妮姬：胜利女神(NIKKE)","胜利女神：妮姬"],["拳皇(KOF)","拳皇"]
  ]);

  function characterPath(row,path,key,works) {
    const collection=characterCollections.has(path[1]);
    const credit=row.note?.match(/^作品[：:][ \t]*([^\r\n]+)/m)?.[1].trim() ||
      (collection ? "" : path[1]) || "未标注作品";
    // A repeated prompt can have both a franchise and a specific work credit.
    // Anchor it once in source order so the section stays put under filtering.
    if (!works.has(key)) works.set(key,workAliases.get(credit) || credit.replace(/_/g," "));
    const branch=collection ? path[1] : path[2];
    return [characterCategory,works.get(key),...(branch ? [branch] : [])];
  }

  // Match a work by its explicit tag or title, never by the presence of
  // a shared character (crossovers would otherwise merge whole series).
  function characterWorks(records) {
    const titles=new Map();
    const register=(alias,title)=>{ if (alias) titles.set(searchKey(alias),title); };
    for (const {row,path} of records) {
      if (path[0]!==characterCategory) continue;
      register(path[1],path[1]);
      register(row.note?.match(/^作品 tag[：:][ \t]*([^\r\n]+)/mi)?.[1].trim(),path[1]);
    }
    register("fate/zero","Fate");
    register("ookami (game)","大神（游戏）");
    register("shirokami project","白神计划");
    register("tokidoki bosotto roshia-go de dereru tonari no alya-san","有时会用俄语遮羞的邻座艾莉同学");
    const names=new Map();
    return tag=>{
      const label=tag.copyright || "未标注作品";
      if (!names.has(label)) {
        const [en,zh]=label.split(" · ");
        names.set(label,titles.get(searchKey(en)) || titles.get(searchKey(zh)) || zh || en);
      }
      if (tag.name.includes("(honkai: star rail)")) return "崩坏：星穹铁道";
      return names.get(label);
    };
  }

  function fieldLabels(group,parent) {
    if (group==="words-character" && parent===characterCategory) return ["分类","所属作品","阵营与分组"];
    if (group==="words-artist") return ["画风与色彩",parent==="画风" ? "画法与媒材" : "配色与光效"];
    if (group==="words-clothing") return ["服饰分类",parent==="传统服饰" ? "地区与款式" : parent+"分类"];
    if (group==="words-scene") return ["场景与构图",parent==="背景" ? "背景类型" : "构图方式"];
    return ["分类","细分","阵营与分组"];
  }
  const actionNames = {
    "姿势-基础姿势":"基础姿势 · Basic poses", "手势":"手势 · Hand gestures",
    "手臂姿势":"手臂姿势 · Arm poses", "腿部姿势与移动":"腿部姿势与移动 · Legs & motion",
    "日常行为":"日常行为 · Daily actions", "物体互动":"物体互动 · Object interaction",
    "多人互动":"多人互动 · Interaction", "招牌梗":"招牌动作 · Signature poses"
  };
  let paths, source, supplement, indexedClothing, indexedNative;
  const empty=[];
  const sections = new Map();
  const wordSections = new Map();
  let pieces = [];

  function element(tag, cls, text) {
    const el = document.createElement(tag);
    el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  // Reviewed equivalents in addition to the supplement's imageAlias entries.
  // A shared translation or garment type alone is insufficient for a preview.
  const garmentAliases=new Map([
    ["dangle earrings","pendant earrings"], ["ball earrings","sphere earrings"],
    ["teardrop earring","teardrop earrings"], ["food themed earrings","food-themed earrings"],
    ["platform shoes","platform footwear"], ["cross-laced shoes","cross-laced footwear"],
    ["pointed footwear","pointy footwear"], ["fur-trimmed shoes","fur-trimmed footwear"],
    ["winged shoes","winged footwear"], ["half-soles","half soles"],
    ["frilled headband","frilled hairband"], ["animal ear headband","animal ear hairband"],
    ["cat ears headband","cat ear hairband"], ["cow ears hairband","cow ear hairband"],
    ["food themed hair ornament","food-themed hair ornament"], ["spiked headband","spiked hairband"],
    ["striped headband","striped hairband"], ["print headband","print hairband"],
    ["bow headband","bow hairband"], ["diamond-shaped brooch","diamond brooch"],
    ["jeans shorts","denim shorts"], ["night clothes","pajamas"],
    ["space suit","spacesuit"], ["sleeveless turtleneck sweater","sleeveless turtleneck"],
    ["overall dress","overall skirt"], ["asymmetric gloves","asymmetrical gloves"],
    ["single gloves","single glove"], ["funny glasses","novelty glasses"],
    ["heart glasses","heart-shaped eyewear"], ["heart-shaped glasses","heart-shaped eyewear"],
    ["ruffled shirt","frilled shirt"], ["short shirt","cropped shirt"],
    ["baggy shirt","loose shirt"]
  ]);

  // Store a lookup key only. Community post IDs belong to the offline archive.
  function wardrobe() {
    if (!supplement) supplement=api("/static/wardrobe.json?v=1",{cache:"no-cache"}).then(data=>{
      if (data.model!=="anima-base-v1.0.safetensors") throw Error("服饰词表版本不匹配");
      return data.items.map(({raw,zh,category,line,aliases=[],imageAlias})=>{
        const library="Anima 1.0 服饰补充";
        const path=[category];
        const ravenAlias=garmentAliases.get(raw) || imageAlias;
        const names=[raw,zh,...aliases,imageAlias].filter(Boolean).map(searchKey);
        const prompt=raw.replace(/[()]/g,"\\$&");
        const row={id:"tools-wardrobe-"+encodeURIComponent(raw),source:"wardrobe",library,raw:prompt,name:raw,name_zh:zh,
          category,parts:[prompt],tooltip_zh:{[prompt]:zh},ravenAlias,
          note:"Anima 1.0 社区词表 · 第 "+line+" 行"};
        row.search=[...names,searchKey(category),searchKey(library)].join("\n");
        return {row,zh,path,key:JSON.stringify([promptWordKey(raw)]),names,search:row.search};
      });
    }).catch(error=>{supplement=null;throw error;});
    return supplement;
  }

  function index(data, table, clothing) {
    const byId = new Map(data.items.filter(r=>r.source==="raven").map(r=>[r.id,r]));
    const available=byId.size>0 && table.paths.length>0;
    const categories = new Map(), works=new Map();
    for (const [path, ids] of available ? table.paths : []) {
      const category = path[0];
      if (!categories.has(category)) categories.set(category,[]);
      const pathSearch = path.map(searchKey).join("\n");
      for (const id of ids) {
        const row = byId.get("tools-raven-raven_composition-"+String(id).padStart(4,"0"));
        if (!row || row.category!==category || !row.parts.length)
          throw Error("本地词库与分类索引不一致，请更新词条索引");
        byId.delete(row.id);
        const key = JSON.stringify(row.parts.map(promptWordKey));
        const zh = row.parts.length===1 ? wordZh(row.parts[0],row.tooltip_zh) || row.name : row.name_zh || row.name;
        const names = [row.name,zh,row.raw].map(searchKey);
        const location=category===characterCategory ? characterPath(row,path,key,works) : path;
        const search=row.search+"\n"+pathSearch+(location===path ? "" : "\n"+searchKey(location[1]));
        categories.get(category).push({row,key,zh,path:location,names,search});
      }
    }
    if (available && byId.size) throw Error("本地词库已更新，请重新建立词条索引");
    sections.clear();
    for (const [group, names] of Object.entries(table.sections)) {
      sections.set(group,names.flatMap(name=>categories.get(name) || []));
    }
    sections.get("clothing").push(...clothing);
    sections.set("all",[...sections.values()].flat());
    // Partition only the action browser. Keep the complete index for All
    // and global search, including alternate paths for the same prompt.
    const actions = sections.get("action");
    sections.set("expression",actions.filter(r=>r.path[0]==="面部表情"));
    sections.set("action",actions.filter(r=>r.path[0]!=="面部表情").map(r=>({
      ...r,search:r.search+"\n"+searchKey(actionNames[r.path[0]] || r.path[0])
    })));
    source = data;
    indexedClothing=clothing;
  }

  function directory() {
    return paths ||= api("/static/catalog-paths.json?v=2",{cache:"no-cache"}).catch(error=>{
      paths = null;
      throw error;
    });
  }

  // Single-field native cards are also valid terms. Keep a single canonical
  // directory for the standalone page and the All drill-down.
  function singleRecord(tag,work) {
    const raw=promptParts(tag.raw).map(t=>t.trim()).find(Boolean);
    if (!raw) return null;
    const zh=wordZh(raw,tag.tooltip_zh) || tag.name_zh || tag.name;
    const row={id:tag.id,source:tag.type,raw,name:raw,name_zh:zh,parts:[raw],
      tooltip_zh:tag.tooltip_zh,preview:tag.cached ? tag.image : ""};
    let path;
    if (tag.type==="action") {
      const label=tag.filter_values?.category?.[0]?.split(" (")[0];
      const parent=poseDirectory.find(([, ,keys])=>keys.includes(label))?.[0] || "基础姿势";
      const category=Object.keys(actionNames).find(k=>actionNames[k].split(" · ")[0]===parent);
      path=[category || parent];
      if (label && parent!==label) path.push(label);
    } else if (tag.type==="scene") path=["背景"];
    else if (tag.type==="clothing") path=[/swimsuit/.test(raw) ? "泳装" : "套装"];
    else path=[characterCategory,work || tag.filter_values?.series?.[0] || tag.copyright || "未标注作品"];
    const names=[raw,zh,tag.name].map(searchKey);
    const search=[...names,...path,tag.copyright,...(tag.aliases || []),...(tag.filter_values?.category || [])].map(searchKey).join("\n");
    return {row,zh,key:JSON.stringify([promptWordKey(raw)]),names,path,search,owner:tag.type,series:tag.copyright};
  }

  function linkSections(native) {
    const ownerById=new Map([...sections].filter(([g])=>g!=="all").flatMap(([g,items])=>items.map(r=>[r.row.id,g])));
    for (const item of sections.get("all")) item.owner=ownerById.get(item.row.id);
    const known=new Map([...sections].map(([group,items])=>[group,new Set(items.map(item=>item.key))]));
    const workFor=characterWorks(sections.get("character") || []);
    const aliases=new Map();
    for (const tag of native) {
      const item=singleRecord(tag,tag.nameOnly && workFor(tag));
      if (tag.nameOnly && item && known.get("character")?.has(item.key)) aliases.set(item.key,item);
      if (!item || !known.has(tag.type) || known.get(tag.type).has(item.key)) continue;
      known.get(tag.type).add(item.key);
      sections.get(tag.type).push(item);
      sections.get("all").push(item);
    }
    for (const item of sections.get("character") || []) {
      const alias=aliases.get(item.key);
      if (!alias || item.path[0]!==characterCategory) continue;
      item.search+="\n"+alias.search;
      if (alias.path[1]===item.path[1]) item.series=alias.series;
    }
  }

  // The card index carries only distinct fields, never whole prompts or previews.
  // A server running before this UI update can use the same offline build.
  let fieldIndex;
  function related() {
    if (!fieldIndex) fieldIndex=materialIndex.load().then(async data=>{
      if (data.related_terms) return data.related_terms;
      const [fields,phrases]=await Promise.all([
        api("/static/outfit-index.json?v=2",{cache:"no-cache"}),
        api("/static/prompt-zh.json?v=2",{cache:"no-cache"}).catch(()=>null)
      ]);
      rememberLabels(phrases);
      return fields;
    }).catch(error=>{fieldIndex=null;throw error;});
    return fieldIndex;
  }

  const destinations={
    work:["artist","作品参考"],art:["artist","画风"],light:["artist","色彩光影"],quality:["artist","画风","画质与细节"],
    hair:["character","发型"],hairColor:["character","发型","发色"],eyes:["character","眼睛"],
    eyeColor:["character","眼睛","虹膜颜色"],features:["character","身体部位"],identity:["character","身份设定"],
    animal:["character","二次元属性","兽耳与尾巴"],specialFeatures:["character","二次元属性","特殊特征"],
    people:["character","人数与性别"],age:["character","年龄与年龄感"],
    pose:["action","姿势-基础姿势"],hand:["action","手势"],arm:["action","手臂姿势"],leg:["action","腿部姿势与移动"],
    daily:["action","日常行为"],holding:["action","物体互动"],duo:["action","多人互动"],
    mood:["expression","面部表情"],gaze:["expression","面部表情","视线"],smile:["expression","面部表情","笑容"],
    mouth:["expression","面部表情","嘴型"],special:["expression","面部表情"],
    composition:["scene","视角构图"],background:["scene","背景"],weather:["scene","背景","天气/大气/时间"],
    nature:["scene","动植物"],props:["scene","道具与物品"],
    top:["clothing","上衣"],bottom:["clothing","裤子"],inner:["clothing","衬衫"],outer:["clothing","外套"],
    dress:["clothing","套装"],head:["clothing","头饰"],accent:["clothing","身体配饰"],
    legs:["clothing","袜子"],feet:["clothing","鞋子"],fabric:["clothing","纹样与材质"],detail:["clothing","服装细节"]
  };
  const garments={
    dress:[["制服",/uniform/],["泳装",/swimsuit|bikini/],["传统服饰",/kimono|hanfu|china dress|qipao|cheongsam|yukata/],
      ["连体服",/bodysuit|leotard|onesie|unitard|bunnysuit|jumpsuit|bodystocking/],["礼服",/dress|gown/],["护甲",/armor/]],
    bottom:[["裙子",/skirt|petticoat/]],
    head:[["发饰",/hair/]],
    accent:[["耳饰",/earring|earpiece|ear piercing/],["手部配饰",/glove|wrist|armlet|bracelet|bangle|mitten/],
      ["颈部配饰",/neck|collar|scarf|choker|pendant|bowtie/],["面部配饰",/mask|glasses|eyepatch|eyewear|monocle/],
      ["包袋",/bag|backpack|pouch/]],
    detail:[["衣领与袖口",/sleeve|neckline|collar|cuff/]]
  };
  // An appearance card may also describe a prop, costume or environment.
  // Qualifiers like "(blue archive)" name the variant, not the object type.
  const fieldNouns=[
    ["dress",/\b(?:uniform|swimwear|wetsuit|catsuit|boobplate|robes|tunic|sleepwear|dresses|attire|harem outfit|nurse outfit|cheerleader outfit|body armer|plate carrier|pauldrons?)$/],
    ["head",/\b(?:hat bell|hat on back|head chain|head flower|headflower|headlamp|bandana|visor|laurel wreath|gakuseibou|papakha|wataboushi)$/],
    ["accent",/\b(?:armband|blindfold|earbuds|ribbons|bows|waist chain|medallion|piercings|charm|tail bell|gauntlet|oven mitts|earset|armbands|armguard|elbow pads|pendant|shin guard|feather boa)$/],
    ["legs",/\b(?:garter|legskin|thighhight|thighhighhighs|thighhihgs|thighthighs)$/],
    ["bottom",/\b(?:buruma|microskirt|pantsleg|cutoffs|chaps|bottoms|c-string|g-string)$/],
    ["outer",/\b(?:duster|coat|capelet|cardigan|jacket|cloak)(?: around waist| on shoulders)?$/],
    ["top",/\b(?:jersey|tee|sweater|bandeau|tunic|upper shan)$/],
    ["fabric",/\b(?:embroidery|embroidered|argyle|fabric|spandex|fishnet|striped|plastic|translucent|material|woven gold)$/],
    ["hair",/\b(?:afro|afro puffs|bald|tresses|ahoge|cornrows|sidecut|updo|wig|buzz cut|flattop|pixie cut|pompadour|sidelocks? tied back|hair strand|sidetail|side drill|cowlick|bangs pinned back|braided sidelock|hair length)$/],
    ["eyes",/^(?:blind|one-eyed|sharingan)$/],
    ["identity",/\b(?:astronaut|ballerina|bartender|bride|clown|jedi|prince|salaryman|jester|waitress|mechanic|tour guide|magician|wizard|policewoman|priest|office lady|geisha|soldier|utaite|valkyrie)$/],
    ["nature",/\b(?:bee|bees|bear|chick|clownfish|dinosaur|duckling|ferret|hamster|ladybug|hedgehog|manta ray|monkey|moth|mouse|otter|panda|piglet|raven|reindeer|salmonid|seahorse|shrimp|spider|squid|tanuki|tiger cub|tyrannosaurus rex|unicorn|insects|corgi|four-leaf clover|roses|palm trees|trees|flowers|daisies|grass|forget-me-nots)$/],
    ["props",/\b(?:alarms?|anchor|brush|charms?|buzzer|drones?|lute|harmonica|dice|bow \(music\)|cigar|cleaver|purse|baton|media player|falchion|flute|gears?|golf club|handkerchief|keyboard|stick|hook|keyblade|lightsaber|sword|staff|pendulum|padlock|flask|shovel|sketchbook|scythe|spear|rifle|trumpet|violin|antenna|helmet case|carbine|plushie|bells|needle|cards?|keys?|tablets?|scrolls?|chalk|signs?|crates?|pencils?|blankets?|boxes|lamps?|rug|boat|trucks?|coffee maker|quill pen|paint cans?|balloons?)$/],
    ["art",/\b(?:symbol|symbols|emblem|logo|barcode|fashion|yin yang|yin-yang|cross|crest|runes|treble clef|music note|eighth notes?|gothic|celtic|holographic|science fiction)$/],
    ["light",/^(?:black and white|monochrome|grayscale|silver|gold|neon|blue fire|purple fire|green fire|contrast color)$/],
    ["weather",/\b(?:morning|afternoon|midnight|dusk|dawn|noon|evening|daylight|foggy|nighttime|twilight|rainstorm|snow|mist|wind|rainbow)$/],
    ["specialFeatures",/\b(?:talons|carapace|snout|alternate form|wires into head|multiple heads|fins?|beak|tusks|feathers|gills|hooves|super saiyan.*|mechanical limbs|paw pads|demonic powers)$/]
  ];
  const sceneTopics=[
    ["建筑与空间",/建筑|城堡|宫殿|楼梯|走廊|大门|墙壁|地板|屋顶|窗户|天花板|楼阁|塔楼|庭院|拱门|回廊/],
    ["街道与交通",/街道|公路|马路|铁轨|机场|站台|车站|巷子|路灯|人行道|车厢|港口|火车|汽车|车辆|高架|船舱/],
    ["室内与生活",/卧室|教室|室内|房间|客厅|厨房|书房|咖啡[馆厅店]|酒吧|卧房|商店|餐厅|浴室|旅馆|酒店|商场|图书馆|办公室|病房|舞厅/],
    ["山水与自然",/海[滩面岸水洋浪]|沙滩|山[脉坡顶峰谷]|沙漠|瀑布|小溪|岩石|悬崖|森林|水[面下]|草[地原坪]|花园|雪地|湖[面水泊]|河[流岸]|天空|云层/],
    ["幻想与科幻",/机械|太空|魔法|梦幻|未来|科幻|奇幻|银河|星系|星空|宇宙|飞船|全息|赛博/],
    ["图形与底色",/背景|几何|图案|色块|图形|边框|条纹|渐变/]
  ];
  function fieldLayer(word,layer) {
    if (layer==="work" || destinations[layer]?.[0]==="action") return layer;
    if (/^(?:hand|finger) in /.test(word)) return "hand";
    if (/^stuffed | \(chess\)$|\b(?:weapon|device|buzzer|pistol|sword|knife|instrument|staff|mechanical and electronic)/.test(word)) return "props";
    if (/^hair (?:over|between|on|behind) |^hair down$/.test(word)) return "hair";
    const inferred=typeof outfitPanel!=="undefined" && outfitPanel.inferLayer(word);
    if (inferred && Object.hasOwn(destinations,inferred)) return inferred;
    const noun=word.replace(/ \([^()]+\)$/,"");
    return fieldNouns.find(([,pattern])=>pattern.test(noun))?.[0] || layer;
  }
  function location(word,layer,zh) {
    layer=fieldLayer(word,layer);
    // Actions mentioning an article of clothing remain actions.
    if (destinations[layer]?.[0]!=="action" && !/\b(?:in|on|over|under) (?:panties|bra)$/.test(word)) {
      if (/\b(?:panties|underpants|briefs|thong)$/.test(word))
        return {layer:"bottom",owner:"clothing",path:["贴身衣物","内裤"]};
      if (/\b(?:bra|underwear|lingerie)$/.test(word))
        return {layer:"inner",owner:"clothing",path:["贴身衣物",word.endsWith("bra") ? "文胸" : "内衣"]};
    }
    const [owner,...path]=destinations[layer] || destinations.features;
    const category=garments[layer]?.find(([,pattern])=>pattern.test(word));
    if (category) path[0]=category[0];
    if (layer==="background") {
      const topic=sceneTopics.find(([,pattern])=>pattern.test(zh));
      if (topic) path.push(topic[0]);
    } else if (layer==="features") {
      if (/妆|眉|眼影|口红|唇彩|睫毛|指甲|腮红|唇膏/.test(zh)) path.push("妆容与美甲");
      else if (/皮肤|肤色|雀斑|胎记|疤|纹身|刺青|伤痕|痣/.test(zh)) path.push("皮肤与印记");
      else if (/体[型格]|肌肉|身材|肥胖|纤细|娇小|高大/.test(zh)) path.push("身材与体型");
      else if (!/头|面|脸|耳|鼻|眼|唇|嘴|齿|牙|舌|肩|腿|胸|背|肌|脚|颈|臂|体|腹|腰|手|臀|膝|脐|大腿|乳|骨|肤|毛|胡|须|腋|肚|肢|血|爪|翅/.test(zh)) {
        layer="specialFeatures";
        path.splice(0,1,"二次元属性","人物设定与特征");
      }
    }
    return {owner,path,layer};
  }

  function mergeFields(fields,tools,adult) {
    const known=new Set();
    const remember=raw=>known.add(conflictKey(promptWordKey(raw)));
    for (const {row} of sections.get("all")) if (row.parts.length===1) remember(row.parts[0]);
    for (const row of tools) for (const raw of row.parts) remember(raw);
    for (const item of expressionLibrary.load().items) remember(item.en);
    for (const item of adult.items) remember(item.en);
    // Reuse the same placement for terms already split from a mixed preset.
    // A preset's name or theme must not become the item's clothing category.
    const layers=new Map();
    for (const [layer,words] of Object.entries(fields)) for (const word of words) layers.set(word,layer);
    for (const item of pieces) {
      if (!["穿搭细节","秋季穿搭","构图描述"].includes(item.path[0])) continue;
      const key=conflictKey(promptWordKey(item.row.raw));
      const target=location(key,layers.get(key),item.zh);
      if (target.path[0]!=="贴身衣物") continue;
      Object.assign(item,target);
      item.search=[...item.names,...item.path.map(searchKey)].join("\n");
    }
    for (const [word,layer] of layers) {
      if (known.has(word)) continue;
      const raw=word.replace(/[()]/g,"\\$&");
      const zh=wordZh(word) || word;
      const target=location(word,layer,zh);
      const names=[word,zh].map(searchKey);
      const search=[...names,...target.path.map(searchKey)].join("\n");
      const row={id:"related-"+encodeURIComponent(word),source:"related",raw,name:word,name_zh:zh,
        parts:[raw],category:target.path[0],search};
      const record={row,zh,names,search,...target};
      if (target.owner==="expression") sections.get("expression").push(record);
      else pieces.push(record);
    }
  }

  // Keep the full source for extension search. Every word view, including
  // the All drill-down, shares one index of individual prompt fields.
  function sectionItems(group) {
    const owner=group.replace(/^words-/,"");
    const original=sections.get(owner);
    if (!original || owner==="all" || owner==="expression") return original;
    if (wordSections.has(owner)) return wordSections.get(owner);
    const items=[], byPath=new Map();
    function add(record) {
      const {row,path}=record;
      const key=JSON.stringify([promptWordKey(row.parts[0])]);
      const id=JSON.stringify([path,key]);
      let item=byPath.get(id);
      if (!item) {
        item={...record,key,names:new Set(),search:new Set(path.map(searchKey))};
        byPath.set(id,item);
        items.push(item);
      }
      for (const name of record.names) item.names.add(name);
      for (const term of record.search.split("\n")) item.search.add(term);
    }
    for (const record of original) if (record.row.parts.length===1) add(record);
    for (const record of pieces) if (record.owner===owner) add(record);
    for (const item of byPath.values()) {
      item.names=[...item.names];
      item.search=[...item.search].join("\n");
    }
    wordSections.set(owner,items);
    return items;
  }

  async function load(group=catalogView()) {
    if (group==="words-all" && typeof allMaterials!=="undefined") return allMaterials.words(group);
    const [data, table, clothing, native, fields, adult] = await Promise.all([
      toolsLibrary.load(),directory(),wardrobe().catch(()=>empty),materialIndex.singleTags().catch(()=>empty),
      related().catch(()=>null),r18Library.load().catch(()=>({items:empty}))]);
    if (data!==source || clothing!==indexedClothing || native!==indexedNative) {
      catalogExamples.index(data.items,clothing,native);
      index(data,table,clothing);
      linkSections(native);
      pieces=allMaterials.splitTerms(data.items,sections.get("all"));
      if (fields) mergeFields(fields,data.items,adult);
      wordSections.clear();
      indexedNative=native;
    }
    const items=sectionItems(group);
    if (!items) throw Error("找不到对应的词条分类");
    return group==="all" ? {items,group,pieces} : {items,group};
  }

  // Compute counts over distinct prompts, keeping alternate names and paths until
  // after filtering. A repeated tag must be discoverable under every source path.
  function options(records, field, names) {
    const groups = new Map();
    for (const record of records) {
      const value=field(record);
      if (!value) continue;
      if (!groups.has(value)) groups.set(value,{keys:new Set(),terms:new Set()});
      const option = groups.get(value);
      option.keys.add(record.key);
      if (!names) {
        option.terms.add(record.row.name);
        if (record.path[0]===characterCategory && value===record.path[1]) {
          option.terms.add(record.zh);
          if (record.series) option.terms.add(record.series);
        }
        if (value===record.path[0] && record.path[1] && value!=="秋季穿搭") option.terms.add(record.path[1]);
        if (record.row.parts.length===1) option.terms.add(record.row.raw);
      }
    }
    return [...groups].map(([value,{keys,terms}])=>({
      value,label:names?.[value] || value,count:keys.size,search:[...terms]
    }));
  }

  // Only count thumbnails displayed in the word list, not separate library cards.
  const hasExample = row=>!!catalogExamples.example(row);
  const previewOption = record=>hasExample(record.row) ? "yes" : "no";

  const outfitGroups = {
    "整套穿搭":["套装","制服","礼服","传统服饰","连体服","泳装","护甲","秋季穿搭"],
    "上衣与下装":["上衣","衬衫","外套","裙子","裤子","贴身衣物"],
    "头部配饰":["头饰","发饰","耳饰","面部配饰"],
    "鞋袜与随身装备":["鞋子","袜子","颈部配饰","身体配饰","手部配饰","包袋","武器","随身道具"],
    "面料与细节":["纹样与材质","衣领与袖口","服装细节","穿搭细节"]
  };

  function referenceGroups(directory) {
    const wear = new Set([...outfitGroups["整套穿搭"],...outfitGroups["上衣与下装"]]);
    return {"画风与色彩":directory.artist,"角色与外观":directory.character,
      "服装与穿搭":directory.clothing.filter(name=>wear.has(name)),
      "鞋袜与配饰":directory.clothing.filter(name=>!wear.has(name)),
      "场景与构图":directory.scene,"动作与表情":directory.action};
  }

  function facets({items,group}, filters) {
    const fields = [];
    // Changing a path keeps the preview filter, even when one option drops to zero.
    const previewItems = countedGroups.has(group) ? items : null;
    delete filters.termOrigin;
    const parent = filters.termCategory?.values().next().value;
    const labels = fieldLabels(group,parent);
    if (group==="words-action") {
      const field=actionDirectory(items);
      if (parent && !field.values.some(item=>item.value===parent)) delete filters.termCategory;
      delete filters.termTopic;
      delete filters.termBranch;
      fields.push(field);
    }
    const activeLevels=group==="words-action" ? [] : levels;
    for (const [i,id] of activeLevels.entries()) {
      // Do not mix unrelated branches or expose source model names as clothing styles.
      if (i>0 && group!=="words-character" && (!filters[levels[i-1]]?.size || parent==="秋季穿搭")) {
        filters[id]?.clear();
        continue;
      }
      const values = options(items,r=>r.path[i]);
      const selected = filters[id];
      if (selected?.size) {
        const valid = new Set(values.map(v=>v.value));
        for (const value of selected) if (!valid.has(value)) selected.delete(value);
      }
      if (!values.length) continue;
      const field={id,label:labels[i],total:values.length,values,searchable:true};
      if (group==="words-character" && i===1 && (!parent || parent===characterCategory)) {
        const works=new Set(items.filter(r=>r.path[0]===characterCategory).map(r=>r.path[1]));
        const titles=values.filter(v=>works.has(v.value))
          .sort((a,b)=>b.count-a.count || a.value.localeCompare(b.value,"en"));
        if (!parent) field.buckets={"所属作品":titles.map(v=>v.value)};
        else field.values=titles;
      }
      if (group==="words-clothing" && i===0) {
        field.buckets=outfitGroups;
        field.allCount=new Set(items.map(r=>r.key)).size;
      }
      fields.push(field);
      if (selected?.size) items = items.filter(r=>selected.has(r.path[i]));
    }
    const previews=options(previewItems || items,previewOption,{yes:"有例图",no:"仅文字"});
    if (previews.length>1) fields.push({id:"termPreview",label:"例图",total:previews.length,values:previews,collapsed:true});
    else delete filters.termPreview;
    return fields;
  }

  function primaryDirectory(group) {
    const items=sectionItems(group) || [];
    const field=group==="words-action" ? actionDirectory(items) :
      {id:"termCategory",values:options(items,r=>r.path[0]),buckets:group==="words-clothing" ? outfitGroups : null};
    return {field,total:new Set(items.map(r=>r.key)).size};
  }

  function matchingRecords(items,query) {
    const terms = query.trim().split(/\s+/).map(searchKey).filter(Boolean);
    return terms.length ? items.filter(r=>terms.every(t=>r.search.includes(t))) : items;
  }

  function counts({items,group},query,filters={}) {
    if (!countedGroups.has(group)) return;
    const buckets=Object.fromEntries([...levels,"termPreview"].map(id=>[id,new Map([["",new Set()]])]));
    function add(id,value,key) {
      const row=buckets[id];
      row.get("").add(key);
      if (!value) return;
      if (!row.has(value)) row.set(value,new Set());
      row.get(value).add(key);
    }
    for (const record of matchingRecords(items,query)) {
      const preview=previewOption(record);
      const include=!filters.termPreview?.size || filters.termPreview.has(preview);
      // Choosing a level clears its descendants. Only its ancestors restrict it.
      let matchesPath=true;
      for (const [i,id] of levels.entries()) {
        const value=record.path[i];
        if (include) add(id,value,record.key);
        if (filters[id]?.size && !filters[id].has(value)) {
          matchesPath=false;
          break;
        }
      }
      if (matchesPath) add("termPreview",preview,record.key);
    }
    for (const row of Object.values(buckets)) {
      for (const [value,keys] of row) row.set(value,keys.size);
    }
    return buckets;
  }

  // A parent is the community section; child IDs include their path so
  // repeated topic names in different sections never combine.
  const topicKey=record=>record.path.join(" › ");
  const inAction=(row,value)=>!value || row.path[0]===value || topicKey(row)===value;
  function actionDirectory(items) {
    const rows=options(items,r=>r.path[0]);
    const order=Object.keys(actionNames);
    rows.sort((a,b)=>order.indexOf(a.value)-order.indexOf(b.value));
    const values=[];
    for (const row of rows) {
      const label=actionNames[row.value] || row.value;
      const topics=options(items.filter(r=>r.path[0]===row.value && r.path[1]),topicKey);
      values.push({...row,label:label.split(" · ")[0],aliases:[label],search:[],
        members:topics.length ? topics.map(t=>t.value) : undefined});
      for (const topic of topics)
        values.push({...topic,label:topic.value.split(" › ").at(-1),parent:row.value});
    }
    return {id:"termCategory",label:"动作分类",values,total:values.length,flat:true,searchable:true};
  }

  function actionCounts({items},query,category) {
    const preview=facetValue("termPreview");
    // Count unique prompts, even if the source lists them under several paths.
    const categories=new Map(), previews=new Map();
    function add(map,key,id) {
      if (!map.has(key)) map.set(key,new Set());
      map.get(key).add(id);
    }
    for (const row of matchingRecords(items,query)) {
      const sample=previewOption(row);
      if (!preview || preview===sample) {
        add(categories,"",row.key);
        add(categories,row.path[0],row.key);
        add(categories,topicKey(row),row.key);
      }
      if (inAction(row,category)) {
        add(previews,"",row.key);
        add(previews,sample,row.key);
      }
    }
    const totals=map=>new Map([...map].map(([key,ids])=>[key,ids.size]));
    return {termCategory:totals(categories),termPreview:totals(previews)};
  }

  function matches({items,group}, query, filters = {}) {
    const exact = searchKey(query);
    const parts=query.trim().split(/\s+/).map(searchKey).filter(Boolean);
    const found = new Map();
    for (const record of matchingRecords(items,query)) {
      if (filters.termPreview?.size && !filters.termPreview.has(previewOption(record))) continue;
      if (group==="words-action") {
        if (!inAction(record,filters.termCategory?.values().next().value)) continue;
      } else if (levels.some((id,i)=>filters[id]?.size && !filters[id].has(record.path[i]))) continue;
      const rank = !exact ? 0 : record.names.includes(exact) ||
        (parts.length>1 && parts.every(part=>record.names.includes(part))) ? 3 :
        record.names.some(s=>s.startsWith(exact)) ? 2 : record.names.some(s=>s.includes(exact)) ? 1 : 0;
      if (!found.has(record.key) || rank>found.get(record.key).rank) found.set(record.key,{record,rank});
    }
    const rows = [...found.values()];
    if (exact) rows.sort((a,b)=>b.rank-a.rank);
    return rows.map(match=>match.record);
  }

  // Personal folders and the separate R18 sheet keep their own search scopes.
  // Search and the workspace API expose the same positive, individual words.
  async function searchWords(query="") {
    const data=await load("words-all");
    const found=query ? matches(data,query) : data.items;
    return {items:found.filter(r=>!r.row.adult && r.row.source!=="my_tags"),missing:data.missing};
  }

  function choice({row,zh,path}, active, grid=els.tagGrid) {
    if (row.adult) return r18Library.card(row.adult,els.tagGrid);
    const button = element("button","word-choice expression-pick");
    button.type = "button";
    button.dataset.word = promptWordKey(row.parts[0]);
    const en = row.raw.replace(/\\([()])/g,"$1");
    const label = [zh,en,path.join(" › ")].join(" · ");
    button.dataset.label = row.source==="wardrobe" ? label+"\n"+row.note : label;
    if (state.activeGroup==="words-all" && (en.length>50 || zh.length>27)) {
      button.classList.add("long-field");
      button.title=label;
    }
    button.setAttribute("aria-label",label);
    const name = element("strong","",zh), english = element("span","word-en",en);
    const mark = element("span","word-mark");
    name.lang = "zh-CN";
    english.lang = "en";
    mark.setAttribute("aria-hidden","true");
    button.append(name,english,mark);
    paintPromptWord(button,active);
    button.onclick = event=>togglePromptWord(row.parts[0],zh,row.source,event);
    return catalogExamples.wrap(button,row,zh,grid);
  }

  function render(data,sourceRows,start=0) {
    const rows = sourceRows || (data.group==="words-all" && typeof allMaterials!=="undefined" ?
      allMaterials.termRows(data,state.query) : matches(data,state.query,state.filters));
    state.matches = {};
    catalogCount(rows.length);
    const grid=els.tagGrid;
    grid.replaceChildren();
    if (!rows.length) {
      const hint = element("div","grid-loading empty-catalog","没有匹配的词条");
      const faces = data.group==="words-action" && expressionLibrary.count(state.query);
      if (faces) {
        const open = element("button","","查看"+faces+" 个表情");
        open.type = "button";
        open.onclick = ()=>switchCatalogGroup("expression",state.query);
        hint.append(open);
      }
      const reset = element("button","","重置词条筛选");
      reset.type = "button";
      reset.onclick = ()=>els.clearFiltersBtn.click();
      hint.append(reset);
      grid.append(hint);
      return;
    }
    const groups=new Map();
    for (const record of rows) {
      const key=record.path[0];
      let title=key;
      if (data.group==="words-action") title=actionNames[key] || key;
      if (data.group==="words-all") {
        if (record.topic==="表情") title=record.topic;
        else if (record.topic==="动作") title=actionNames[key]?.split(" · ")[0] || key;
      }
      if (!groups.has(title)) groups.set(title,{title,items:[],examples:false});
      const group=groups.get(title);
      group.items.push(record);
      group.examples ||= hasExample(record.row);
    }
    const sections=[...groups.values()].flatMap(group=>{
      if (group.title!==characterCategory) return group;
      return allMaterials.seriesGroups(group.items,r=>r.path[1],!!state.query)
        .map(work=>({...work,examples:group.examples}));
    });
    if (data.group==="words-action" && !state.query) {
      const order=Object.values(actionNames);
      sections.sort((a,b)=>order.indexOf(a.title)-order.indexOf(b.title));
    }
    // Small works share rows. Supply one continuous order so a row spanning
    // several works can read every word, with matching preview indices.
    const ordered=sections.flatMap(group=>group.items);
    catalogFlow.show({
      items:ordered,groups:sections.map(({items,...group})=>({...group,total:items.length})),
      sectionTitle:sections[0].title,start,card:choice,prepare:highlightedPromptWords,
      sync:data.group==="words-all" ? el=>{ if (el.querySelector("[data-target]")) r18Library.sync(); } : undefined,
      previews:()=>ordered.map(r=>catalogExamples.example(r.row)).filter(Boolean)
    });
  }

  function reset() {
    paths=source=supplement=indexedClothing=indexedNative=fieldIndex=null;
    catalogExamples.reset();
    sections.clear();
    wordSections.clear();
    pieces=[];
  }
  return {load,directory,referenceGroups,primaryDirectory,facets,matches,searchWords,render,wardrobe,choice,counts,actionCounts,singleRecord,related,reset};
})();
