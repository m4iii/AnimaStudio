"use strict";

// Local word picks do not change the card or random-selection catalogs.
const catalogWords = (() => {
  const {searchKey} = toolsLibrary;
  const levels = ["termCategory","termTopic","termBranch"];
  function fieldLabels(group,parent) {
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

  function element(tag, cls, text) {
    const el = document.createElement(tag);
    el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  // The supplement only contains validated Anima 1.0 words. Preview URLs are
  // derived from numeric post IDs and never request a remote file in the UI.
  function wardrobe() {
    if (!supplement) supplement=api("/static/wardrobe.json?v=1",{cache:"no-cache"}).then(data=>{
      if (data.model!=="anima-base-v1.0.safetensors") throw Error("服饰词表版本不匹配");
      return data.items.map(({raw,zh,category,line,aliases=[],post,imageAlias,site})=>{
        const library="Anima 1.0 服饰补充";
        const path=[category];
        const names=[raw,zh,...aliases,imageAlias].filter(Boolean).map(searchKey);
        const secondary=site==="safebooru";
        const preview=Number.isSafeInteger(post) && post>0 ? "/static/wardrobe/"+(secondary?"sb-":"")+post+".jpg" : "";
        const prompt=raw.replace(/[()]/g,"\\$&");
        const credit=(secondary?"Safebooru":"Danbooru")+" #"+post;
        const imageCredit=preview ? "社区参考图 · "+credit+(imageAlias ? " · 图库别名 "+imageAlias : "") : "";
        const row={id:"tools-wardrobe-"+encodeURIComponent(raw),source:"wardrobe",library,raw:prompt,name:raw,name_zh:zh,
          category,parts:[prompt],tooltip_zh:{[prompt]:zh},preview,post,credit,imageCredit,
          note:"Anima 1.0 社区词表 · 第 "+line+" 行"+(preview ? "\n"+imageCredit : "")};
        row.search=[...names,searchKey(category),searchKey(library)].join("\n");
        return {row,zh,path,key:JSON.stringify([promptWordKey(raw)]),names,search:row.search};
      });
    }).catch(error=>{supplement=null;throw error;});
    return supplement;
  }

  function index(data, table, clothing) {
    const byId = new Map(data.items.filter(r=>r.source==="raven").map(r=>[r.id,r]));
    if (!byId.size || !table.paths.length) {
      sections.clear();
      for (const name of ["artist","character","clothing","scene","action","expression"]) sections.set(name,[]);
      sections.get("clothing").push(...clothing);
      sections.set("all",[...clothing]);
      source=data;
      indexedClothing=clothing;
      return;
    }
    const categories = new Map();
    for (const [path, ids] of table.paths) {
      const category = path[0];
      if (!categories.has(category)) categories.set(category,[]);
      const pathSearch = path.map(searchKey).join("\n");
      for (const id of ids) {
        const row = byId.get("tools-raven-raven_composition-"+String(id).padStart(4,"0"));
        if (!row || row.category!==category || !row.parts.length)
          throw Error("本地词库与分类索引不一致，请更新词条索引");
        byId.delete(row.id);
        const key = JSON.stringify(row.parts.map(promptWordKey));
        const zh = row.parts.length===1 ? row.tooltip_zh[row.parts[0]] || row.name : row.name_zh || row.name;
        const names = [row.name,zh,row.raw].map(searchKey);
        categories.get(category).push({row,key,zh,path,names,search:row.search+"\n"+pathSearch});
      }
    }
    if (byId.size) throw Error("本地词库已更新，请重新建立词条索引");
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

  async function load(group = state.activeGroup) {
    if (group==="words-all" && typeof allMaterials!=="undefined") return allMaterials.words(group);
    const [data, table, clothing, native] = await Promise.all([toolsLibrary.load(),directory(),wardrobe().catch(()=>empty),
      materialIndex.singleTags().catch(()=>empty)]);
    if (data!==source || clothing!==indexedClothing || native!==indexedNative) {
      catalogExamples.index(data.items,clothing,native);
      index(data,table,clothing);
      indexedNative=native;
    }
    const items = sections.get(group.replace(/^words-/,""));
    if (!items) throw Error("找不到对应的词条分类");
    return {items,group};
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
    "上衣与下装":["上衣","衬衫","外套","裙子","裤子"],
    "头部配饰":["头饰","发饰","耳饰","面部配饰"],
    "鞋袜与随身装备":["鞋子","袜子","颈部配饰","身体配饰","手部配饰","包袋","武器"],
    "面料与细节":["纹样与材质","衣领与袖口","服装细节"]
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
      if (group==="words-clothing" && i===0) {
        field.buckets=outfitGroups;
        field.allCount=new Set(items.map(r=>r.key)).size;
      }
      fields.push(field);
      if (selected?.size) items = items.filter(r=>selected.has(r.path[i]));
    }
    const previews=options(items,previewOption,{yes:"有例图",no:"仅文字"});
    if (previews.length>1) fields.push({id:"termPreview",label:"例图",total:previews.length,values:previews,collapsed:true});
    else delete filters.termPreview;
    return fields;
  }

  function matchingRecords(items,query) {
    const terms = query.trim().split(/\s+/).map(searchKey).filter(Boolean);
    return terms.length ? items.filter(r=>terms.every(t=>r.search.includes(t))) : items;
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
    const found = new Map();
    for (const record of matchingRecords(items,query)) {
      if (filters.termPreview?.size && !filters.termPreview.has(previewOption(record))) continue;
      if (group==="words-action") {
        if (!inAction(record,filters.termCategory?.values().next().value)) continue;
      } else if (levels.some((id,i)=>filters[id]?.size && !filters[id].has(record.path[i]))) continue;
      const rank = !exact ? 0 : record.names.includes(exact) ? 3 :
        record.names.some(s=>s.startsWith(exact)) ? 2 : record.names.some(s=>s.includes(exact)) ? 1 : 0;
      if (!found.has(record.key) || rank>found.get(record.key).rank) found.set(record.key,{record,rank});
    }
    const rows = [...found.values()];
    if (exact) rows.sort((a,b)=>b.rank-a.rank);
    return rows.map(match=>match.record);
  }

  function choice({row,zh,path}, active) {
    if (row.adult) return r18Library.card(row.adult,els.tagGrid);
    if (row.id===workStyles.legacyId) zh+=" · 含作品名";
    const single = row.parts.length===1;
    const button = element("button","word-choice expression-pick");
    button.type = "button";
    if (single) button.dataset.word = promptWordKey(row.parts[0]);
    else button.dataset.preset = row.id;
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
    button.onclick = single ? event=>togglePromptWord(row.parts[0],zh,row.source,event)
      : ()=>toggleTag(toolsLibrary.preset(row));
    const pick=catalogExamples.wrap(button,row,zh,els.tagGrid);
    if (single) return pick;

    const box = element("div","term-combo");
    const details = element("details","term-parts");
    const summary = element("summary","",row.parts.length+" 个关联词");
    const tags = element("div","term-pills");
    for (const part of row.parts) {
      const translation = wordZh(part,row.tooltip_zh);
      const pill = element("button","tag-tooltip-pill",part);
      pill.type = "button";
      pill.dataset.word = promptWordKey(part);
      pill.dataset.label = part+" · "+translation;
      pill.append(element("span","",translation));
      paintPromptWord(pill,active);
      pill.onclick = event=>togglePromptWord(part,translation,row.source,event);
      tags.append(pill);
    }
    details.append(summary,tags);
    box.append(pick,details);
    return box;
  }

  function render(data) {
    const rows = data.group==="words-all" && typeof allMaterials!=="undefined" ?
      allMaterials.termRows(data,state.query) : matches(data,state.query,state.filters);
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
      const title=data.group==="words-action" ? actionNames[key] || key : key;
      if (!groups.has(title)) groups.set(title,{title,items:[],examples:false});
      const group=groups.get(title);
      group.items.push(record);
      group.examples ||= hasExample(record.row);
    }
    const sections=[...groups.values()];
    if (data.group==="words-action" && !state.query) {
      const order=Object.values(actionNames);
      sections.sort((a,b)=>order.indexOf(a.title)-order.indexOf(b.title));
    }
    catalogFlow.show({
      groups:sections,card:choice,prepare:highlightedPromptWords,
      sync:data.group==="words-all" ? el=>{ if (el.querySelector("[data-target]")) r18Library.sync(); } : undefined,
      previews:()=>sections.flatMap(group=>group.items.map(r=>catalogExamples.example(r.row)).filter(Boolean))
    });
  }

  return {load,directory,referenceGroups,facets,matches,render,wardrobe,choice,actionCounts,reset(){ paths=null; source=null; supplement=null; indexedClothing=null; indexedNative=null; catalogExamples.reset(); sections.clear(); }};
})();
