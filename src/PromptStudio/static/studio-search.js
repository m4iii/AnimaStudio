// Pending suggestions and the committed card view never write into the local
// catalog query, gallery filter, scroll position or random-generation parameters.
const studioSearch = (() => {
  "use strict";
  const root=byId("studioSearch"), field=byId("globalSearchInput");
  const clear=byId("clearGlobalQuery"), panel=byId("globalResults"), list=byId("globalMatches");
  const page=byId("searchPage"), grid=byId("globalGrid"), status=byId("searchStatus");
  const tabs=byId("searchCategories"), libraries=byId("searchLibraries"), kinds=byId("searchKinds");
  const flow=continuousGrid(grid), zoom=byId("searchZoom");
  const native=["artist","character","clothing","scene","action"];
  const size=40;
  const wordScope=record=>record.topic==="角色与外观" ? "character" : record.topic==="表情" ? "expression" :
    native.find(id=>groupNames[id]===record.topic);
  let timer, composing=false, pending, active=-1;
  let results;

  function node(tag,cls,text) {
    const el=document.createElement(tag);
    el.className=cls;
    if (text!==undefined) el.textContent=text;
    return el;
  }
  function button(cls,text,action) {
    const el=node("button",cls,text);
    el.type="button";
    el.onclick=action;
    return el;
  }
  function terms(query,key=filterKey) {
    return query.trim().split(/\s+/).map(key).filter(Boolean);
  }
  function local(rows) {
    return {total:rows.length,items:rows};
  }
  async function extensions(q) {
    const data=await toolsLibrary.load();
    const keys=terms(q,toolsLibrary.searchKey);
    if (!keys.length) return local([]);
    let rows=data.items.filter(row=>keys.every(key=>row.search.includes(key)));
    // The text-only dictionary and the Raven cards refer to the same prompts.
    // Keep its extra category paths and deduplicate only after matching.
    if (data.items.some(row=>row.source==="raven")) {
      try {
        const index=await catalogWords.load("all");
        const records=catalogWords.matches(index,q);
        rows=rows.filter(row=>row.source!=="raven").concat(records.filter(r=>r.row.source==="raven").map(r=>r.row));
      } catch { /* A missing optional path index leaves the card search available. */ }
    }
    const exact=toolsLibrary.searchKey(q);
    const best=[], rest=[];
    for (const row of rows) {
      if (row.parts.length===1 || row.id===workStyles.legacyId) continue;
      const direct=[row.name,row.name_zh,row.raw].some(v=>toolsLibrary.searchKey(v)===exact);
      (direct ? best : rest).push(row);
    }
    return {...local(best.concat(rest)),missing:data.missing};
  }
  async function installed(q) {
    const keys=terms(q);
    return local((await loraInventory.read()).filter(name=>keys.length && keys.every(k=>filterKey(name).includes(k))));
  }
  async function privateWords(q) {
    const keys=terms(q), data=await r18Library.load();
    return local(data.items.filter(row=>keys.length && keys.every(k=>row.search.includes(k))));
  }
  const sources=[
    {key:"catalog",title:"素材库",fetch:(q,page,group,signal)=>api("/api/tags?"+new URLSearchParams({
      group,q,page,page_size:size,sort:"relevance",cards_only:1,...(page===1 ? {rail:1} : {})
    }),{signal})},
    {key:"work-styles",title:"作品画风",read:q=>local(workStyles.matches(q))},
    {key:"words",title:"词条",read:async q=>{
      if (typeof catalogWords==="undefined") return local([]);
      const {items,missing}=await catalogWords.searchWords(q);
      return {...local(items),missing};
    }},
    {key:"tools",title:"扩展词库",read:extensions},
    {key:"lora",title:"本地 LoRA",read:installed},
    {key:"r18",title:"R18 标签",read:privateWords}
  ];

  // Reuse the first response when Enter follows a suggestion request. Older
  // lookups may finish, but only their own dropdown or results can consume them.
  function lookup(q) {
    const data={}, errors=[];
    const session={q,data,errors};
    session.ready=Promise.all(sources.map(async source=>{
      try {
        data[source.key]=await (source.fetch ? source.fetch(q,1,"all") : source.read(q));
        if (data[source.key].missing?.length) errors.push(...data[source.key].missing);
      } catch {
        errors.push(source.title);
        data[source.key]=local([]);
      }
      if (pending===session) suggest(session);
    }));
    return session;
  }

  function dismiss() {
    clearTimeout(timer);
    pending=null;
    active=-1;
    panel.hidden=true;
    field.setAttribute("aria-expanded","false");
    field.removeAttribute("aria-activedescendant");
    list.replaceChildren();
  }

  function suggest({q,data}) {
    // Don't move a highlighted suggestion while another source finishes loading.
    if (active>0) return;
    const rows=[], seen=new Set();
    function option(text,hint,query,scope,kind="auto") {
      const key=kind+"|"+scope+"|"+query;
      if (seen.has(key) || rows.length>=9) return;
      seen.add(key);
      const row=button("global-hit","",()=>find(query,scope,false,kind));
      row.id="global-option-"+rows.length;
      row.tabIndex=-1;
      row.dataset.scope=scope;
      row.setAttribute("role","option");
      row.setAttribute("aria-selected",String(rows.length===active));
      row.onmousedown=e=>e.preventDefault();
      row.append(node("span","",text),node("small","",hint));
      rows.push(row);
    }
    option("搜索「"+q+"」","全部分类 ↵",q,"all");
    for (const {row,zh,path} of data.words?.items.slice(0,3) || []) {
      const en=row.raw.replace(/\\([()])/g,"$1");
      option(zh===en ? en : zh+" · "+en,"词条 · "+path[0],en,"all","words");
    }
    for (const item of data["work-styles"]?.items.slice(0,2) || []) {
      option(item.name,item.library+" · "+item.parts[0],item.name,"work-styles");
    }
    for (const tag of data.catalog?.items.slice(0,3) || []) {
      option(displayName(tag),groupNames[tag.type],tag.type==="artist" ? "@"+tag.name : tag.name,tag.type,"cards");
    }
    for (const item of data.tools?.items.slice(0,2) || []) {
      option(toolsLibrary.caption(item,item.parts).join(" · "),item.library,item.name,"tools");
    }
    if (data.lora?.total) option(data.lora.items[0],"本地 LoRA",data.lora.items[0],"lora");
    if (data.r18?.total) option(q,"R18 · "+data.r18.total,q,"r18");
    list.replaceChildren(...rows);
    panel.hidden=false;
    field.setAttribute("aria-expanded","true");
  }

  function syncField() {
    clear.hidden=!field.value;
    byId("searchShortcut").hidden=!!field.value;
  }
  function schedule() {
    if (root.hidden) return;
    dismiss();
    syncField();
    const q=field.value.trim();
    if (!q) return exit();
    suggest({q,data:{}});
    timer=setTimeout(()=>{
      pending=results?.session.q===q ? results.session : lookup(q);
      suggest(pending);
    },180);
  }

  function category(name,count,id,host,selected,choose) {
    if (!count && id!=="all") return;
    const item=button("","",choose);
    item.dataset.scope=id;
    item.setAttribute("aria-pressed",String(selected));
    item.setAttribute("aria-controls","globalGrid");
    item.append(node("span","",name),node("small","",count.toLocaleString()));
    host.append(item);
  }

  // Categories and content types are independent. Keep the same lookup when
  // switching between single terms and material cards within a category.
  function categories(view) {
    const {data}=view.session;
    const cards=data.catalog.total+data.tools.total+data["work-styles"].total;
    const groups=view.groups=new Map([["all",{cards,words:data.words.items}]]);
    for (const id of [...native,"expression"]) {
      groups.set(id,{cards:data.catalog.matches?.[id] || 0,words:[]});
    }
    for (const record of data.words.items) groups.get(wordScope(record))?.words.push(record);
    tabs.replaceChildren();
    const add=(id,name,count)=>category(name,count,id,tabs,view.scope===id,()=>{
      if (view.scope===id) return;
      view.scope=id;
      view.library="";
      updateTabs(view);
      showResults(view);
    });
    for (const [id,group] of groups) {
      const count=group.cards+group.words.length;
      if (id==="all" && !count && data.lora.total) continue;
      add(id,id==="all" ? "全部分类" : id==="expression" ? "表情" : groupNames[id],count);
    }
    add("work-styles","作品画风",data["work-styles"].total);
    add("tools","扩展词库",data.tools.total);
    add("lora","本地 LoRA",data.lora.total);
    // Keep the existing separate sheet out of combined results.
    add("r18","R18 标签",data.r18.total);
    if (!tabs.querySelector('[aria-pressed="true"]')) {
      view.scope=tabs.firstElementChild?.dataset.scope || "all";
      view.library="";
    }
    const counts=new Map();
    for (const row of data.tools.items) counts.set(row.library,1+(counts.get(row.library)||0));
    libraries.replaceChildren();
    for (const [name,count] of counts) category(name,count,name,libraries,false,()=>{
      if (view.library===name) return;
      view.library=name;
      updateTabs(view);
      showResults(view);
    });
    updateTabs(view);
  }

  function contentType(view) {
    kinds.replaceChildren();
    const group=view.groups.get(view.scope);
    if (!group || (!group.cards && !group.words.length)) return;
    const {cards,words}=group;
    const exact=toolsLibrary.searchKey(view.session.q);
    const preferWords=view.kind==="words" || (view.kind==="auto" && words[0]?.names.includes(exact));
    const active=words.length && (!cards || preferWords) ? "words" : "cards";
    for (const [id,label,count] of [["cards","素材卡",cards],["words","词条",words.length]]) {
      const tab=button("",label,()=>{
        if (active===id) return;
        view.kind=id;
        updateTabs(view);
        showResults(view);
        kinds.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
      });
      tab.dataset.kind=id;
      tab.setAttribute("aria-pressed",String(active===id));
      tab.setAttribute("aria-controls","globalGrid");
      tab.append(node("small","",count.toLocaleString()));
      tab.disabled=!count;
      kinds.append(tab);
    }
    return active;
  }

  function updateTabs(view) {
    if (view.scope==="tools" && !view.library) {
      view.library=libraries.firstElementChild?.dataset.scope || "";
    }
    for (const item of tabs.children) item.setAttribute("aria-pressed",String(item.dataset.scope===view.scope));
    for (const item of libraries.children) item.setAttribute("aria-pressed",String(item.dataset.scope===view.library));
    libraries.hidden=view.scope!=="tools" || libraries.childElementCount<=1;
    grid.dataset.scope=view.scope;
    const {data}=view.session;
    const kind=contentType(view);
    grid.classList.toggle("compare",kind==="cards" && artistView.paired() &&
      (view.scope==="artist" || (view.scope==="all" && !!data.catalog.matches?.artist)));
    view.sections=[];
    for (const source of sources) {
      const key=source.key;
      if (kind==="words") {
        if (key==="words") {
          const first=local(view.groups.get(view.scope).words);
          view.sections.push({source,first,total:first.total,examples:first.items.some(r=>catalogExamples.example(r.row))});
        }
        continue;
      }
      if (key==="words") continue;
      const nativeTab=key==="catalog" && native.includes(view.scope);
      if (view.scope==="all" ? key==="r18" || key==="lora" : key!==view.scope && !nativeTab) continue;
      let first=data[key], total=nativeTab ? first.matches?.[view.scope] : first.total;
      if (key==="tools" && view.scope==="tools" && view.library) {
        first=local(first.items.filter(row=>row.library===view.library));
        total=first.total;
      }
      if (key==="tools") first=local(first.items.map(catalogExamples.cardRow));
      if (total) view.sections.push({source,first,total,group:nativeTab && total!==first.total ? view.scope : "all"});
    }
    view.total=view.sections.reduce((n,g)=>n+g.total,0);
  }

  // A row may cross a source or a server-page boundary. Return it in source
  // order regardless of completion order, keeping the combined grid dense.
  function reader(view) {
    const parts=view.sections.map(({source,first,total,group})=>{
      const read=source.fetch ? browsePages(size,group==="all" ? first : null,
        (n,signal)=>source.fetch(view.session.q,n,group,signal)) : (a,b)=>first.items.slice(a,b);
      return {key:source.key,total,read};
    });
    function read(start,end) {
      let offset=0;
      const jobs=[];
      for (const section of parts) {
        if (start<offset+section.total && end>offset) {
          const chunk=section.read(Math.max(0,start-offset),Math.min(section.total,end-offset));
          const wrap=rows=>rows.map(item=>({key:section.key,item}));
          jobs.push(chunk.then ? chunk.then(wrap) : wrap(chunk));
        }
        offset+=section.total;
      }
      return jobs.some(p=>p.then) ? Promise.all(jobs).then(rows=>rows.flat()) : jobs.flat();
    }
    const catalog=parts.find(p=>p.key==="catalog");
    if (catalog) {
      read.positions=catalog.read.positions;
      catalog.read.onPositions=positions=>{
        read.positions=positions;
        read.onPositions?.(positions);
      };
    }
    let offset=0;
    for (const section of view.sections) {
      if (section.source.key==="tools") {
        const start=offset;
        read.toolAt=i=>section.first.items[i-start]?.id;
        break;
      }
      offset+=section.total;
    }
    read.dispose=()=>parts.forEach(p=>p.read.dispose?.());
    return read;
  }

  function card(key,item,active) {
    switch (key) {
      case "catalog":
        rememberLabels(item.tooltip_zh);
        return item.type==="artist" ? artistView.card(item,true) : createTagCard(item);
      case "work-styles":
      case "tools": return toolsLibrary.card(item,grid);
      case "words": return catalogWords.choice(item,active,grid);
      case "r18": return r18Library.card(item,grid);
      case "lora": {
        const tile=button("search-lora","",()=>window.animaLoras.openLocal(item));
        tile.innerHTML=studioIcon("layers");
        tile.append(node("strong","",item),node("small","","查看本地 LoRA"));
        return tile;
      }
    }
  }

  function showResults(view) {
    flow.clear();
    artistView.clearSearchCards();
    const label="共 "+view.total.toLocaleString()+" 项";
    byId("searchTotal").textContent=byId("searchPageInfo").textContent=label;
    if (!view.total) {
      const empty=node("div","grid-loading empty-catalog","没有匹配的结果");
      if (view.scope==="all" && view.session.data.r18.total) {
        empty.append(button("","查看 R18 分类",()=>tabs.querySelector('[data-scope="r18"]').click()));
      }
      grid.removeAttribute("aria-busy");
      grid.replaceChildren(empty);
      return;
    }
    const read=reader(view);
    flow.show({
      total:view.total,read,
      sections:view.sections.map(({source,total,examples})=>({
        title:view.sections.length>1 ? source.title : "",total,words:source.key==="words",examples
      })),
      prepare:highlightedPromptWords,
      previews:()=>view.sections.flatMap(({source,first})=>
        source.key==="words" ? first.items.map(r=>catalogExamples.example(r.row)).filter(Boolean) :
        ["tools","work-styles"].includes(source.key) ? first.items.filter(row=>row.preview) : []),
      warm:(a,b)=>{ Promise.resolve(read(a,b)).catch(()=>{}); },
      estimate(first,width,pair) {
        for (const section of view.sections) {
          if (first<section.total) {
            if (section.source.key==="r18") return 80;
            if (section.source.key==="lora") return 122;
            return cardHeight(section.source.key==="catalog" ? view.scope : section.source.key,width,pair);
          }
          first-=section.total;
        }
      },
      card({key,item},active) {
        const tile=card(key,item,active);
        tile.dataset.searchSource=key;
        return tile;
      },
      sync(row) {
        syncTooltipWords(row);
        if (view.scope==="r18") r18Library.sync();
      },
      drop:artistView.drop
    });
  }

  function exit() {
    dismiss();
    composing=false;
    field.value="";
    syncField();
    if (!results) return;
    results=null;
    flow.clear();
    artistView.clearSearchCards();
    grid.replaceChildren();
    delete grid.dataset.scope;
    kinds.replaceChildren();
    tabs.replaceChildren();
    libraries.replaceChildren();
    page.hidden=true;
    document.querySelector(".collection").hidden=false;
  }

  async function find(text,scope="all",renew=false,kind="auto") {
    if (root.hidden) return;
    const q=text.trim();
    if (!q) return exit();
    const session=!renew && pending?.q===q ? pending : lookup(q);
    dismiss();
    dismissChoices();
    closeWorkMenu();
    field.value=q;
    syncField();
    if (!results) {
      document.querySelector(".collection").hidden=true;
      page.hidden=false;
    }
    flow.clear();
    const view=results={session,scope,kind,library:""};
    kinds.replaceChildren();
    byId("searchTitle").textContent="“"+q+"” 的搜索结果";
    status.textContent="正在搜索…";
    tabs.replaceChildren();
    libraries.hidden=true;
    grid.replaceChildren();
    grid.scrollTop=0;
    grid.setAttribute("aria-busy","true");
    page.querySelector("footer").hidden=true;
    await session.ready;
    if (results!==view) return;
    status.textContent=session.errors.length ? "暂时无法读取 "+session.errors.join("、") : "";
    categories(view);
    page.querySelector("footer").hidden=false;
    showResults(view);
  }

  browseZoom.bind(zoom,grid,flow);
  byId("searchBack").onclick=exit;
  clear.onclick=()=>{exit();field.focus();};
  field.addEventListener("compositionstart",()=>{composing=true;dismiss();});
  field.addEventListener("compositionend",()=>{composing=false;schedule();});
  field.addEventListener("input",event=>{if (!composing && !event.isComposing) schedule();});
  field.addEventListener("keydown",event=>{
    if (event.isComposing || composing || event.keyCode===229) return;
    if (event.key==="Escape") {
      event.preventDefault();
      if (!panel.hidden) dismiss();
      else exit();
    } else if (event.key==="Enter") {
      event.preventDefault();
      if (active>=0 && list.children[active]) list.children[active].click();
      else find(field.value);
    } else if (event.key==="Tab") dismiss();
    else if (!panel.hidden && ["ArrowDown","ArrowUp"].includes(event.key)) {
      event.preventDefault();
      const rows=list.children, delta=event.key==="ArrowDown" ? 1 : -1;
      active=active<0 ? delta===1 ? 0 : rows.length-1 : (active+delta+rows.length)%rows.length;
      for (const row of rows) row.setAttribute("aria-selected",String(row===rows[active]));
      field.setAttribute("aria-activedescendant",rows[active].id);
      rows[active].scrollIntoView?.({block:"nearest"});
    }
  });
  function leave(event) {
    if (root.contains(event.target)) return;
    if (!panel.hidden) dismiss();
  }
  document.addEventListener("pointerdown",leave);
  document.addEventListener("focusin",leave);
  // A local LoRA install should not requery other sources or move the grid.
  loraInventory.subscribe(()=>{
    for (const session of new Set([pending,results?.session])) {
      if (!session?.data.lora) continue;
      const revision=session.loraRevision=(session.loraRevision || 0)+1;
      const current=()=>revision===session.loraRevision && (pending===session || results?.session===session);
      session.ready.then(async()=>{
        if (!current()) return;
        const data=await installed(session.q);
        if (!current()) return;
        session.data.lora=data;
        if (pending===session) suggest(session);
        if (results?.session!==session) return;
        const before=results.scope, top=grid.scrollTop;
        categories(results);
        if (before!==results.scope || before==="lora" || before==="all") {
          showResults(results);
          grid.scrollTop=top;
        }
      }).catch(()=>{ if (current() && results?.session===session) status.textContent="更新搜索结果失败，请重新搜索"; });
    }
  });
  return {find,exit,refresh(){if(results) find(results.session.q,results.scope,true,results.kind);}};
})();
