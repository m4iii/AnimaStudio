"use strict";
// All is a pair of browsing views. Neither rewrites the original libraries or
// feeds the random pool. Split on prompt fields, never on preview/hover tags.
const allMaterials = (() => {
  const {searchKey}=toolsLibrary;
  const nativeTypes=["character","clothing","scene","action"];
  let pending,cardCache,termCache,nativeFields;
  const menus=new Map();
  // "All" groups by subject. Source names are searchable metadata only.
  const wordTopic=owner=>owner==="character" ? "角色与外观" : owner==="expression" ? "表情" : groupNames[owner];
  function directories(words=false) {
    const groups=words ? ["artist",...nativeTypes] : nativeTypes;
    const defs=groups.map(id=>({title:words ? wordTopic(id) : groupNames[id],group:words ? "words-"+id : id}));
    if (words) defs.push({title:"表情",group:"expression"});
    else defs.unshift({title:"作品画风",group:"work-styles"});
    defs.push({title:groupNames.my_tags,group:words ? "words-source" : "my_tags",source:"my_tags"});
    if (words) defs.push({title:"R18",group:"r18"});
    return defs;
  }

  function subject(row,data) {
    if (row.source==="qianteng") return "clothing";
    if (row.source==="composition_style") return "scene";
    if (row.source==="raven") return data?.subjects.get(row.category) ||
      ({"秋季穿搭":"clothing","招牌梗":"action","身份设定":"character","二次元属性":"character","画风":"artist"})[row.category] || "character";
    return row.source;
  }

  function cardFields() {
    if (!nativeFields) nativeFields=Promise.all(nativeTypes.map(async id=>{
      const data=await api("/api/facets?group="+id+"&sidebar=1");
      return [id,data.facets || []];
    })).then(pairs=>new Map(pairs)).catch(e=>{nativeFields=null;throw e;});
    return nativeFields;
  }

  // The same category keys drive menu counts, the filtered grid and its rail.
  function prepareContent(group,fields,extras,data) {
    const base=fields.find(f=>f.id==="category");
    const values=(base?.values || []).map(v=>({...v}));
    const native=new Set(values.map(v=>v.value));
    const byName=new Map(values.map(v=>[shortLabel(v.label).split(' (')[0],v]));
    if (group==="action") {
      const poses=poseFacet({values},false);
      for (const p of poses.values) {
        if (!p.parent && !p.members) byName.set(p.label,values.find(v=>v.value===p.value));
      }
    }
    const tools=data.tools.localFacets;
    const choices=new Map();
    for (const collection of tools?.values() || []) {
      for (const v of collection.find(f=>f.id==="toolsCategory")?.values || []) choices.set(v.value,v);
    }
    const traits=fields.filter(f=>f.id.startsWith("trait.") || f.id==="gender");
    for (const item of extras) {
      const key=toolsLibrary.sectionName(item.row);
      const name=key==="日常休闲" ? "日常与休闲" : key;
      let option=byName.get(name);
      if (!option) {
        option={value:name,label:name,count:0,aliases:choices.get(key)?.aliases || []};
        values.push(option);
        byName.set(name,option);
      }
      option.count++;
      item.category=option.value;
      item.section=name;
      item.search+="\n"+searchKey(name);
      item.fields=new Map([["category",new Set([option.value])]]);
      const parts=new Set(item.row.parts.map(promptWordKey));
      for (const field of traits) {
        const matches=field.values.filter(v=>[v.value,...(v.aliases || [])].some(s=>parts.has(promptWordKey(s))));
        if (matches.length) item.fields.set(field.id,new Set(matches.map(v=>v.value)));
      }
    }
    const category={...base,id:"category",label:base?.label || "角色设定",values,total:values.length,searchable:true};
    const facets=fields.filter(f=>f.id!=="category" && f.total);
    facets.splice(group==="character" && facets[0]?.id==="gender" ? 1 : 0,0,category);
    return {facets,extras,native,category};
  }

  function entries(field,counts) {
    if (!field) return [];
    return directoryRows(field).flatMap(f=>f.values).filter(v=>v.value && !v.parent)
      .map(v=>({...v,field:field.id,count:counts?.get(v.value) ?? v.count}));
  }

  function cardMenu(data) {
    return directories().map(d=>{
      const group=cardCache.content.get(d.group);
      if (group) {
        const primary=d.group==="action" ? poseFacet(group.category,false) : group.category;
        const gender=group.facets.find(f=>f.id==="gender");
        const choices=[...entries(gender),...entries(primary)];
        return {...d,choices,total:data.base.groups.get(d.group).length+group.extras.length};
      }
      if (d.group==="work-styles")
        return {...d,total:workStyles.items.length,choices:entries(workStyles.facets()[0])};
      return {...d,total:data.personal.items.length,choices:entries(toolsLibrary.personal.facets(data.personal,{})[0])};
    });
  }

  function termMenu(sources,faces,adult) {
    return directories(true).map(d=>{
      if (d.source) {
        const parents=sources.get(d.source) || new Map();
        const [primary]=toolsLibrary.personal.facets({items:[...parents.keys()]},{});
        if (!primary) return {...d,total:new Set([...parents.values()].flat().map(r=>r.key)).size,choices:[]};
        const {counts}=communityFilters.filter([...parents.keys()],[primary],{},p=>parents.get(p).map(r=>r.key));
        const row=counts[primary.id];
        return {...d,total:row.get(""),choices:entries(primary,row).filter(v=>v.count)};
      }
      if (d.group==="expression" || d.group==="r18") {
        const part=d.group==="expression" ? faces : adult;
        return {...d,total:part.items.length,choices:entries(part.facets?.[0])};
      }
      const part=catalogWords.primaryDirectory(d.group);
      return {...d,total:part.total,choices:entries(part.field)};
    });
  }

  function enter(title,option) {
    const group=state.activeGroup;
    const entry=menus.get(group)?.values.find(v=>v.title===title);
    if (!entry) return;
    const active=allBranch();
    const back=active?.title===title && !option;
    const target=back ? null : {title,group:entry.group,source:entry.source};
    if (option?.members && target.group==="action") poseMembers.set(option.value,option.members);
    switchCatalogGroup(group,state.query,target,option);
  }

  function shortLabel(label) {
    const zh=label.split(" · ").at(-1);
    return /[\u4e00-\u9fff]/.test(zh) ? zh : label;
  }

  function rowButton(label,count) {
    const button=document.createElement("button");
    button.type="button";
    button.className="facet-option";
    button.dataset.label=label;
    const name=document.createElement("span"), amount=document.createElement("span");
    name.textContent=shortLabel(label);
    amount.textContent=count?.toLocaleString() ?? "";
    button.title=label;
    button.append(name,amount);
    return button;
  }

  // The current section owns the same detail controls as its dedicated tab.
  // Other sections remain accessible without a back button or page change.
  function mount() {
    const menu=menus.get(state.activeGroup);
    if (!menu) return;
    const sidebar=els.facetFilters, active=allBranch();
    const controls=active ? [...sidebar.children] : [];
    const search=byId("filterSearch"), original=active && search.oninput;
    const top=sidebar.scrollTop, previous=search.value;
    const root=rowButton("全部",menu.total);
    root.dataset.allOverview="";
    root.setAttribute("aria-pressed",String(!active));
    if (!active) {
      root.classList.add("facet-all","selected");
      root.dataset.facetOption=menu.field;
      root.dataset.value="";
    } else root.onclick=()=>switchCatalogGroup(state.activeGroup,state.query,null);
    const list=document.createElement("div");
    list.className="all-sections";
    list.append(root);
    const sections=[];
    for (const entry of menu.values) {
      const selected=entry.title===active?.title;
      const box=document.createElement("section");
      box.dataset.allSection=entry.title;
      if (selected) box.classList.add("is-current");
      const title=rowButton(entry.title,entry.total);
      title.classList.add("all-title");
      title.dataset.facetOption=menu.field;
      title.dataset.value=entry.title;
      title.dataset.overviewCount=String(entry.placed);
      title.setAttribute("aria-pressed",String(selected));
      title.disabled=!selected && !entry.total;
      box.append(title);
      const options=[];
      if (selected) {
        box.append(...controls);
      } else if (!menu.query || entry.total) {
        for (const choice of entry.choices) {
          const button=rowButton(choice.label,choice.count);
          button.dataset.overviewChoice=choice.field;
          button.dataset.value=choice.value;
          button.onclick=()=>enter(entry.title,choice);
          button._terms=[choice.label,choice.value,...(choice.aliases || []),...(choice.search || [])]
            .map(filterKey).join("\n");
          box.append(button);
          options.push(button);
        }
      }
      sections.push({box,entry,options,selected});
      list.append(box);
    }
    const empty=document.createElement("span");
    empty.className="facet-empty";
    empty.textContent="没有匹配的选项";
    empty.hidden=true;
    list.append(empty);
    sidebar.replaceChildren(list);
    els.facetSidebar.hidden=false;
    byId("facetLookup").hidden=false;
    search.dataset.facetSearch=state.activeGroup;
    search.oninput=()=>{
      if (original) original();
      const q=filterKey(search.value);
      let any=false;
      for (const {box,entry,options,selected} of sections) {
        const whole=!q || entry.key.includes(q);
        let found=whole || selected;
        for (const opt of options) {
          opt.hidden=!whole && !opt._terms.includes(q);
          if (!opt.hidden) found=true;
        }
        box.hidden=!found && !entry.search.includes(q);
        if (!box.hidden) any=true;
      }
      root.hidden=!!q;
      empty.hidden=any;
      sidebar.scrollTop=0;
    };
    if (previous) search.oninput();
    sidebar.scrollTop=top;
    artistView.updateTools();
  }

  function nativeIndex(data) {
    const singles=new Set(data.single_ids);
    const items=[],groups=new Map();
    for (const type of nativeTypes) {
      const all=[];
      groups.set(type,all);
      for (const [id,name,slot,...keys] of data.groups[type] || []) {
        const parts=keys.map(key=>data.labels[key]);
        const item={id,name,type,slot,topic:groupNames[type],parts};
        all.push(item);
        if (!singles.has(id)) items.push(item);
      }
    }
    return {items,groups};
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
    const [base,table,tools,personal]=await Promise.all([index(),catalogWords.directory().catch(()=>null),read(toolsLibrary.load(),"扩展词库"),
      read(toolsLibrary.personal.load(),"我的 Tag")]);
    const subjects=new Map(Object.entries(table?.sections || {}).flatMap(([owner,keys])=>keys.map(key=>[key,owner])));
    return {base,tools,personal,subjects,missing:missing.concat(tools.missing || [])};
  }
  function sameInputs(cache,{base,tools,personal}) {
    return cache && cache.base===base && cache.tools===tools && cache.personal===personal;
  }
  function cards(data,fields) {
    if (sameInputs(cardCache,data)) return cardCache.items;
    const items=data.base.items.slice();
    const grouped=new Map(nativeTypes.map(id=>[id,[]]));
    for (const row of [...workStyles.items,...data.tools.items,...data.personal.items]) {
      if (row.id===workStyles.legacyId || row.parts.length<2) continue;
      const group=subject(row,data);
      const topic=group===workStyles.source ? "作品画风" : groupNames[group];
      const parts=[row.category,row.library,...(row.browse?.toolsCategory || [])].filter(Boolean);
      const item={id:row.id,name:row.name,type:"tools",topic,row,parts,search:row.search,
        names:[row.name,row.name_zh,row.raw].map(searchKey)};
      grouped.get(group)?.push(item);
      items.push(item);
    }
    const content=new Map();
    for (const [id,extras] of grouped) content.set(id,prepareContent(id,fields.get(id),extras,data));
    cardCache={...data,items,content};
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

  // Cards and individual character words share ordering, title disambiguation
  // and section boundaries. Searches can keep the first matching work first.
  function seriesGroups(items,seriesOf,ranked=false) {
    const works=new Map();
    for (const item of items) {
      const key=seriesOf(item) || "未标注作品";
      if (!works.has(key)) works.set(key,[]);
      works.get(key).push(item);
    }
    const names=new Map();
    for (const key of works.keys()) {
      const title=shortLabel(key);
      names.set(title,(names.get(title) || 0)+1);
    }
    const ordered=[...works];
    if (!ranked) ordered.sort(([a,x],[b,y])=>y.length-x.length || a.localeCompare(b,"en"));
    return ordered.map(([series,items])=>{
      const name=shortLabel(series);
      return {title:names.get(name)>1 ? series : name,series,items};
    });
  }

  function bySeries(items,rows=[],sections=[]) {
    const characters=[],presets=new Map();
    for (const item of items) {
      if (!item.row) characters.push(item);
      else {
        if (!presets.has(item.section)) presets.set(item.section,[]);
        presets.get(item.section).push(item);
      }
    }
    for (const {title,series,items:cards} of seriesGroups(characters,item=>item.parts[0])) {
      sections.push({title,series,total:cards.length});
      rows.push(...cards);
    }
    for (const [title,cards] of presets) {
      sections.push({title,total:cards.length});
      rows.push(...cards);
    }
    return {rows,sections};
  }

  // One ordered set of buckets supplies the left column, the complete list
  // and the scroll rail. Search/sort may reorder items only within a bucket.
  function arrange(items,definitions,field,aliases) {
    const buckets=new Map(definitions.map(d=>[d.title,[]]));
    const memberships=new Map();
    for (const item of items) {
      buckets.get(item.topic)?.push(item);
      for (const title of item.alsoIn || []) {
        if (title!==item.topic) memberships.set(title,(memberships.get(title)||0)+1);
      }
    }
    const values=[],rows=[],sections=[];
    for (const def of definitions) {
      const {title,group,source}=def;
      const bucket=buckets.get(title);
      const terms=new Set();
      for (const item of bucket) for (const alias of aliases(item)) terms.add(alias);
      const key=[title,group.replace(/^words-/,""),source || ""].map(filterKey).join("\n");
      const placed=bucket.length;
      const total=state.query ? placed+(memberships.get(title)||0) : def.total ?? placed;
      let choices=def.choices;
      if (state.query && total) {
        // Derive counts from the visible results only. A character index
        // carries series names, so leave gender totals to the live facet.
        const counts=new Map();
        if (field==="browseTopic" && def.group!=="character") {
          for (const item of bucket) {
            const keys=item.category ? [item.category] : item.row ? [item.row.kind || item.row.browse?.toolsCategory?.[0] || item.row.category || "未分类"] : item.parts;
            for (const value of keys) counts.set(value,(counts.get(value)||0)+1);
          }
          choices=choices.map(c=>({...c,count:c.members ?
            c.members.reduce((n,key)=>n+(counts.get(key)||0),0) : counts.get(c.value) || counts.get(c.label)}))
            .filter(c=>c.count);
        } else choices=choices.map(c=>({...c,count:null}));
      }
      values.push({...def,key,placed,total,choices,search:[...terms].map(filterKey).join("\n")});
      if (!placed) continue;
      if (field==="browseTopic" && group==="character" && state.sort==="catalog") {
        bySeries(bucket,rows,sections);
        continue;
      }
      sections.push({title,total:placed});
      if (field==="termLibrary" && !state.query) {
        // Follow the sidebar within each topic, including the garment groups.
        // Leave search results in relevance order.
        const groups=new Map(choices.map(choice=>[choice.value,[]]));
        for (const item of bucket) {
          const category=item.path[0];
          if (!groups.has(category)) groups.set(category,[]);
          groups.get(category).push(item);
        }
        for (const group of groups.values()) rows.push(...group);
      } else for (const item of bucket) rows.push(item);
    }
    menus.set(state.activeGroup,{values,field,total:items.length,query:state.query});
    els.facetFilters.refreshScope=null;
    mount();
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
    const [data,fields,found]=await Promise.all([sources(),cardFields(),query ?
      api(materialIndex.url+"&q="+encodeURIComponent(query),{signal}) : null]);
    if (seq!==state.loadSeq) return;
    const all=cards(data,fields), keys=query.split(/\s+/).map(searchKey).filter(Boolean);
    const matches=found && new Set(found.matches);
    const filtered=query ? all.filter(item=>item.row ?
      (keys.length ? keys.every(k=>item.search.includes(k)) : item.row.raw===query) :
      matches.has(item.id)) : all.slice();
    updateCount(all.length,"组素材",data.missing);
    sortCards(filtered,query);
    const present=new Set(all.map(r=>r.topic));
    const defs=cardMenu(data).filter(d=>present.has(d.title));
    const {rows,sections}=arrange(filtered,defs,"browseTopic",item=>item.parts);
    state.matches={};
    displayCards(rows,sections,start,"素材卡");
  }

  function combinedGroup(view=catalogView()) {
    return allBranch() && cardCache?.content.get(view);
  }

  // Use the server's exact filtered membership and order within each work.
  // This same compact index is already used by All, including on servers
  // which only return markers for the twelve largest series.
  async function renderCharacters(data,start,seq) {
    const base=(await index()).groups.get("character");
    if (seq!==state.loadSeq) return;
    const {rows,sections}=bySeries(data.card_order.map(i=>base[i]));
    displayCards(rows,sections,start,groupNames.character);
  }

  // Keep the backend's native order, including any current search and traits.
  // Add the locally indexed cards to their corresponding sections. Each facet
  // counts results with only its own selection lifted, just like the server.
  function renderMixed(group,data,start) {
    const view=catalogView(), selected=facetValue("category");
    const extraOnly=selected && !group.native.has(selected) && !(view==="action" && poseMembers.has(selected));
    const base=cardCache.base.groups.get(view);
    const native=extraOnly ? [] : (data.card_order || []).map(i=>base[i]);
    const counts=state.sidebarCounts;
    counts.category ||= new Map([["",data.total]]);
    if (extraOnly) for (const [id,row] of Object.entries(counts)) {
      if (id!=="category") for (const key of row.keys()) row.set(key,0);
    }
    const query=state.query.trim().split(/\s+/).map(searchKey).filter(Boolean);
    const filters=Object.entries(state.filters).filter(([,choices])=>choices.size);
    const extra=[];
    for (const item of group.extras) {
      if (!query.every(k=>item.search.includes(k))) continue;
      const misses=filters.filter(([id,choices])=>![...choices].some(v=>item.fields.get(id)?.has(v)));
      if (!misses.length) extra.push(item);
      for (const [id,row] of Object.entries(counts)) {
        if (misses.some(([key])=>key!==id)) continue;
        row.set("",(row.get("")||0)+1);
        for (const key of item.fields.get(id)||[]) row.set(key,(row.get(key)||0)+1);
      }
    }
    els.facetFilters.refreshScope?.();
    const title=cardSectionTitle(view);
    if (data.sort!=="catalog") {
      const rows=native.concat(extra);
      sortCards(rows,state.query);
      return displayCards(rows,null,start,title);
    }
    if (view==="character" && !selected && !facetValue("series")) {
      const {rows,sections}=bySeries(native.concat(extra));
      return displayCards(rows,sections,start,title);
    }
    const buckets=new Map();
    const markers=data.markers?.length ? data.markers : [{title,start:0}];
    if (native.length) markers.forEach((marker,i)=>{
      buckets.set(marker.title,native.slice(marker.start,markers[i+1]?.start));
    });
    for (const item of extra) {
      const name=selected ? title : item.section;
      if (!buckets.has(name)) buckets.set(name,[]);
      buckets.get(name).push(item);
    }
    const sections=Array.from(buckets,([title,items])=>({title,total:items.length}));
    displayCards([...buckets.values()].flat(),sections,start,title);
  }

  function displayCards(rows,sections,start,sectionTitle) {
    const query=state.query.trim(), seq=state.loadSeq;
    catalogCount(rows.length);
    if (searching && !composing && query && state.query===els.searchInput.value)
      renderChoices({items:rows.slice(0,3).map(t=>t.row ? {...t.row,type:t.row.source==="my_tags" ? "my_tags" : "tools"} : t)});
    if (!rows.length) renderTags([]);
    else {
      artistView.setItems(rows);
      const read=pageReader(rows);
      catalogFlow.show({
        total:rows.length,sections,start,read,sectionTitle,prepare:highlightedPromptWords,card,
        previews:()=>rows.filter(t=>t.row?.preview).map(t=>t.row),
        warm:(a,b)=>Promise.resolve(read(a,b)).catch(()=>{}),
        estimate:(_,width)=>cardHeight("clothing",width,false),
        sync:syncTooltipWords
      });
    }
    showWordMatches(seq);
  }

  // A role preset describes a person, their outfit and their surroundings.
  // Only the noun for the person may inherit the preset's identity and era.
  // Match complete words; "sailor shirt" must never match "sailor".
  const roleNames=new Set([
    "alchemist","archer","artist","bard","barista","chef","dentist","doctor","druid","firefighter",
    "gym teacher","idol","knight","maid","miko","monk","necromancer","ninja","nun","nurse",
    "onmyouji","paladin","paramedic","pilot","pirate","plague doctor","police","priest","ronin",
    "sailor","samurai","scientist","surgeon","teacher","traditional nun",
    "android","cyborg","dwarf","elf","ghost","goblin","mermaid","shikigami"
  ]);

  // Prefer the local term index. Resolve ambiguous entries, and classify words
  // not present in the flat dictionary by their head noun, not the card title.
  const roleRules=[
    ["action","物体互动",/^holding /],
    ["action","日常行为",/^martial arts$/],
    ["character","身体部位",/^(?:animal ears|cat ears|fox ears|pointy ears|antlers|horns|black wings|mechanical limbs|robot joints|single mechanical arm)$/],
    ["scene","背景",/^(?:cowboy western|cyberpunk|medieval|victorian|western|animal|mecha)$/],
    ["artist","色彩光影",/^(?:dark aura|magic|magic circle|holographic interface)$/],
    ["clothing","头饰",/(?:^| )(?:hat|cap|helmet|helm|headdress|hood|hairnet|tricorn|eboshi|guan hat|head chain|headphones|headset|head-mounted display|tiara|halo|kabuto \(helmet\)|xiao guan \(headdress\))$/],
    ["clothing","面部配饰",/(?:^| )(?:eyewear|glasses|eyepatch|mask|balaclava|mouthguard)$/],
    ["clothing","耳饰",/^earpiece$/],
    ["clothing","衬衫",/(?:^| )shirt$/],
    ["clothing","制服",/(?:^| )(?:uniform|scrubs)$/],
    ["clothing","护甲",/(?:^| )(?:armor|breastplate|pauldrons|greaves|suneate|sode|kusazuri|exoskeleton|chainmail|shin guards|knee pads)$/],
    ["clothing","手部配饰",/(?:^| )(?:gloves?|bracers?)$/],
    ["clothing","外套",/(?:^| )(?:blazer|coat|raincoat|labcoat|jacket|cloak|cape|capelet)$/],
    ["clothing","上衣",/(?:^| )(?:vest|sports bra|tabard|tunic)$/],
    ["clothing","裙子",/(?:^| )(?:dress|skirt)$/],
    ["clothing","裤子",/^slacks$/],
    ["clothing","鞋子",/(?:^| )boots$/],
    ["clothing","连体服",/^(?:bodysuit|coveralls|overalls)$/],
    ["clothing","传统服饰",/(?:^| )(?:hanfu|haori|hakama|kimono|yuanlingpao|chinese clothes|japanese clothes|roman clothes)$/],
    ["clothing","套装",/(?:^| )(?:clothes|suit|robe|apron|sportswear)$/],
    ["clothing","衣领与袖口",/(?:^| )(?:sleeves|collar|cuffs|ruff)$/],
    ["clothing","纹样与材质",/^(?:camouflage|metal|fur trim)$/],
    ["clothing","服装细节",/^(?:double-breasted|frills|neon trim)$/],
    ["clothing","颈部配饰",/(?:^| )(?:cravat|necklace|neck ribbon|shawl|prayer beads)$/],
    ["clothing","包袋",/(?:^| )(?:bag|backpack|satchel|briefcase|pouch)$/],
    ["clothing","身体配饰",/(?:^| )(?:belt|badge|insignia|holster|strap|name tag|id card|ribbon|beads|bandages|jewelry|jade|pocket watch|talisman|epaulettes)$/],
    ["clothing","武器",/(?:^| )(?:shield|weapon|lance|flintlock|cutlass|jian \(weapon\)|wand|staff|quiver|baton|crosier)$/]
  ];
  function roleClassifier(index) {
    const known=new Map();
    for (const {owner,row,path} of index) {
      if (row.parts.length!==1 || !owner || owner==="expression") continue;
      const key=promptWordKey(row.parts[0]);
      if (!known.has(key)) known.set(key,[]);
      known.get(key).push({owner,path});
    }
    return (raw,path)=>{
      const key=basePromptKey(promptWordKey(raw));
      if (roleNames.has(key)) return {owner:"character",path};
      const options=known.get(key) || [];
      if (options.length===1 && !["身体部位","二次元属性","耳饰"].includes(options[0].path[0])) return options[0];
      for (const [owner,category,pattern] of roleRules) {
        if (!pattern.test(key)) continue;
        return options.find(r=>r.owner===owner && r.path[0]===category) || {owner,path:[category]};
      }
      return options[0] || {owner:"clothing",path:["随身道具"]};
    };
  }

  // Split a preset once, before building any word page. The single-word
  // directory must not require loading personal folders or private sources.
  function splitTerms(parents,index) {
    const lookup=new Map(index.map(r=>[r.row.id,r]));
    const identityPart=roleClassifier(index), pieces=[];
    for (const parent of parents) {
      if (parent.parts.length<2) continue;
      const original=lookup.get(parent.id);
      const presetOwner=original?.owner || subject(parent);
      const presetPath=parent.source==="qianteng" ? ["穿搭细节",toolsLibrary.sectionName(parent)] :
        parent.source==="composition_style" ? ["构图描述",toolsLibrary.sectionName(parent)] :
        original?.path || [parent.category];
      const sourceNames=[parent.library,parent.name,parent.name_zh,...(parent.browse?.toolsCategory || [])]
        .filter(Boolean).map(searchKey).join("\n");
      const identity=presetPath[0]==="身份设定";
      for (const [i,raw] of parent.parts.entries()) {
        const {owner,path}=identity ? identityPart(raw,presetPath) : {owner:presetOwner,path:presetPath};
        // A query for "sailor" should not retrieve every object on the sailor card.
        const origin=identity && path!==presetPath ? searchKey(parent.library) : sourceNames;
        const zh=wordZh(raw,parent.tooltip_zh) || raw;
        const row={id:parent.id+"-part-"+i,source:parent.source,raw,name:raw,name_zh:zh,parts:[raw]};
        const names=[raw,zh].map(searchKey);
        const search=[...names,origin,...path.map(searchKey)].join("\n");
        pieces.push({row,zh,owner,path,names,search});
      }
    }
    return pieces;
  }

  function collectWords(data,native,paths,clothes,faces,adult) {
    const records=new Map(),sources=new Map();
    const lookup=new Map(paths.items.map(r=>[r.row.id,r]));
    function add(row,topic,zh,aliases=[],extraSearch="",{parent,path}={}) {
      const raw=row.parts[0], word=promptWordKey(raw);
      if (!word) return;
      const scope=!row.adult ? "positive" : row.adult.stage==="负面" ? "negative" : "r18";
      const key=scope+":"+word;
      const names=[raw,zh,...aliases].filter(Boolean).map(searchKey);
      const search=[...names,searchKey(topic),extraSearch].join("\n");
      // The topic selects a sidebar branch. The original path supplies the
      // section title, rail destination and accessible label for each word.
      const entry={row,zh,key,names,path:path?.length ? path : [topic],topic,search};
      if (parent?.source==="my_tags") {
        if (!sources.has(parent.source)) sources.set(parent.source,new Map());
        const rows=sources.get(parent.source);
        if (!rows.has(parent)) rows.set(parent,[]);
        rows.get(parent).push(entry);
      }
      const old=records.get(key);
      if (old) {
        old.search+="\n"+search;
        (old.alsoIn ||= new Set()).add(topic);
      } else records.set(key,{...entry});
    }

    // Prefer the dictionary order over import order for duplicates such as
    // long hair (hairstyle and anatomy). Filters still see every membership.
    function addSingle(row,record) {
      const raw=row.parts[0],zh=record?.zh || wordZh(raw,row.tooltip_zh) || row.name;
      const topic=wordTopic(record?.owner || subject(row,data)) || "角色与外观";
      const path=record?.path || [toolsLibrary.sectionName(row)];
      add({...row,raw},topic,zh,[row.name],record?.search || row.search,{path});
    }
    for (const record of paths.items) {
      const row=record.row;
      if (row.source==="raven" && row.parts.length===1) addSingle(row,record);
    }
    for (const row of data.tools.items) {
      if (row.parts.length===1 && !lookup.has(row.id)) addSingle(row);
    }
    for (const record of clothes) add(record.row,groupNames.clothing,record.zh,[],record.search,{path:record.path});
    for (const tag of native) {
      const record=lookup.get(tag.id) || catalogWords.singleRecord(tag);
      if (record) add(record.row,wordTopic(tag.type),record.zh,[tag.name,tag.name_zh],record.search,{path:record.path});
    }
    for (const face of faces.items) {
      const raw=face.en.replace(/[()]/g,"\\$&");
      add({id:"face-"+face.en,source:"expression",raw,name:face.en,name_zh:face.zh,parts:[raw]},
        "表情",face.zh,[face.label,...face.keys]);
    }
    for (const {row,owner,path,zh,search} of paths.pieces || splitTerms(data.tools.items,paths.items)) {
      add(row,wordTopic(owner),zh,[],search,{path});
    }
    for (const row of data.personal.items) {
      if (row.parts.length===1) add({...row,raw:row.parts[0]},groupNames.my_tags,
        wordZh(row.parts[0],row.tooltip_zh) || row.name,[row.name],row.search,{parent:row});
    }
    for (const item of adult.items) {
      const raw=item.en;
      add({id:"adult-"+item.stage+"-"+raw,source:"r18",raw,name:raw,name_zh:item.zh,parts:[raw],adult:item},
        "R18",item.zh,["成人词条"],item.search);
    }
    const items=[...records.values()];
    const present=new Set(items.map(r=>r.topic));
    const definitions=termMenu(sources,faces,adult).filter(d=>present.has(d.title) || sources.has(d.source));
    return {group:"words-all",items,definitions,sources,missing:data.missing};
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
    const {rows}=arrange(items,data.definitions,"termLibrary",r=>[r.zh,r.row.raw]);
    // Maintain sidebar counts and order while letting an exact clothing
    // match come before similarly named character variants in search.
    return query.trim() ? items : rows;
  }

  // Personal folders stay separate from the shared content categories.
  const sourceWords={
    async load() {
      const data=await words();
      return {group:"words-source",parents:data.sources.get("my_tags") || new Map()};
    },
    facets({parents},filters) {
      return toolsLibrary.personal.facets({items:[...parents.keys()]},filters);
    },
    render(data) {
      const fields=this.facets(data,state.filters);
      const terms=state.query.trim().split(/\s+/).map(searchKey).filter(Boolean);
      const matches=new Map();
      for (const [parent,entries] of data.parents) {
        const found=terms.length ? entries.filter(r=>terms.every(k=>r.search.includes(k))) : entries;
        if (found.length) matches.set(parent,found);
      }
      const {rows,counts}=communityFilters.filter([...matches.keys()],fields,state.filters,
        parent=>matches.get(parent).map(r=>r.key));
      state.sidebarCounts=counts;
      const chosen=new Map();
      for (const parent of rows) {
        const title=toolsLibrary.sectionName(parent);
        for (const entry of matches.get(parent)) {
          if (!chosen.has(entry.key)) chosen.set(entry.key,{...entry,path:[title]});
        }
      }
      catalogWords.render(data,[...chosen.values()]);
    }
  };

  return {load,words,splitTerms,termRows,seriesGroups,pageReader,combinedGroup,renderMixed,renderCharacters,enter,mount,shortLabel,sourceWords,reset(){pending=null;cardCache=null;termCache=null;nativeFields=null;menus.clear();}};
})();
