"use strict";

// Actions / Expressions. The built-in prompts are primary entries in the local
// Anima-1.0.csv index. Only the third field is used for extra search aliases.
// Entries are [Chinese label, prompt text, search aliases, optional note].
const expressionLibrary = (() => {
  const groups = [
    {zh:"微笑与笑声", en:"Smiles", aliases:"笑容 高兴 笑脸 laughter", items:[
      ["微笑","smile","笑一笑 smiling 坏笑 mischievous smile 恶作剧笑 调皮的笑 坏坏的笑 naughty smile"],
      ["露齿笑","grin","咧嘴笑 露齿微笑 露牙笑 toothy smile grinning"],
      ["开怀大笑","laughing","哈哈大笑 开怀笑 laugh"],
      ["咯咯笑","giggling","轻笑 giggle"],
      ["强颜欢笑","forced smile","勉强微笑 假笑 fake smile"],
      ["浅笑","light smile","微微扬起嘴角 slight smile 似笑非笑 微微一笑 faint smile"],
    ]},
    {zh:"俏皮与戏谑", en:"Playfulness", aliases:"玩笑 顽皮 活泼 teasing", items:[
      ["得意地笑","smirk","歪嘴笑 自鸣得意 smirking"],
      ["调皮吐舌","tongue out","吐舌头 吐舌 sticking out tongue"],
      ["吐舌拉眼皮","akanbe","扮鬼脸 拉下眼皮 べー"],
    ]},
    {zh:"喜悦与期待", en:"Joy", aliases:"开心 愉快 欢乐 happiness", items:[
      ["开心","happy","快乐 高兴 愉悦 cheerful"],
      ["兴奋","excited","激动 excitement"],
      ["如释重负","relief","relieved 松了口气"],
      ["好奇","curious","好奇心 好奇的表情 curiosity"],
    ]},
    {zh:"害羞与尴尬", en:"Shyness", aliases:"腼腆 窘迫 害臊 shy", items:[
      ["害羞","shy","羞涩 shyness"],
      ["羞红脸","flustered","羞慌 慌乱 手足无措"],
      ["不好意思","embarrassed","羞窘 embarrassment"],
      ["紧张地笑","nervous smile","不安地笑"],
      ["傲娇","tsundere","口是心非"],
    ]},
    {zh:"平静与冷淡", en:"Composure", aliases:"安静 冷静 平淡 neutral", items:[
      ["面无表情","expressionless","无表情 面瘫 无口 三无 poker face blank expression"],
      ["若有所思","pensive","沉思 thoughtful"],
      ["严肃","serious","正经 肃穆 solemn"],
      ["无聊","bored","百无聊赖 boredom"],
      ["一脸无语","deadpan","无语 无言以对"],
    ]},
    {zh:"自信与决心", en:"Confidence", aliases:"坚强 勇气 自豪 坚定", items:[
      ["得意","smug","得瑟 洋洋得意 smug face"],
      ["不屑一笑","sneer","讥笑 嘲笑 sneering"],
      ["坚定","determined","决心 坚毅 resolute"],
    ]},
    {zh:"悲伤与眼泪", en:"Sadness", aliases:"难过 伤心 哭泣 sorrow", items:[
      ["悲伤","sad","难过 sadness"],
      ["阴郁","gloom (expression)","gloomy 消沉 阴郁脸 gloomy face"],
      ["失落","disappointed","失望 disappointment"],
      ["哭泣","crying","流泪 哭 cry"],
      ["啜泣","sobbing","抽泣 呜咽"],
      ["泪水","tears","眼泪 tear drops"],
      ["一滴泪","single tear","单滴眼泪"],
      ["泪流满面","streaming tears","泪如雨下 tears down cheeks"],
      ["绝望","despair","无望 绝望脸 hopeless"],
    ]},
    {zh:"愤怒与不满", en:"Anger", aliases:"不高兴 生气 恼怒", items:[
      ["生气","angry","愤怒 发火 mad"],
      ["暴怒","furious","怒不可遏 狂怒 enraged"],
      ["恼火","annoyed","不爽 烦躁 irritated"],
      ["气鼓鼓","sulking","闹别扭 生闷气 sulky"],
      ["挫败","frustrated","受挫 懊恼"],
      ["嫉妒","jealous","吃醋 jealousy"],
      ["怒视","glaring","glare 瞪人 瞪视"],
      ["怒容","scowl","满面怒容 scowling"],
      ["咬牙切齿","clenched teeth","gritted teeth 咬紧牙关"],
      ["大喊","shouting","叫喊 喊叫 yelling"],
      ["怒吼","roaring","愤怒咆哮"],
    ]},
    {zh:"惊讶与困惑", en:"Surprise", aliases:"吃惊 惊奇 疑惑 confusion", items:[
      ["惊讶","surprised","吃惊 astonished 震惊 shocked 大吃一惊 shock 受惊 startled 吓一跳"],
      ["惊愕张嘴","gasp","gasping 倒吸一口气"],
      ["困惑","confused","迷惑 疑惑 迷茫 puzzled"],
      ["瞠目结舌","jaw drop","惊掉下巴 open-mouthed surprise"],
      ["一脸震撼","awestruck","敬畏 惊叹 awe"],
    ]},
    {zh:"紧张与恐惧", en:"Fear", aliases:"害怕 不安 担心 anxiety", items:[
      ["紧张","nervous","忐忑 nervousness"],
      ["担忧","worried","担心 忧虑 concern"],
      ["害怕","scared","恐惧 恐慌 afraid frightened 惊恐万分 terrified 极度恐惧 horrified"],
      ["惊慌失措","panicking","慌乱 panic"],
      ["求助的眼神","pleading eyes","恳求眼神 puppy eyes imploring"],
      ["冷汗","nervous sweating","cold sweat 冒冷汗"],
    ]},
    {zh:"厌恶与无奈", en:"Disgust", aliases:"反感 嫌弃 无奈", items:[
      ["厌恶","disgust","disgusted 嫌弃 厌烦 repulsed"],
      ["不以为然","unimpressed","不为所动的表情 不感兴趣"],
      ["翻白眼","rolling eyes","白眼 eye roll"],
      ["皱脸","grimace","面部扭曲 grimacing"],
    ]},
    {zh:"疲惫与不适", en:"Fatigue", aliases:"困倦 生病 tired sleepy", items:[
      ["疲惫","tired","疲劳 exhausted"],
      ["困倦","sleepy","困了 昏昏欲睡 drowsy"],
      ["打哈欠","yawning","哈欠 yawn"],
      ["黑眼圈","bags under eyes","眼袋 dark circles under eyes"],
      ["眩晕","dizzy","头晕 dizziness"],
      ["打喷嚏","sneezing","喷嚏 sneeze"],
    ]},
    {zh:"目光与视线", en:"Gaze", aliases:"眼神 注视 视线方向 looking", items:[
      ["看向镜头","looking at viewer","看向观众 看镜头 直视镜头 looking at camera eye contact"],
      ["视线移开","looking away","看向别处 移开目光 averted gaze"],
      ["侧目","sideways glance","斜眼 侧眼 侧视 side-eye looking to the side"],
      ["向上看","looking up","抬眼 仰视 upward gaze"],
      ["向下看","looking down","垂眸 低头看 downward gaze"],
      ["回眸","looking back","回头看 回望 looking over shoulder"],
      ["望向远方","looking afar","眺望 看远处 gazing into the distance"],
      ["相互对视","looking at another","对视 互相看 looking at each other"],
      ["偷看","peeking","偷瞄 peek"],
      ["凝视","staring","盯着看 stare"],
      ["斗鸡眼","cross-eyed","对眼 crossed eyes"],
    ]},
    {zh:"眼睛与眨眼", en:"Eyes", aliases:"眼部 睁眼 眼型 eyelids blink", items:[
      ["闭眼","closed eyes","闭上眼睛 合眼 eyes closed"],
      ["眨单眼","one eye closed","眨眼 单眼眨眼 睁一只眼 闭一只眼 wink winking"],
      ["半闭眼","half-closed eyes","半睁眼 半眯眼 half lidded eyes"],
      ["眯眼","narrowed eyes","眯起眼睛 squinting"],
      ["一大一小眼","uneven eyes","一边睁大眼 大小眼"],
      ["死鱼眼","jitome","半睁死鱼眼 じと目"],
      ["下垂眼","tareme","垂眼角 droopy eyes"],
      ["上挑眼","tsurime","吊眼 上扬眼角 upturned eyes"],
      ["闪亮的眼睛","sparkling eyes","亮晶晶 星光眼 闪闪发光 shiny eyes"],
      ["瞳孔放大","dilated pupils","瞳孔扩张"],
      ["瞳孔缩小","constricted pupils","小瞳孔 针尖瞳孔"],
      ["失去高光的眼睛","empty eyes","空洞眼 无神眼 失去高光 lifeless eyes"],
    ]},
    {zh:"眉毛与眉心", en:"Eyebrows", aliases:"眉部 眉型 皱眉 brows", items:[
      ["皱眉","furrowed brow","眉头紧锁 皱眉头 furrowed eyebrows knitted brows"],
      ["扬眉","raised eyebrows","挑眉 双眉上扬 抬眉 raised brows"],
      ["单边挑眉","raised eyebrow","单眉上扬 一边挑眉 one eyebrow raised"],
      ["眉心上抬","raised inner eyebrows","委屈眉"],
    ]},
    {zh:"嘴型与牙齿", en:"Mouth", aliases:"嘴部 嘴形 嘴唇 嘴巴 口型 lips teeth", items:[
      ["张嘴","open mouth","张口 张开嘴 mouth open"],
      ["闭嘴","closed mouth","合嘴 闭口 mouth closed"],
      ["微张嘴","parted lips","嘴巴微张 微微张嘴 slightly open mouth"],
      ["嘟嘴","pout","撅嘴 噘嘴 pouting"],
      ["噘起嘴唇","pursed lips","收拢嘴唇"],
      ["嘴角下垂","frown","不开心的嘴型 downturned mouth"],
      ["波浪嘴","wavy mouth","波浪形嘴 嘴巴发抖"],
      ["三角嘴","triangle mouth","三角形嘴 triangular mouth"],
      ["方形嘴","square mouth","方嘴"],
      ["露出牙齿","teeth","露牙 牙齿 visible teeth"],
      ["露出虎牙","fang","小虎牙 尖牙 single fang"],
      ["一对尖牙","fangs","双虎牙 双尖牙"],
      ["吹口哨","whistling","口哨 whistle"],
    ]},
    {zh:"脸颊与气色", en:"Cheeks", aliases:"脸颊 脸色 脸红 面颊 face color", items:[
      ["脸红","blush","红晕 腮红 害羞脸红 blushing 漫画红晕线 blush lines 脸红线条 漫画腮红"],
      ["微微脸红","light blush","淡淡红晕 微红 faint blush"],
      ["满脸通红","full-face blush","满脸红晕 整脸泛红 full face blush"],
      ["红扑扑的脸颊","rosy cheeks","粉红脸颊 红脸蛋"],
      ["鼻尖发红","red nose","红鼻头"],
      ["鼓腮","puffy cheeks","鼓脸 鼓脸颊 鼓起双颊 puffed cheeks puffing cheeks"],
      ["酒窝","dimples","梨涡"],
      ["脸部阴影","shaded face","面部阴影 阴沉脸 shadow over face"],
    ]},
    {zh:"面部小动作", en:"Face gestures", aliases:"手势 表情动作 遮脸 手与脸 gestures", items:[
      ["用手捂嘴","hand over mouth","捂住嘴 手捂嘴 遮嘴 covering mouth"],
      ["遮住一只眼","covering one eye","单手遮眼 捂住一只眼"],
      ["揉眼睛","rubbing eyes","揉眼 rub eyes"],
      ["擦眼泪","wiping tears","擦泪 抹眼泪 拭泪"],
      ["托腮","chin rest","手托下巴 单手托腮 chin on hand"],
      ["扶额","facepalm","手扶额头 捂额 hand on forehead"],
    ]},
    {zh:"漫画符号", en:"Comic effects", aliases:"二次元 漫画效果 颜艺 符号 manga anime", items:[
      ["星星眼","star-shaped pupils","星形瞳孔 星瞳 star eyes"],
      ["爱心眼","heart-shaped pupils","桃心眼 心形瞳孔 heart eyes"],
      ["螺旋眼","@_@","spiral eyes 蚊香眼 圈圈眼 swirly eyes"],
      ["豆豆眼","dot eyes","点点眼 小圆点眼"],
      ["空白眼","blank eyes","全白眼睛 白色空眼"],
      ["漫画汗滴","sweatdrop","大汗滴 汗滴 sweat drop"],
      ["青筋暴起","anger vein","愤怒符号 青筋标记 popping vein"],
      ["问号","question mark","疑问号"],
      ["感叹号","exclamation mark","惊叹号"],
    ]},
    {zh:"幻想与反派", en:"Fantasy", aliases:"魔法 奇幻 反派 villain", items:[
      ["邪笑","evil grin","邪恶的笑容 邪魅一笑 反派咧嘴笑 wicked grin"],
      ["诡异微笑","creepy smile","诡笑 恐怖笑容 eerie smile"],
      ["疯狂眼神","crazy eyes","狂气眼神 wild eyes"],
      ["发光的眼睛","glowing eyes","眼睛发光 luminous eyes"],
    ]},
  ];

  // These four imported names have no primary entry in the local Anima-1.0.csv.
  // Keep them searchable, while distinguishing them from verified vocabulary.
  const communityOnly = new Set(["confident","guilt","skeptical","0w0"]);
  let index, source;
  function tokens(text) {
    return text.normalize("NFKC").toLowerCase().split(/[\s_,、·:()“”"!-]+/).filter(Boolean);
  }

  // Use the established categories for overlapping subjects. The optional
  // library supplies the prompts and translations; never rewrite its rows.
  function faceCategory(key, path) {
    if (path.startsWith("颜文字")) return "Emoticons";
    if (path.startsWith("特殊瞳孔") || /pupils|shaped eyes|spiral-only|ringed eyes|squiggle eyes/.test(key)) return "Pupils";
    if (path.startsWith("眼部")) return key==="averting eyes" ? "Gaze" : "Eyes";
    if (path.startsWith("眉眼")) return key.includes("eyebrows") ? "Eyebrows" : "Mouth";
    if (/evil|crazy/.test(key)) return "Fantasy";
    if (/smile|laugh/.test(key)) return "Smiles";
    if (/sweatdrop/.test(key)) return "Comic effects";
    if (/blush|nosebleed/.test(key)) return "Cheeks";
    if (/disdain|unamused|sigh/.test(key)) return "Disgust";
    if (/guilt|lonely|depressed|tearing up/.test(key)) return "Sadness";
    if (/distress|screaming|^sweat$/.test(key)) return "Fear";
    if (/confident|doyagao/.test(key)) return "Confidence";
    if (/skeptical|thinking/.test(key)) return "Surprise";
    if (/drunk|exhausted|snot/.test(key)) return "Fatigue";
    if (key==="naughty face") return "Playfulness";
    return "Other expressions";
  }

  function mergedGroups(records) {
    if (!records?.length) return groups;
    const list = groups.map(group=>({...group,items:group.items.map(item=>[...item])}));
    list.push({zh:"眼型与瞳孔",en:"Pupils",aliases:"瞳孔 眼型 眼瞳",items:[]},
      {zh:"颜文字",en:"Emoticons",aliases:"颜文字 漫画表情 表情符号",items:[]},
      {zh:"其他神态",en:"Other expressions",aliases:"神态",items:[]});
    const sections = new Map(list.map(g=>[g.en,g.items]));
    const known = new Map(list.flatMap(g=>g.items.map(item=>[promptWordKey(item[1]),item])));
    for (const {row,zh,path} of records) {
      if (row.parts.length!==1) continue;
      const en = row.parts[0].replace(/\\([()])/g,"$1");
      const key = promptWordKey(en);
      const aliases = [row.name,zh,...(row.search_aliases||[])].join(" ");
      if (known.has(key)) {
        known.get(key)[2] += " "+aliases;
        continue;
      }
      const item = [zh,en,aliases,communityOnly.has(key) ? "社区词" : ""];
      sections.get(faceCategory(key,path[1]||"")).push(item);
      known.set(key,item);
    }
    return list.filter(g=>g.items.length);
  }

  const sections = Object.entries({
    "笑容与喜悦": ["Smiles and joy","Smiles","Joy","Playfulness"],
    "害羞与紧张": ["Shyness and fear","Shyness","Fear"],
    "惊讶与困惑": ["Surprise","Surprise"],
    "生气与难过": ["Anger and sadness","Anger","Disgust","Sadness"],
    "平静与自信": ["Composure and confidence","Composure","Confidence"],
    "疲惫与不适": ["Fatigue","Fatigue"],
    "眼睛与视线": ["Eyes and gaze","Gaze","Eyes","Pupils","Eyebrows"],
    "嘴型与脸颊": ["Mouth and cheeks","Mouth","Cheeks","Face gestures"],
    "特殊表情": ["Special expressions","Comic effects","Emoticons","Fantasy","Other expressions"]
  }).map(([name,[en,...keys]])=>[name,en,keys]);

  function build(records) {
    const items = [], values = [];
    const order=sections.flatMap(([, ,keys])=>keys);
    const groups=mergedGroups(records).slice().sort((a,b)=>order.indexOf(a.en)-order.indexOf(b.en));
    for (const group of groups) {
      const [section,english]=sections.find(([, ,keys])=>keys.includes(group.en)) || [];
      const label = group.zh + " · " + group.en;
      const search = [label,group.aliases];
      const category = new Set([section,...tokens(english || ""),group.zh,...group.zh.split("与"),...tokens(group.en+" "+group.aliases)]);
      for (const [zh,en,aliases,note] of group.items) {
        const keys = [zh,en,aliases].map(filterKey);
        search.push(zh,en,aliases);
        items.push({zh,en,note,group:group.en,section,order:values.length,label,keys,
          terms:tokens(zh+" "+en+" "+aliases),category});
      }
      values.push({value:group.en,label,count:group.items.length,search});
    }
    return {items, facets:[{id:"expressionKind", label:"表情分类", searchable:true,flat:true,
      values:groupedFacetValues(values,sections),total:values.length}]};
  }

  function load() {
    return index ||= build();
  }

  async function loadView() {
    if (typeof catalogWords==="undefined") return load();
    let data;
    try { data = await catalogWords.load("expression"); }
    catch { return load(); } // The built-in tab also works without the extension.
    if (source!==data.items) {
      index = build(data.items);
      source = data.items;
      for (const row of index.items) rememberLabels({[row.en]:row.zh});
    }
    return index;
  }

  function matches(query, selected) {
    const inScope=row=>!selected?.size || selected.has(row.group) || selected.has(row.section);
    const text = query.trim().replace(/^["“]|["”]$/g,"");
    // Colons, parentheses and underscores can distinguish two emoticons.
    if (/^[\x21-\x7e]+$/.test(text) && /[^a-z0-9]/i.test(text)) {
      const literal = promptWordKey(text);
      const symbol = load().items.find(row=>promptWordKey(row.en)===literal);
      if (symbol) return inScope(symbol) ? [symbol] : [];
    }
    const key = filterKey(text);
    const parts = ["表情","面部表情","expressions"].includes(key) ? [] : tokens(text);
    // Chinese words allow substring lookup. English prefixes keep "happy" out of "unhappy".
    const rows = load().items.filter(row => inScope(row)
      && parts.every(q => row.category.has(q) ||
        row.terms.some(term => /^[a-z]/.test(q) ? term.startsWith(q) : term.includes(q))));
    if (!parts.length) return rows;
    // Bring a direct match to the front without splitting a section into two.
    const rank = row => row.keys[0]===key || row.keys[1]===key ? 2 : row.keys[2].includes(key) ? 1 : 0;
    const ranks = new Map();
    for (const row of rows) ranks.set(row.group, Math.max(rank(row), ranks.get(row.group) || 0));
    return rows.sort((a,b) => ranks.get(b.group)-ranks.get(a.group) ||
      a.order-b.order || rank(b)-rank(a));
  }

  function count(query, selected) {
    return query.trim() ? matches(query,selected).length : 0;
  }

  function element(tag, cls, text) {
    const el = document.createElement(tag);
    el.className = cls;
    if (text) el.textContent = text;
    return el;
  }

  function render(data) {
    const rows = matches(state.query, state.filters.expressionKind);
    state.matches = {};
    state.total = rows.length;
    const grid = els.tagGrid;
    grid.replaceChildren();
    const total = rows.length + " / " + data.items.length + " 个表情";
    byId("totalItems").textContent = els.pageInfo.textContent = total;
    if (!rows.length) {
      const empty = element("div","grid-loading empty-catalog","没有匹配的表情");
      const reset = element("button","","重置表情筛选");
      reset.type = "button";
      reset.onclick = () => els.clearFiltersBtn.click();
      empty.append(reset);
      grid.append(empty);
    }
    const active = highlightedPromptWords();
    let previous, list;
    for (const row of rows) {
      if (previous !== row.group) {
        const section = element("section","word-group");
        const heading = element("h3","",row.label);
        list = element("div","word-list");
        section.append(heading,list);
        grid.append(section);
        previous = row.group;
      }
      list.append(card(row,active));
    }
    grid.scrollTop = 0;
  }

  function card(row,active=highlightedPromptWords(),grid=els.tagGrid) {
    const pick = element("button","word-choice expression-pick");
    pick.type = "button";
    pick.dataset.word = promptWordKey(row.en);
    pick.dataset.label = row.zh + " · " + row.en + (row.note ? " · "+row.note : "");
    pick.setAttribute("aria-label",pick.dataset.label);
    const title = element("strong","",row.zh);
    title.lang = "zh-CN";
    if (row.note) {
      title.append(element("small","expression-note",row.note));
      if (row.note==="社区词") pick.title = "来自扩展词库，本机 Anima 1.0 词表未将它列为独立词条";
    }
    const english = element("span","word-en",row.en);
    english.lang = "en";
    const mark = element("span","word-mark");
    mark.setAttribute("aria-hidden","true");
    pick.append(title,english,mark);
    paintPromptWord(pick,active);
    pick.onclick = event => {
      // Parentheses in a tag name are literal, not a ComfyUI weight.
      togglePromptWord(row.en.replace(/[()]/g,"\\$&"),row.zh,"expression",event);
      if (byId("manualActions").hidden) setMode("selected");
    };
    return catalogExamples.wrap(pick,row,row.zh,grid);
  }

  return {load,loadView,render,count,matches,card,reset(){ source=null; index=null; }};
})();
