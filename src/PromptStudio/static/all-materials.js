"use strict";
// All is a pair of browsing views. Neither rewrites the original libraries or
// feeds the random pool. Split on prompt fields, never on preview/hover tags.
const allMaterials = (() => {
  const {searchKey}=toolsLibrary;
  const nativeTypes={character:"角色图鉴",clothing:"其他穿搭",scene:"其他场景",action:"其他动作"};
  const primaryNames={"日常与休闲":"日常休闲","手势与指向":"手势","手臂与手位":"手臂姿势",
    "持物与道具":"物体互动","招牌姿势":"招牌动作"};
  function nativeTopic(type,parts) {
    if (type==="character" || !parts[0]) return nativeTypes[type];
    const label=parts[0].split(" · ").at(-1).split(" (")[0];
    return primaryNames[label] || label;
  }
  function categoriesFor(categories,order,aliases=new Map()) {
    const last=["我的 Tag","R18"];
    const keys=new Set([...order,...[...categories].filter(key=>!last.includes(key)),...last]);
    return [...keys].filter(key=>categories.has(key)).map(key=>[key,key,aliases.get(key)]);
  }
  // Use the same primary themes and aliases as the dedicated collections.
  // Secondary matches stay searchable but must never duplicate a card.
  function cardSections(items,tools) {
    const aliases=new Map();
    function themes(source) {
      const field=tools.localFacets?.get(source)?.find(f=>f.id==="toolsCategory");
      return (field?.values || []).map(v=>{
        aliases.set(v.value,v.aliases?.join(" "));
        return v.value;
      });
    }
    aliases.set("角色图鉴","人物 character series");
    aliases.set("作品画风","画风 style game anime 游戏 动漫");
    return categoriesFor(new Set(items.map(item=>item.topic)),[
      "作品画风","角色图鉴","身份设定","二次元属性","日常休闲","礼服与裙装","制服与西装","泳装与内衣",
      "性感与露肤","奇幻与角色扮演","秋季穿搭",...themes("qianteng"),"其他穿搭",
      "都市与日常","自然与户外","幻想与科幻","极简与抽象",...themes("composition_style"),"其他场景",
      "站立与移动","坐姿与跪蹲","卧姿与趴姿","头部与躯干","手臂姿势","手势","腿部与伸展",
      "日常行为","服饰与发型","物体互动","多人互动","招牌动作","亲密动作","其他动作"
    ],aliases);
  }
  const wordOrder=[
    "画风","色彩光影","角色图鉴","身份设定","发型","眼睛","身体部位","二次元属性","二创属性",
    "套装","制服","上衣","衬衫","外套","裙子","裤子","连体服","礼服","传统服饰","泳装","护甲",
    "秋季穿搭","穿搭细节","袜子","鞋子","头饰","发饰","耳饰","面部配饰","颈部配饰","身体配饰",
    "手部配饰","包袋","武器","纹样与材质","衣领与袖口","服装细节",
    "背景","视角构图","构图描述","基础姿势","面部表情","手势","手臂姿势","腿部姿势与移动",
    "日常行为","物体互动","多人互动","招牌动作"
  ];
  const rename={"姿势-基础姿势":"基础姿势","招牌梗":"招牌动作"};
  let pending, cardCache, termCache;

  function nativeIndex(data) {
    const singles=new Set(data.single_ids);
    const items=[],byId=new Map();
    for (const type of Object.keys(nativeTypes)) {
      for (const [id,name,slot,...keys] of data.groups[type] || []) {
        const parts=keys.map(key=>data.labels[key]);
        const item={id,name,type,slot,topic:nativeTopic(type,parts),parts};
        if (!singles.has(id)) items.push(item);
        byId.set(id,item);
      }
    }
    return {items,byId};
  }
  function index() {
    if (!pending) {
      const request=materialIndex.load().then(nativeIndex);
      pending=request;
      request.catch(()=>{ if (pending===request) pending=null; });
    }
    return pending;
  }

  async function sources() {
    const missing=[];
    const read=(task,label)=>task.catch(()=>{missing.push(label);return {items:[]};});
    const [base,tools,personal]=await Promise.all([index(),read(toolsLibrary.load(),"扩展词库"),
      read(toolsLibrary.personal.load(),"我的 Tag")]);
    return {base,tools,personal,missing:missing.concat(tools.missing || [])};
  }
  function sameInputs(cache,{base,tools,personal}) {
    return cache && cache.base===base && cache.tools===tools && cache.personal===personal;
  }
  function cards(data) {
    if (sameInputs(cardCache,data)) return cardCache.items;
    const items=data.base.items.slice();
    // The original IP-bearing HSR preset remains available in its source library.
    for (const row of [...workStyles.items,...data.tools.items,...data.personal.items]) {
      if (row.id===workStyles.legacyId || row.parts.length<2) continue;
      const topic=row.source==="my_tags" ? "我的 Tag" :
        row.browse?.toolsCategory?.[0] || rename[row.category] || row.category || row.library;
      const parts=[row.category,row.library,...(row.browse?.toolsCategory || [])].filter(Boolean);
      items.push({id:row.id,name:row.name,type:"tools",topic,row,parts,search:row.search,
        names:[row.name,row.name_zh,row.raw].map(searchKey)});
    }
    cardCache={...data,items};
    return items;
  }

  function sortCards(items,query) {
    const sort=state.sort, direction=sort.endsWith("-desc") ? -1 : 1;
    if (sort.startsWith("name-")) {
      const compare=new Intl.Collator("en",{sensitivity:"base",numeric:true}).compare;
      items.sort((a,b)=>direction*compare(a.name,b.name));
    } else if (sort==="random") {
      let seed=1;
      for (const ch of state.randomSeed) seed=(Math.imul(seed,31)+ch.charCodeAt(0))>>>0;
      for (let i=items.length-1;i>0;i--) {
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        const j=Math.floor((seed/4294967296)*(i+1));
        [items[i],items[j]]=[items[j],items[i]];
      }
    } else if (sort.startsWith("favorite-")) {
      items.sort((a,b)=>direction*(Number(state.liked.has(a.id))-Number(state.liked.has(b.id))));
    } else if (query && sort==="relevance") {
      const key=searchKey(query), words=query.split(/\s+/).map(searchKey).filter(Boolean);
      const rank=t=>{
        const names=t.names || [searchKey(t.name)];
        if (words.length>1 && words.every(word=>names.includes(word))) return 3;
        return names.includes(key) ? 2 : names.some(s=>s.startsWith(key)) ? 1 : 0;
      };
      const scores=new Map(items.map(t=>[t,rank(t)]));
      items.sort((a,b)=>scores.get(b)-scores.get(a));
    }
  }

  // One ordered set of buckets supplies the left column, the complete list
  // and the scroll rail. Search/sort may reorder items only within a bucket.
  function arrange(items,definitions,field,getKey,aliases) {
    const buckets=new Map(definitions.map(([value])=>[value,[]]));
    for (const item of items) buckets.get(getKey(item)).push(item);
    if (!buckets.has(facetValue(field))) setFacetChoice(field,"");
    const selected=facetValue(field);
    const values=[{value:"",label:"全部",count:items.length}];
    const rows=[],sections=[];
    for (const [value,label,keywords] of definitions) {
      const group=buckets.get(value);
      if (!group.length && value!==selected) continue;
      const search=new Set([keywords || ""]);
      for (const item of group) for (const alias of aliases(item)) search.add(alias);
      values.push({value,label,count:group.length,search:[...search]});
      if (!group.length || (selected && selected!==value)) continue;
      sections.push({title:label,total:group.length});
      for (const item of group) rows.push(item);
    }
    const sidebar=els.facetFilters, top=sidebar.scrollTop;
    const search=byId("filterSearch"), previous=search.value;
    const focused=sidebar.contains(document.activeElement);
    renderFacetFilters([{id:field,label:"分类",flat:true,values,total:values.length,searchable:true}]);
    if (previous) {search.value=previous;search.oninput();}
    if (focused) sidebar.querySelector(".facet-option.selected")?.focus({preventScroll:true});
    sidebar.scrollTop=top;
    return {rows,sections};
  }

  function pageReader(rows) {
    const size=Math.max(36,Math.min(96,pageCapacity()));
    const read=browsePages(size,null,async (page,signal)=>{
      const slice=rows.slice((page-1)*size,page*size);
      const ids=new URLSearchParams();
      for (const item of slice) if (!item.row) ids.append("id",item.id);
      if (!ids.has("id")) return {items:slice};
      const data=await api("/api/catalog-cards?"+ids,{signal});
      let i=0;
      return {items:slice.map(entry=>entry.row ? entry : data.items[i++])};
    });
    read.positions=Int32Array.from(rows,item=>item.slot || 0);
    if (rows.some(entry=>entry.row?.preview?.startsWith("/api/tools-preview/")))
      read.toolAt=i=>rows[i]?.row?.id;
    return read;
  }

  function card(entry) {
    if (entry.row) return toolsLibrary.card(entry.row);
    rememberLabels(entry.tooltip_zh);
    return createTagCard(entry);
  }

  function updateCount(count,unit,missing) {
    state.combinedTotal=count;
    const tab=els.groupTabs.querySelector('[data-group="all"]');
    tab.querySelector("span").textContent=count.toLocaleString();
    tab.title="全部 · "+count.toLocaleString()+" "+unit;
    els.catalogSummary.textContent="本地素材库 · "+count.toLocaleString()+" "+unit;
    if (missing.length) announce("部分词库暂时不可用 · "+missing.join("、"));
  }

  async function load(seq,start,signal) {
    const query=state.query.trim();
    const [data,found]=await Promise.all([sources(),query ?
      api(materialIndex.url+"&q="+encodeURIComponent(query),{signal}) : null]);
    if (seq!==state.loadSeq) return;
    const all=cards(data), keys=query.split(/\s+/).map(searchKey).filter(Boolean);
    const matches=found && new Set(found.matches);
    const filtered=query ? all.filter(item=>item.row ?
      (keys.length ? keys.every(k=>item.search.includes(k)) : item.row.raw===query) :
      matches.has(item.id)) : all.slice();
    updateCount(all.length,"组素材",data.missing);
    sortCards(filtered,query);
    const {rows,sections}=arrange(filtered,cardSections(all,data.tools),"browseTopic",item=>item.topic,item=>item.parts);
    state.matches={};
    catalogCount(rows.length);
    if (searching && !composing && query && state.query===els.searchInput.value)
      renderChoices({items:rows.slice(0,3).map(t=>t.row ? {...t.row,type:t.row.source==="my_tags" ? "my_tags" : "tools"} : t)});
    if (!rows.length) renderTags([]);
    else {
      artistView.setItems(rows);
      const read=pageReader(rows);
      catalogFlow.show({
        total:rows.length,sections,start,read,prepare:highlightedPromptWords,card,
        previews:()=>rows.filter(t=>t.row?.preview).map(t=>t.row),
        warm:(a,b)=>Promise.resolve(read(a,b)).catch(()=>{}),
        estimate:(_,width)=>cardHeight("clothing",width,false),
        sync:syncTooltipWords
      });
    }
    showWordMatches(seq);
  }

  function nativeCategory(item,raw) {
    if (item.type==="clothing") return /swimsuit/.test(raw) ? "泳装" : "套装";
    if (item.type==="scene") return "背景";
    if (item.type==="character") return "角色图鉴";
    const name=item.parts[0]?.split(" (")[0];
    return ({"手势与指向":"手势","手臂与手位":"手臂姿势","腿部与伸展":"腿部姿势与移动",
      "站立与移动":"腿部姿势与移动","服饰与发型":"日常行为","多人互动":"多人互动",
      "持物与道具":"物体互动","招牌姿势":"招牌动作","日常行为":"日常行为",
      "亲密动作":"亲密动作"})[name] || "基础姿势";
  }

  function collectWords(data,native,paths,clothes,faces,adult) {
    const records=new Map();
    // Keep the first exact standalone example and collect alternate names.
    // An R18 pick changes the prefix, and negatives have a different target.
    function add(row,category,zh,aliases=[],extraSearch="") {
      const raw=row.parts[0], word=promptWordKey(raw);
      if (!word) return;
      category=rename[category] || category;
      const scope=!row.adult ? "positive" : row.adult.stage==="负面" ? "negative" : "r18";
      const key=scope+":"+word;
      const names=[raw,zh,...aliases].filter(Boolean).map(searchKey);
      const search=[...names,searchKey(category),extraSearch].join("\n");
      const old=records.get(key);
      if (old) {
        old.search+="\n"+search;
        return;
      }
      records.set(key,{row,zh,key,names,path:[category],search});
    }

    // Library records are shared with the specialist tabs. Never attach
    // derived labels, thumbnails or extracted fields to those original objects.
    const lookup=new Map(paths.items.map(r=>[r.row.id,r]));
    for (const row of data.tools.items) {
      if (row.parts.length!==1) continue;
      const record=lookup.get(row.id);
      const raw=row.parts[0],zh=record?.zh || wordZh(raw,row.tooltip_zh) || row.name;
      add({...row,raw},row.category,zh,[row.name],record?.search || row.search);
    }
    for (const record of clothes) add(record.row,record.path[0],record.zh,[],record.search);
    for (const tag of native) {
      const raw=promptParts(tag.raw).map(v=>v.trim()).find(Boolean);
      if (!raw) continue;
      const item=data.base.byId.get(tag.id);
      const zh=wordZh(raw,tag.tooltip_zh) || tag.name_zh || tag.name;
      const preview=tag.cached ? tag.image : "";
      const row={id:tag.id,source:tag.type,raw,name:raw,name_zh:zh,parts:[raw],
        tooltip_zh:tag.tooltip_zh,preview};
      add(row,nativeCategory(item,raw),zh,[tag.name,tag.name_zh,...item.parts,...(tag.aliases || [])]);
    }
    for (const face of faces.items) {
      const raw=face.en.replace(/[()]/g,"\\$&");
      add({id:"face-"+face.en,source:"expression",raw,name:face.en,name_zh:face.zh,parts:[raw]},
        "面部表情",face.zh,[face.label,...face.keys]);
    }

    // A single click in Words adds only the selected field. Retain weights,
    // escaped commas and grouped expressions exactly as the editor parses them.
    // Never present a whole outfit's picture as the image of a single detail.
    for (const parent of data.tools.items) {
      if (parent.parts.length<2) continue;
      const category=parent.source==="qianteng" ? "穿搭细节" :
        parent.source==="composition_style" ? "构图描述" : parent.category;
      const sourceNames=[parent.library,parent.name,parent.name_zh,...(parent.browse?.toolsCategory || [])]
        .filter(Boolean).map(searchKey).join("\n");
      for (const [i,raw] of parent.parts.entries()) {
        const zh=wordZh(raw,parent.tooltip_zh) || raw;
        add({id:parent.id+"-part-"+i,source:parent.source,raw,name:raw,name_zh:zh,parts:[raw]},
          category,zh,[],sourceNames);
      }
    }
    for (const row of data.personal.items) {
      if (row.parts.length===1) add({...row,raw:row.parts[0]},"我的 Tag",
        wordZh(row.parts[0],row.tooltip_zh) || row.name,[row.name],row.search);
    }
    for (const item of adult.items) {
      const raw=item.en;
      add({id:"adult-"+item.stage+"-"+raw,source:"r18",raw,name:raw,name_zh:item.zh,parts:[raw],adult:item},
        "R18",item.zh,["成人词条"],item.search);
    }
    const items=[...records.values()];
    const definitions=categoriesFor(new Set(items.map(r=>r.path[0])),wordOrder);
    return {group:"words-all",items,definitions,missing:data.missing};
  }

  async function words() {
    const data=await sources();
    if (sameInputs(termCache,data)) return termCache.result;
    const optional=(request,label,fallback)=>request.catch(()=>{
      if (label) data.missing.push(label);
      return fallback;
    });
    const result=Promise.all([materialIndex.singleTags(),optional(catalogWords.load("all"),"",{items:[]}),
      optional(catalogWords.wardrobe(),"服装词条",[]),expressionLibrary.loadView(),
      optional(r18Library.load(),"R18",{items:[]})]).then(args=>collectWords(data,...args));
    termCache={...data,result};
    const retry=()=>{ if (termCache?.result===result) termCache=null; };
    result.then(()=>{ if (data.missing.length) retry(); },retry);
    return result;
  }

  function termRows(data,query) {
    updateCount(data.items.length,"个词条",data.missing);
    state.facetData=data;
    const items=catalogWords.matches(data,query);
    return arrange(items,data.definitions,"termCategory",r=>r.path[0],r=>[r.zh,r.row.raw]).rows;
  }

  return {load,words,termRows,reset(){pending=null;cardCache=null;termCache=null;}};
})();
