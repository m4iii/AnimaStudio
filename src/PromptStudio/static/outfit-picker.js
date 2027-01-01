"use strict";

// The picker reads the same indexes as the library, without changing its tab,
// filters, scroll position or the user's search.
const outfitPicker = (() => {
  const dialog=byId("outfitPicker"), results=byId("outfitResults"), query=byId("outfitQuery");
  const wordsTab=byId("outfitWords"), cardsTab=byId("outfitCards"), confirm=byId("outfitConfirm");
  const sections = {
    头饰:"head", 发饰:"head", 衬衫:"inner", 上衣:"top", 礼服:"dress", 套装:"dress",
    传统服饰:"dress", 泳装:"dress", 连体服:"dress", 制服:"dress", 护甲:"dress", 外套:"outer",
    裙子:"bottom", 裤子:"bottom", 袜子:"legs", 鞋子:"feet", 耳饰:"accent", 面部配饰:"accent",
    颈部配饰:"accent", 身体配饰:"accent", 手部配饰:"accent", 包袋:"accent", 衣领与袖口:"detail",
    纹样与材质:"fabric", 服装细节:"detail", 武器:"props", 随身道具:"props",
    身份设定:"identity", 发型:"hair", 眼睛:"eyes", 身体部位:"features", 二次元属性:"features", 二创属性:"features",
    "姿势-基础姿势":"pose", 基础姿势:"pose", 手势:"hand", 手臂姿势:"arm", 腿部姿势与移动:"leg",
    日常行为:"daily", 物体互动:"holding", 多人互动:"duo", 招牌梗:"signature",
    背景:"background", 视角构图:"composition", 构图描述:"composition", 画风:"art", 色彩光影:"light"
  };
  const faces={"笑容与喜悦":"smile","眼睛与视线":"gaze","嘴型与脸颊":"mouth","特殊表情":"special"};
  const base=raw=>conflictKey(promptWordKey(raw));
  const sourceFor={sets:"clothing",character:"character",artist:"artist",actionCombo:"action",sceneCombo:"scene"};
  const searchKey=value=>filterKey(String(value || "").replace(/\\([()])/g,"$1"));
  const emptyIndex=()=>new Map(outfitPanel.layers.map(l=>[l.id,[]]));
  // Mixed outfit descriptions also contain scenery, lighting and quality
  // instructions. Prefer a standalone catalog match, then a concrete noun.
  const details=[
    ["quality",/intricate details|high quality|highres|masterpiece|ultra-detailed/],
    ["light",/^(?:gold|soft mint green accents|eggplant accent)$/],
    ["nature",/^(?:green leaves on rose|thorns|bat \(animal\))$/],
    ["background",/^(?:halloween|neon night|pastel world|harvest vibes|eiffel vibe|elegant and holy atmosphere)$/],
    ["identity",/^(?:jiangshi|femme fatale|beatnik|unconventional maid|potari shrine maiden|grunge gal|fantasy bard aesthetic|.*\(cosplay\))$/],
    ["work",/^(?:balala the fairies|asahi breweries)$/],
    ["daily",/^kyuudou$/],
    ["arm",/^hugging legs/],
    ["head",/^(?:bandaged head|ofuda on head)$/],
    ["features",/^(?:pink blood|blood on bandages|blood from mouth|underboob|nipples|aged leg)$/],
    ["props",/^(?:jack-o'-lantern|halloween ornaments|towel on arm)$/],
    ["accent",/\b(?:ornaments?|jewel|gemstone|gem|aiguillette|ofuda|emblem)\b|^cross$/],
    ["inner",/^(?:guimpe|tied shir|black bikini top)/],
    ["top",/tunic underneath/],
    ["bottom",/^(?:panties \(visible\)|(?:heart )?maebari|no panties)$/],
    ["dress",/^(?:divine habit|hagoromo|full set of battle-worn plate and chainmail|loungewear)$/],
    ["art",/\b(?:aesthetic|style|vibe|vintage|gothic|glam|elegance|chic|minimalist|kawaii|bohemian|wuxia|xianxia|glamour|hygge|hanfu-inspired|chanel inspired|french girly)\b/],
    ["head",/\b(?:fedora|ushanka|turban|headpiece|hat|beret|cap|scrunchie|hair ribbon|hairpin|headwear|headset|guanmao|petal on head)\b/],
    ["outer",/\b(?:over-robe|overcoat|coat|cape|capelet|mantle|puffer|jacket|cloak|cardigan)\b(?! (?:buttons?|pockets?|sleeves?))/],
    ["inner",/\b(?:over-shirt|undershirt|blouse|camisole|corset|bodice|underlayer|high-neck inner|sarashi)\b/],
    ["dress",/\b(?:gown|dress|dresses|outfit|costume|armor|robes?|attire|uniform|kimono|qujupao|tabard|hauberk|breastplate)\b/],
    ["top",/\b(?:sweater|turtleneck|hoodie|jersey|vest|pullover)\b/],
    ["bottom",/\b(?:skirts?|trousers|bloomers|joggers|pants|jeans|shorts|loincloth)\b/],
    ["legs",/\b(?:socks|tights|stockings|pantyhose|legwear)\b/],
    ["feet",/\b(?:shoes|oxfords|loafers|boots|heels|sneakers)\b/],
    ["accent",/\b(?:handbag|backpack|bag|clutch|sash|ribbons?|bows?|belts?|earrings|gloves|necklace|pouch(?:es)?|choker|brooch|pin|bowtie|necktie|piercing|chains?|bandaid|vambraces|pauldrons|arm warmers|corsage)\b/],
    ["detail",/\b(?:sleeves?|cuffs?|v-neck|buttons?|buttoned|neckline|collar|zipper|zip-up|straps?|hood|ruffles|epaulettes|clothes|clothing|fashion|streetwear|techwear|high-waist|frills|lapel|tassels?|buckles?|trim|hemline|pocket|closures|lining|piping|pankou|folds|shoulder flaps)\b/],
    ["fabric",/\b(?:embroidery|material|print|plaid|fabric|pattern|patterned|leather|lace|silk|knit|chiffon|denim|velvet|mesh|argyle|silken)\b/],
    ["light",/\b(?:lights|lighting|candlelight|sunlight|golden hour|bokeh|colors|cinema tone|glow|color block|gold theme|navy theme)\b|(?:^| )light$/],
    ["props",/\b(?:gourd|staff|blade|pager|jingle bell|christmas present|pom pom|bible)\b/],
    ["features",/\b(?:forehead mark|midriff peek|exposed hips|stitched face|stitched neck)\b/],
    ["composition",/\b(?:portrait|architectural frame)\b/],
    ["background",/\b(?:farmhouse|park|terrace|university|cafe|street|forest|sky|sunset|city|garden|library|room|bedroom|shop|ranch|autumn|foliage|sports field|brick path|urban night|diner night|christmas tree|falling maple leaves)\b/]
  ];
  // The composition library also supplies individual phrases. Keep camera
  // instructions intact and classify a clear subject or action by its meaning.
  function phraseLayer(word) {
    const text=word.replace(/^\(/,"");
    if (/^(?:close-up|medium shot|cowboy shot|extreme |tight |pov )/.test(text)) return "composition";
    if (/^(?:looking|gazing|staring) /.test(text)) return "gaze";
    if (/^(?:smiling|[\w -]+ smile)\b/.test(text)) return "smile";
    if (/^(?:sitting|standing|leaning|lying|kneeling|crouching|curled up) /.test(text)) return "pose";
    if (/^(?:walking|dancing|strolling) /.test(text)) return "leg";
    if (/^(?:eating|watering|reading|working|practicing|fishing|listening|drawing|riding|soaking) /.test(text)) return "daily";
    if (/^(?:wearing|both wearing) /.test(text)) {
      const piece=text.replace(/^(?:both )?wearing (?:an? )?/,"");
      if (!/\b(?:and|over|with|under)\b/.test(piece)) return outfitPanel.inferLayer(piece) || "detail";
      return "detail";
    }
    if (/^(?:sunlight|dappled sunlight|golden hour|the (?:sunlight|lighting)|her face is .*illuminated)\b/.test(text)) return "light";
    if (/^(?:at |on a |in a |inside |during |the background |the sky |the scene )/.test(text)) return "background";
    return "composition";
  }
  function recordLayer(record,word,fallback) {
    if (record.layer) return record.layer;
    const [parent,sub]=record.path;
    if (parent==="角色图鉴" || fallback==="work") return fallback;
    if (parent==="背景" && sub==="天气/大气/时间") return "weather";
    if (sub==="耳朵形态") return outfitPanel.inferLayer(word) || "animal";
    if (sub==="年龄变化") return "age";
    // "Collar" describes both a garment neckline and a separate neck accessory.
    if (parent==="衣领与袖口" && word.endsWith(" collar"))
      return /项圈|颈圈/.test(record.zh) ? "accent" : "detail";
    if (parent==="二创属性") {
      if (sub==="整体服装变化") return "detail";
      if (sub==="整体配色变化") return "light";
      if (sub==="性格/角色变化" || sub==="其他设定变化") return "identity";
      if (sub==="局部服饰/配件变化") {
        if (word==="alternate weapon") return "props";
        if (/^(?:no |missing )| switch$/.test(word)) return "detail";
      }
    }
    return outfitPanel.inferLayer(word) || (parent==="构图描述" ? phraseLayer(word) : fallback);
  }
  // Use the meaning of a field, not the name of the sheet that supplied it.
  function sheetLayer({category,en}) {
    if (en==="adult") return "age";
    if (en==="uncensored") return "quality";
    if (/^(?:from (?:behind|below|side)|sideways)$/.test(en)) return "composition";
    if (/^(?:faceless male|faceless female)$/.test(en)) return "features";
    if (/^(?:bed|sofa|car)$/.test(en)) return "props";
    if (["高潮","事后","射精","体液"].includes(category)) return "reaction";
    if (/^(?:public sex|exhibitionism|voyeur|peeping)$/.test(en)) return "duo";
    if (/^(?:legs |leg |spread legs)/.test(en)) return "leg";
    return ({"状态":"detail","人数":"people","体位":"pose","辅助姿势":"pose",
      "男性身体":"features","女性身体":"features","玩具/道具":"props","BDSM":"duo",
      "场景":"background","镜头":"composition","内部视角":"composition","体液":"features"})[category] || "duo";
  }
  const byGroup=new Map(), categories=byId("outfitCategories"), kinds=byId("outfitKinds");
  const retry=byId("outfitRetry"), exclude=byId("outfitExclude");
  const flow=continuousGrid(results);
  setGridZoom(results,1);
  let library, layer, opener, generation=0, view="words", timer;
  let words=[], cards=[], ready=false, topic="";

  async function build() {
    const terms=new Map(), lists=emptyIndex(), seen=new Map(), presets=emptyIndex();
    function add(record,id) {
      const {row,zh}=record, raw=row.parts[0], key=promptWordKey(raw), word=base(raw);
      id=terms.get(word) || recordLayer(record,word,id);
      if (!id || !key || !lists.has(id)) return;
      if (seen.has(key)) {
        seen.get(key).tokens+="\n"+filterKey(zh);
        return;
      }
      const entry={record,tokens:[raw,zh,...(record.names || []),record.series,...record.path].map(searchKey).join("\n")};
      lists.get(id).push(entry);
      seen.set(key,entry);
      terms.set(word,id);
      if (zh && zh!==raw) rememberLabels({[raw]:zh});
    }
    function simple(raw,zh,id,source,names=[],path=[]) {
      add({row:{raw,name:raw,name_zh:zh,source,parts:[raw]},path,zh,names},id);
    }
    const works=new Set();
    function addWork(name,label) {
      if (!name || name==="未标注作品" || works.has(name)) return;
      works.add(name);
      const raw=name.replace(/\\([()])/g,"$1").replace(/[()]/g,"\\$&");
      simple(raw,label || name,"work","character",[name],["作品参考"]);
    }
    for (const [word,zh] of Object.entries({
      solo:"单人","1girl":"一名女性","1boy":"一名男性","1other":"一名其他性别角色",
      "2girls":"两名女性","2boys":"两名男性","3girls":"三名女性","3boys":"三名男性",
      "multiple girls":"多名女性","multiple boys":"多名男性","multiple others":"多名其他性别角色",
      "male focus":"以男性为主","female focus":"以女性为主","no humans":"无人"
    })) simple(word,zh,"people","character",[],["人数与性别"]);
    for (const [word,zh] of Object.entries({
      spring:"春季",summer:"夏季",autumn:"秋季",winter:"冬季",noon:"正午",afternoon:"下午",
      midnight:"午夜",sunny:"晴天",cloudy:"多云",wind:"风",foggy:"有雾"
    })) simple(word,zh,"weather","scene",[],["时间与天气"]);
    for (const [id,fields] of Object.entries({
      age:{child:"儿童","young girl":"少女","young boy":"少年",teenager:"青少年",adult:"成年人","young adult":"青年","mature female":"成女","mature male":"成年男性",elderly:"老年人",loli:"萝莉",shota:"正太"},
      animal:{kyuubi:"九尾","nine tails":"九条尾巴","multiple tails":"多条尾巴","animal ear fluff":"兽耳绒毛","fox ears":"狐耳","fox tail":"狐尾"},
      specialFeatures:{halo:"光环",horns:"角",wings:"翅膀","third eye":"第三只眼"},
      nature:{butterfly:"蝴蝶","blue butterfly":"蓝蝴蝶",bird:"鸟",cat:"猫",fox:"狐狸",tree:"树",flower:"花",grass:"草"},
      quality:{masterpiece:"杰作","best quality":"最佳质量",highres:"高分辨率",absurdres:"超高分辨率"}
    })) {
      for (const [raw,zh] of Object.entries(fields)) simple(raw,zh,id,"tag");
    }
    // Register explicit franchise tags before the mixed style directory,
    // which also lists some of them as techniques.
    for (const row of workStyles.items) {
      addWork(row.parts[0],row.tooltip_zh?.[row.parts[0]] || row.name);
    }
    const colors=api("/api/facets?group=character&sidebar=1").catch(()=>null);
    const supplemental=typeof catalogWords==="undefined" ? {} : catalogWords.related().catch(()=>({}));
    const sheet=r18Library.load().catch(()=>({items:[]}));
    const facesData=await expressionLibrary.loadView();
    for (const field of (await colors)?.facets || []) {
      if (field.id!=="hair" && field.id!=="eye") continue;
      for (const item of field.values) {
        // The facet value alone is a colour ("black"), not a usable hair tag.
        const [raw,zh]=item.label.split(" · ");
        if (raw && zh) simple(raw,zh,field.id==="hair" ? "hairColor" : "eyeColor","character",item.search);
      }
    }
    for (const item of facesData.items)
      simple(item.en.replace(/[()]/g,"\\$&"),item.zh,faces[item.section] || "mood","expression",item.keys,[item.section,item.label.split(" · ")[0]]);
    const extra=typeof catalogWords!=="undefined";
    if (extra) {
      const mixed=[];
      for (const name of ["clothing","character","action","scene","artist"]) {
        const data=await catalogWords.load("words-"+name);
        for (const record of data.items) {
          const category=record.path[0];
          if (category==="角色图鉴") {
            add(record,"character");
            const [name,zh]=(record.series || "").split(" · ");
            // A translated heading alone is not a valid prompt. Take the
            // original work tag only from explicit catalog metadata.
            const credit=name || record.row.note?.match(/^作品 tag[：:][ \t]*([^\r\n]+)/mi)?.[1].trim();
            addWork(credit,zh || record.path[1]);
            continue;
          }
          if (category==="穿搭细节" || category==="秋季穿搭") { mixed.push(record); continue; }
          add(record,sections[category]);
        }
      }
      for (const record of mixed) {
        const raw=base(record.row.parts[0]);
        add(record,details.find(([,pattern])=>pattern.test(raw))?.[0] || "detail");
      }
    }
    for (const item of (await sheet).items) {
      if (item.stage==="负面" || outfitPanel.inferLayer(base(item.en))==="rating") continue;
      simple(item.en,item.zh,sheetLayer(item),"r18",[],[item.category]);
    }
    const extraTerms=new Map();
    for (const [id,fields] of Object.entries(await supplemental)) {
      if (!lists.has(id)) continue;
      for (const word of fields) if (!terms.has(word)) extraTerms.set(word,id);
    }
    for (const item of outfitPanel.layers) {
      const common=Object.keys(item.picks || {});
      if (!common.length) continue;
      for (const raw of common) simple(raw,item.picks[raw],item.id,"clothing");
      const early=common.map(raw=>seen.get(raw)).filter(Boolean);
      lists.set(item.id,[...early,...lists.get(item.id).filter(entry=>!early.includes(entry))]);
    }
    if (typeof toolsLibrary!=="undefined") {
      const data=await toolsLibrary.load();
      for (const row of [...data.items,...workStyles.items]) {
        if (row.parts.length<2 || row.id===workStyles.legacyId) continue;
        if (row.source==="qianteng" || (row.source==="raven" && row.category==="秋季穿搭")) {
          // Group the wardrobe by source here only. Its themes remain searchable
          // on the shared row and keep their own filters in the main library.
          const category=row.source==="qianteng" ? row.library || "千藤的衣柜" : "秋冬穿搭";
          presets.get("sets").push(cardEntry(toolsLibrary.preset(row),row,category));
          continue;
        }
        // Give each preset one home. Its constituent words keep their own
        // types, even if the same word appears on several different cards.
        let id;
        if (row.source===workStyles.source) {
          id="workStyle";
          for (const raw of row.parts.slice(1)) {
            if (!terms.has(base(raw))) simple(raw,row.tooltip_zh[raw] || raw,"art",row.source,[],["画风","插画与截图"]);
          }
        } else if (row.source==="composition_style") id="sceneCombo";
        else if (row.category==="招牌梗") id="actionCombo";
        else if (row.category==="身份设定") id="identity";
        else if (row.category==="二次元属性") {
          const face=row.parts.some(part=>outfitPanel.layers.some(l=>l.group==="expression" && l.id===terms.get(base(part))));
          id=face ? "expressionCombo" : "identity";
        }
        if (id) presets.get(id).push(cardEntry(toolsLibrary.preset(row),row));
      }
    }
    return {terms,lists,presets,extraTerms};
  }
  function cardEntry(tag,row,category) {
    const tokens=[tag.name,tag.name_zh,tag.raw,row?.search,...Object.values(tag.tooltip_zh || {})].map(searchKey).join("\n");
    return {tag,row,tokens,category};
  }
  function warm() {
    if (!library) {
      const request=build();
      library=request;
      request.then(data=>{
        if (library===request) outfitPanel.index(data);
      },()=>{ if (library===request) library=null; });
    }
    return library;
  }
  function initial(name) {
    const letter=name.trim().charAt(0).toUpperCase();
    return /[A-Z]/.test(letter) ? letter : /\d/.test(letter) ? "0–9" : "其他";
  }
  // The two large directories share the main library's virtual page reader.
  // Never expand thousands of character cards just to open the picker.
  async function nativeIndex(source,records) {
    const data=source==="artist" ? await api("/api/catalog-index") : await materialIndex.load();
    if (source==="artist" || source==="character") {
      const character=source==="character";
      const names=new Map(records.map(({record,tokens})=>[base(record.row.parts[0]),{title:record.path[1],tokens}]));
      return data.groups[source].map(([id,name,slot,work])=>{
        const known=character && names.get(base(name));
        const series=character ? data.labels[work] : "";
        const category=character ? known?.title || series?.split(" · ").at(-1) || "未标注作品" : initial(name);
        const tokens=known?.tokens || [name,series,category].map(searchKey).join("\n");
        return {id,slot,category,tokens};
      });
    }
    const entries=[];
    const singles=new Set(data.single_ids);
    const titles=new Map((data.groups[source] || []).map(([id,,,key])=>[id,data.labels[key]?.split(" · ").at(-1)]));
    const ids=[...titles.keys()].filter(id=>!singles.has(id));
    for (let start=0;start<ids.length;start+=150) {
      const params=new URLSearchParams();
      for (const id of ids.slice(start,start+150)) params.append("id",id);
      const page=await api("/api/catalog-cards?"+params);
      for (const item of page.items) {
        const tag=materialSelection(item);
        entries.push(cardEntry(tag,null,titles.get(tag.id)));
      }
    }
    return entries;
  }
  function loadCards(source,records) {
    if (!byGroup.has(source)) {
      const request=nativeIndex(source,records);
      byGroup.set(source,request);
      request.catch(()=>{ if (byGroup.get(source)===request) byGroup.delete(source); });
    }
    return byGroup.get(source);
  }

  const random=()=>!byId("randomActions").hidden;
  const selected=id=>state.selected.has(id) && (!random() || state.fixed.has(id));
  function pick(tag,id) {
    setConfirm(false);
    if (tag.type==="artist") tag=artistView.selectedByKey(promptWordKey(tag.raw)) || tag;
    const removing=selected(tag.id);
    if (!removing && outfitPanel.excludes(id)) outfitPanel.apply(id,false);
    if (random() && state.selected.has(tag.id) && !removing) {
      state.fixed.add(tag.id);
      renderFixedTags();
      r18Library.sync();
      studioDraft.schedule();
    } else {
      rememberLabels(tag.tooltip_zh);
      toggleTag(tag);
    }
    sync();
  }
  function pickWord(raw,zh,source,event) {
    event?.preventDefault();
    event?.stopPropagation();
    setConfirm(false);
    const id=outfitPanel.layerFor(raw);
    const key=promptWordKey(raw);
    const match=outfitPanel.items(id).find(item=>!item.cardId && promptWordKey(item.raw)===key);
    if (match && !outfitPanel.excludes(id)) {
      removePositiveWord(match.raw,{random:random()});
      return;
    }
    if (match) {
      outfitPanel.apply(id,false);
      return;
    }
    const previous=[...state.selected.values()].find(t=>t.type==="tag" && promptWordKey(t.raw)===key);
    pick(previous || promptTag(raw,zh,source),id);
  }
  function sync() {
    if (!layer || !dialog.open) return;
    const items=outfitPanel.items(layer.id), off=outfitPanel.excludes(layer.id);
    byId("outfitDefault").textContent=items.length ? "沿用标签" : "不指定";
    byId("outfitDefault").setAttribute("aria-pressed",String(!off));
    byId("outfitExclude").setAttribute("aria-pressed",String(off));
    if (off || !items.length) setConfirm(false);
    const picked=byId("outfitPicked");
    outfitPanel.fillChips(picked,layer,items,off,query);
    if (!items.length && !off) picked.textContent=layer.id==="artist" ? "点击画师添加，再点一次移除。" :
      view==="cards" ? "选整张卡会加入关联词，也可以单选卡内词条。" : "点击词条添加，再点一次移除。";
    paintSelection(results);
  }
  function paintSelection(root) {
    const active=new Set(view==="words" && !outfitPanel.excludes(layer.id) ?
      outfitPanel.items(layer.id).filter(item=>!item.cardId).map(item=>promptWordKey(item.raw)) : []);
    for (const button of root.querySelectorAll(".outfit-choice")) {
      const on=active.has(button.dataset.word);
      button.setAttribute("aria-pressed",String(on));
      button.querySelector(".word-mark").textContent=on ? "✓" : "+";
      button.title=(on ? "移除 " : "添加 ")+button.dataset.label;
    }
    for (const card of root.querySelectorAll(".tag-card")) {
      const on=selected(card.dataset.id) || !!(card.dataset.artist && selected(artistView.selectedByKey(card.dataset.artist)?.id));
      card.classList.toggle("selected",on);
      card.setAttribute("aria-pressed",String(on));
    }
  }
  function wordNode({record}) {
    const {row,zh}=record, raw=row.parts[0];
    const node=typeof catalogWords!=="undefined" ? catalogWords.choice(record,new Set(),results) :
      expressionLibrary.card({en:raw,zh},new Set(),results);
    const button=node.matches(".word-choice") ? node : node.querySelector(".word-choice");
    button.classList.remove("expression-pick");
    button.classList.add("outfit-choice");
    button.onclick=()=>pickWord(raw,zh,row.source);
    return node;
  }
  function cardNode({tag,row}) {
    const add=()=>pick(tag,layer.id);
    if (row) return toolsLibrary.card(row,results,add,pickWord);
    const node=createTagCard(tag.cached ? tag : {...tag,image:""},add,"暂无预览",pickWord);
    if (tag.type==="artist") node.dataset.artist=promptWordKey(tag.raw);
    return node;
  }
  // Reuse source categories when they describe this part. A full outfit's
  // theme (or who wrote it) is not a useful category for a single accessory.
  const garmentTopics={
    head:[
      ["发夹与发簪",/hair ?(?:pins?|clips?|sticks?|comb|barrette)|barrette|kanzashi/],
      ["发带与发箍",/headband|hairband|hair band|hair tie|scrunchie|hair ribbon|hair bow|hair rings?|head ribbon|fake animal ears/],
      ["头巾与头纱",/scarf|veil|bandana|turban|hijab|head wrap|wimple/],
      ["冠冕与头冠",/crown|tiara|circlet|diadem|coronet|laurel/],
      ["头盔与护具",/helm|visor|goggles|headset|protector|head-mounted|earmuffs/],
      ["花饰与花环",/flower|floral|wreath|blossom/],
      ["帽饰与细节",/hat ornament|hat ribbon|hat bow|hat feather|headwear ribbon/],
      ["帽子",/\b(?:hat|cap|beret|fedora|beanie|bonnet|hood|ushanka|headwear|nightcap|bicorne|tricorn|kepi|deerstalker|mortarboard|boater|sombrero)\b/],
      ["造型发饰",/hair|headdress|headpiece/]
    ],
    inner:[["衬衫与上衣",/shirt|blouse|jersey/],["背心与吊带",/camisole|tank top|vest/],["短上衣",/crop|tube top|halter/],["束身衣",/corset|bodice/]],
    top:[["毛衣与针织",/sweater|knit|turtleneck|pullover/],["卫衣",/hoodie|sweatshirt/],["马甲",/vest/],["短上衣",/top|cropped/]],
    dress:[["泳装",/bikini|swim|水着/],["制服与套装",/uniform|suit\b|serafuku|school/],["礼服与连衣裙",/dress|gown|pinafore/],["传统服饰",/kimono|yukata|hanfu|cheongsam|sari|dirndl|qipao/],["主题服饰",/outfit|cosplay|costume/],["护甲",/armor|armour/]],
    outer:[["夹克与西装",/jacket|blazer/],["大衣与风衣",/coat|parka|windbreaker|puffer/],["披风与披肩",/cape|cloak|poncho|shawl|mantle/],["开衫与罩衫",/cardigan|haori|robe|shrug/]],
    bottom:[["裙装",/skirt|sarong|kilt/],["短裤",/shorts|bloomers/],["长裤",/pants|jeans|trousers|joggers/]],
    legs:[["长筒袜",/thighhigh|kneehigh|knee-high|stocking/],["连裤袜与打底裤",/tights|pantyhose|leggings/],["短袜与中筒袜",/socks/],["腿饰与袜套",/garter|warmers|strap/]],
    feet:[["靴子",/boot/],["运动鞋",/sneaker|athletic|sports shoes/],["高跟鞋",/heel|stiletto|pump/],["凉鞋与拖鞋",/sandal|slipper|flip-flop|geta/],["平底鞋",/loafer|flats|mary janes|oxfords/]],
    accent:[["耳饰",/\bear\b|earring|earclip|earphone|earpiece/],["颈部配饰",/scarf|neck|tie\b|choker|collar|pendant/],["手部配饰",/glove|wrist|bracelet|bangle|armlet|cuffs|mittens|watch/],["面部配饰",/glasses|mask|eyepatch/],["包袋",/bag|backpack|clutch|pouch|tote/],["腰带与腰饰",/belt|sash|waist|\bobi\b/]],
    fabric:[["纹样与印花",/print|pattern|dot|plaid|stripe|checkered|camouflage/],["刺绣与蕾丝",/embroidery|embroidered|lace/],["面料与质感",/knit|cotton|leather|denim|silk|velvet|fur|metal|fabric|sheer/]],
    detail:[["衣领与领口",/collar|neck|lapel/],["袖子与袖口",/sleeve|cuff/],["纽扣与系带",/button|strap|zip|lace/]]
  };
  // Moved words must not retain a misleading subsection from their source.
  const extraTopics={
    identity:"身份与职业",hair:"特殊发型",eyes:"眼型与瞳孔",features:"身体特征",
    smile:"微笑与笑声",mood:"神态与情绪",mouth:"嘴型与脸颊",gaze:"目光与视线",
    hand:"手势与指向",arm:"手臂与手位",pose:"基础体位",leg:"腿部与伸展",duo:"多人互动",
    holding:"持物与道具",daily:"日常活动",background:"环境与景物",props:"生活物品",
    art:"画法与风格",light:"整体色调与配色"
  };
  function sectionName(entry) {
    const {record,row,category}=entry;
    if (layer.id==="sets") return category || "其他穿搭";
    if (!record) {
      if (row?.source===workStyles.source) return row.kind==="game" ? "游戏" : "动漫";
      return category || (row && toolsLibrary.sectionName(row)) || layer.label;
    }
    const [parent,sub]=record.path, key=base(record.row.parts[0]);
    if (layer.id==="work") return initial(key);
    if (layer.id==="people") {
      if (/^(?:solo|1\D|no humans)/.test(key)) return "单人与无人";
      return key.endsWith("focus") ? "主体侧重" : "多人";
    }
    if (layer.id==="weather") {
      if (/^(?:spring|summer|autumn|winter)$/.test(key)) return "季节";
      if (/^(?:dawn|sunrise|morning|day|daytime|noon|afternoon|evening|sunset|twilight|dusk|night|nighttime|midnight)$/.test(key)) return "时段";
      return "天气与大气";
    }
    if (parent==="二创属性" && sub) return sub.replace(/\//g,"与");
    if (layer.group==="clothing") {
      if (parent==="贴身衣物") return sub;
      const match=garmentTopics[layer.id]?.find(([,pattern])=>pattern.test(key));
      if (match) return match[0];
      if (layer.id==="head" && parent==="发饰") return "造型发饰";
      if (layer.id==="accent" && parent?.endsWith("配饰")) return parent;
      if (layer.id==="dress" && ["传统服饰","制服","泳装","护甲","连体服"].includes(parent)) return parent==="制服" ? "制服与套装" : parent;
      return "其他"+layer.label;
    }
    if (["hairColor","eyeColor"].includes(layer.id)) {
      if (/multi|two-tone|gradient|split|rainbow|heterochromia|streaked|inner hair/.test(key)) return "多色与渐变";
      if (/black|grey|white|silver/.test(key)) return "黑白灰";
      return "彩色";
    }
    if (layer.id==="age") {
      if (/child|young (?:boy|girl)|^teen|^loli|^shota/.test(key)) return "儿童与青少年";
      if (/adult|mature|elderly|old (?:man|woman)/.test(key)) return "成年人及老年人";
      return "年龄变化";
    }
    if (layer.id==="animal") return /tail|kyuu?bi/.test(key) ? "尾巴" : "耳形与绒毛";
    if (layer.id==="specialFeatures") return /horn|antler|wing|halo/.test(key) ? "角、翼与光环" : "其他特殊特征";
    if (layer.id==="nature") {
      if (/butterfl|insect|beetle|dragonfly|firefl/.test(key)) return "昆虫";
      if (/flower|tree|plant|leaves|grass|rose|petals|moss|blossoms|vines|foliage|branch/.test(key)) return "花草树木";
      return "动物";
    }
    if (layer.id==="features") {
      if (/\b(?:skin|makeup|tattoo|freckles|lipstick)\b/.test(key)) return "皮肤与妆容";
    }
    if (layer.id==="pose" && key==="head tilt") return "头部姿态";
    if (layer.id==="leg" && key==="crossed ankles") return "脚部与脚踝姿态";
    if (layer.id==="daily" && /^(?:adjusting|tying|putting on|taking off)|\b(?:lift|tug|pull)$/.test(key)) return "穿衣与整理";
    if (layer.id==="light" && /light|bloom|flare|shadow|glow|bokeh|caustics|diffraction/.test(key)) return "光线形态与光学效果";
    if (layer.id==="props" && /lamp|torch|flashlight|lantern|chandelier|glowstick/.test(key)) return "灯具";
    const original=sections[parent] || faces[parent] || (record.row.source==="expression" ? "mood" : "");
    if (layer.id!==original && extraTopics[layer.id]) return extraTopics[layer.id];
    if (sub && sub!=="up喜欢") return sub.replace(/\s*\/\s*/g,"与");
    return parent || layer.label;
  }
  function grouped(items) {
    if (layer.id==="character")
      return allMaterials.seriesGroups(items,e=>e.category || e.record.path[1]).map(group=>({...group,examples:true}));
    const groups=new Map();
    for (const item of items) {
      const title=sectionName(item);
      if (!groups.has(title)) groups.set(title,{title,items:[],examples:true});
      groups.get(title).items.push(item);
    }
    if (layer.id==="artist" || layer.id==="work") return [...groups.values()].sort((a,b)=>a.title.localeCompare(b.title,"en"));
    return [...groups.values()].sort((a,b)=>Number(a.title.startsWith("其他"))-Number(b.title.startsWith("其他")));
  }

  function matches(items) {
    const terms=query.value.trim().split(/\s+/).map(searchKey).filter(Boolean);
    return terms.length ? items.filter(item=>terms.every(t=>item.tokens.includes(t))) : items;
  }

  // Each heading, its sidebar entry and its scrollbar stop share one range.
  function draw(groups) {
    const visible=topic ? groups.filter(group=>group.title===topic) : groups;
    for (const button of categories.children)
      button.setAttribute("aria-pressed",String(button.dataset.topic===topic));
    if (!visible.length) {
      flow.clear();
      results.textContent=!ready && view==="cards" ? "正在读取"+layer.label+"…" :
        query.value.trim() ? "没有匹配的"+(view==="cards" ? "素材卡" : "词条") : "这个分类暂无可选内容";
      return;
    }
    const wordsMode=view==="words";
    results.classList.toggle("outfit-cards",!wordsMode);
    const paged=!wordsMode && (layer.id==="character" || layer.id==="artist");
    const pages=paged ? {
      sections:visible.map(({title,series,items})=>({title,series,total:items.length})),
      read:allMaterials.pageReader(visible.flatMap(group=>group.items)),
      card:tag=>cardNode({tag})
    } : {sections:visible,card:cardNode};
    flow.show({
      sectionTitle:layer.label,
      ...(wordsMode ? {groups:visible,card:wordNode} : pages),
      sync:root=>{
        if (!wordsMode) syncTooltipWords(root);
        paintSelection(root);
      }
    });
  }
  function render() {
    const foundWords=matches(words), foundCards=matches(cards);
    wordsTab.textContent="词条 "+foundWords.length;
    cardsTab.textContent="素材卡 "+foundCards.length;
    if (!cards.length && words.length) view="words";
    else if (!words.length && cards.length) view="cards";
    kinds.hidden=!(words.length && cards.length);
    wordsTab.hidden=cardsTab.hidden=kinds.hidden;
    wordsTab.setAttribute("aria-pressed",String(view==="words"));
    cardsTab.setAttribute("aria-pressed",String(view==="cards"));
    const items=view==="words" ? foundWords : foundCards;
    const groups=grouped(items);
    if (!groups.some(group=>group.title===topic)) topic="";
    categories.replaceChildren();
    categories.hidden=groups.length<2;
    byId("outfitSize").textContent=kinds.hidden && items.length ?
      items.length.toLocaleString()+(view==="cards" ? " 张素材卡" : " 个词条") : "";
    if (!categories.hidden) {
      for (const {title,items:members} of [{title:"",items},...groups]) {
        const button=document.createElement("button");
        button.type="button";
        button.dataset.topic=title;
        button.setAttribute("aria-controls","outfitResults");
        const name=document.createElement("span"), count=document.createElement("small");
        name.textContent=title || "全部";
        count.textContent=members.length.toLocaleString();
        button.append(name,count);
        button.onclick=()=>{
          topic=title;
          draw(groups);
        };
        categories.append(button);
      }
    }
    categories.scrollTop=categories.scrollLeft=0;
    draw(groups);
    sync();
  }
  function retryMessage(message) {
    retry.textContent=message+"，点击重试";
    retry.hidden=false;
  }
  async function load() {
    const seq=++generation;
    flow.clear();
    ready=false;
    words=cards=[];
    topic="";
    wordsTab.hidden=cardsTab.hidden=kinds.hidden=categories.hidden=retry.hidden=true;
    byId("outfitSize").textContent="";
    categories.replaceChildren();
    results.textContent="正在读取"+layer.label+"…";
    let data;
    try { data=await warm(); }
    catch {
      if (seq===generation) {
        results.replaceChildren();
        retryMessage("词库读取失败");
      }
      return;
    }
    if (seq!==generation) return;
    words=data.lists.get(layer.id);
    cards=data.presets.get(layer.id);
    const source=sourceFor[layer.id];
    if (!source || typeof materialIndex==="undefined") {
      ready=true;
      render();
      return;
    }
    if (!layer.cardsOnly) render();
    try {
      const native=await loadCards(source,words);
      if (seq!==generation) return;
      cards=[...native,...cards];
    } catch {
      if (seq!==generation) return;
      retryMessage("部分素材卡读取失败");
    }
    ready=true;
    if (view==="cards" || !words.length) render();
    else if (cards.length) {
      kinds.hidden=cardsTab.hidden=wordsTab.hidden=false;
      byId("outfitSize").textContent="";
      cardsTab.textContent="素材卡 "+matches(cards).length;
    }
  }
  function setConfirm(show,restoreFocus=false) {
    confirm.hidden=!show;
    exclude.setAttribute("aria-expanded",String(show));
    if (show) byId("outfitAccept").focus({preventScroll:true});
    else if (restoreFocus) exclude.focus({preventScroll:true});
  }
  function open(target,button) {
    layer=target;
    opener=button;
    query.value="";
    view=layer.cardsOnly ? "cards" : "words";
    setConfirm(false);
    byId("outfitPickerTitle").textContent="选择"+layer.label;
    byId("outfitOptions").hidden=!layer.off;
    exclude.textContent=layer.off || "";
    byId("outfitConfirmText").textContent="暂时排除"+layer.label+"？";
    query.placeholder="搜索"+layer.label+"名称或提示词";
    dialog.showModal();
    load();
    sync();
    query.focus();
  }
  retry.onclick=()=>load();
  wordsTab.onclick=()=>{ view="words"; topic=""; render(); };
  cardsTab.onclick=()=>{ view="cards"; topic=""; render(); };
  query.oninput=()=>{
    clearTimeout(timer);
    timer=setTimeout(()=>{
      if (layer && (words.length || cards.length)) { topic=""; render(); }
    },80);
  };
  byId("outfitDefault").onclick=()=>{
    setConfirm(false);
    if (outfitPanel.excludes(layer.id)) outfitPanel.apply(layer.id,false);
  };
  exclude.onclick=()=>{
    if (outfitPanel.excludes(layer.id)) outfitPanel.apply(layer.id,false);
    else if (outfitPanel.items(layer.id).length) setConfirm(confirm.hidden);
    else outfitPanel.apply(layer.id,true);
  };
  byId("outfitConfirmClose").onclick=byId("outfitCancel").onclick=()=>setConfirm(false,true);
  byId("outfitAccept").onclick=()=>{
    setConfirm(false,true);
    outfitPanel.apply(layer.id,true);
  };
  dialog.addEventListener("cancel",event=>{
    if (confirm.hidden) return;
    event.preventDefault();
    setConfirm(false,true);
  });
  function dismissConfirm(event) {
    // A backdrop click uses the shared exit path and should close just this layer.
    if (event.target!==dialog && !confirm.hidden && !byId("outfitOptions").contains(event.target)) setConfirm(false);
  }
  dialog.addEventListener("pointerdown",dismissConfirm);
  dialog.addEventListener("focusin",dismissConfirm);
  byId("outfitPickerClose").onclick=byId("outfitDone").onclick=()=>dialog.close();
  dialog.addEventListener("close",()=>{
    if (dialog.open) return;
    generation++;
    clearTimeout(timer);
    flow.clear();
    layer=null;
    words=cards=[];
    categories.replaceChildren();
    results.replaceChildren();
    byId("outfitPicked").replaceChildren();
    opener?.focus({preventScroll:true});
  });
  function reset() {
    library=null;
    byGroup.clear();
    if (dialog.open) load();
    else if (byId("outfitPanel").open) warm();
  }
  return {warm,open,sync,reset};
})();
