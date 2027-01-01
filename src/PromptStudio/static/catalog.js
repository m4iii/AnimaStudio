// Text libraries have their own searches and filters. None is a source
// of random image cards, and only the adult library changes the safe prefix.
function isWordView(group = state.activeGroup) {
  return group.startsWith("words-");
}

function catalogParent(group = state.activeGroup) {
  if (group==="work-styles") return "artist";
  return group==="expression" ? "action" : group.replace(/^words-/,"");
}

function hasWordView(group) {
  return typeof catalogWords!=="undefined" && ["artist","character","clothing","scene","action","all"].includes(group);
}

function textLibrary(group = catalogView()) {
  if (group==="words-source") return allMaterials.sourceWords;
  if (isWordView(group)) return catalogWords;
  if (group === "work-styles") return workStyles;
  if (group === "expression") return expressionLibrary;
  if (group === "tools") return toolsLibrary;
  if (group === "my_tags") return toolsLibrary.personal;
  if (group === "r18") return r18Library;
  return null;
}

function catalogButton() {
  return Object.assign(document.createElement("button"),{type:"button"});
}

function renderGroups(){
  els.groupTabs.replaceChildren();
  const labels = groupNames;
  const current = catalogParent();
  els.tagGrid.classList.toggle("combined-materials",typeof allMaterials!=="undefined" &&
    (catalogView()==="all" || !!allMaterials.combinedGroup()));
  if (current!=="tools") byId("toolSources").hidden = true;
  const modes = byId("actionModes");
  const action = current==="action", expression = state.activeGroup==="expression";
  const showViews = !expression && hasWordView(current);
  modes.hidden = !action && !showViews;
  modes.setAttribute("aria-label",labels[current]+"子分类");
  state.catalogViews[current] = state.activeGroup;
  if (action && !expression) state.poseView = state.activeGroup;
  byId("actionSubjects").hidden = !action;
  for (const button of modes.querySelectorAll("[data-action-view]")) {
    button.setAttribute("aria-pressed",String(button.dataset.actionView===(expression ? "expression" : current)));
  }
  const views = byId("catalogViews");
  views.hidden = !showViews;
  views.classList.toggle("segmented",!action);
  views.setAttribute("aria-label",action ? "动作姿势的浏览方式" : "浏览内容");
  const workButton = modes.querySelector('[data-catalog-view="work-styles"]');
  const works = state.activeGroup==="work-styles";
  workButton.hidden = current!=="artist";
  workButton.setAttribute("aria-pressed",String(works));
  const cards = modes.querySelector('[data-catalog-view="cards"]');
  cards.textContent = action ? "图卡" : current==="artist" ? "画师" : "素材卡";
  cards.title = current==="all" ? "一次选择整组提示词" : action ? "带预览图的姿势组合" : cards.textContent;
  cards.setAttribute("aria-pressed",String(state.activeGroup===current));
  const words = modes.querySelector('[data-catalog-view="words"]');
  words.title = current==="all" ? "逐个选择提示词，保留原有权重" :
    action ? "按动作部位和行为查找独立词条" : "按分类查看中英文词条和社区参考图";
  delete words.dataset.matchQuery;
  words.textContent = "词条";
  words.setAttribute("aria-pressed",String(isWordView()));
  // The catalog already puts All before the individual material types.
  const groups = [...state.groups,{id:"tools"},{id:"my_tags"},{id:"r18"}];
  for (const group of groups) {
    const button=catalogButton();
    button.dataset.group = group.id;
    button.type = "button";
    button.textContent = labels[group.id] || group.label;
    if (group.id === "tools") {
      button.title = "Anima Tools · 社区词库";
    } else if (group.id === "my_tags") {
      button.title = "我的 Tag · 个人提示词预设";
    } else if (group.id === "r18") {
      button.title = "R18 · 仅限成人的中英文字词表";
    } else {
      const count = document.createElement("span");
      const total=group.id==="all" && typeof allMaterials!=="undefined" ? state.combinedTotal : group.count;
      count.textContent = total?.toLocaleString() ?? "";
      button.title = total==null ? button.textContent : button.textContent + " · " + count.textContent + " 项";
      button.append(count);
    }
    button.setAttribute("aria-pressed", String(group.id === current));
    button.className = group.id === current ? "active" : "";
    button.addEventListener("click", () => {
      if (current==="all" && group.id==="all" && allBranch())
        return switchCatalogGroup(state.activeGroup,state.query,null);
      switchCatalogGroup(state.catalogViews[group.id] || group.id);
    });
    els.groupTabs.appendChild(button);
  }
  if (els.groupTabs.scrollWidth>els.groupTabs.clientWidth) {
    const active = els.groupTabs.querySelector(".active");
    if (active) {
      const rect = active.getBoundingClientRect(), bar = els.groupTabs.getBoundingClientRect();
      els.groupTabs.scrollLeft += Math.min(0,rect.left-bar.left) + Math.max(0,rect.right-bar.right);
    }
  }
}

byId("actionModes").addEventListener("click", event => {
  const mode = event.target.closest("[data-catalog-view]")?.dataset.catalogView;
  if (mode==="cards") return switchCatalogGroup(catalogParent());
  if (mode==="work-styles") return switchCatalogGroup(mode);
  if (mode==="words") {
    const transfer = state.activeGroup!=="action" || event.target.closest("[data-catalog-view]").dataset.matchQuery===state.query;
    if (!isWordView()) switchCatalogGroup("words-"+catalogParent(),transfer && state.query || undefined);
    return;
  }
  const view = event.target.closest("[data-action-view]")?.dataset.actionView;
  if (!view) return;
  if (view==="action") return switchCatalogGroup(state.poseView);
  const transfer = view==="expression" && state.activeGroup!=="expression" &&
    !state.total && expressionLibrary.count(state.query);
  switchCatalogGroup(view, transfer ? state.query : undefined);
});

// All owns independent filter/search state, but delegates data, facets and
// rendering to exactly the same section as the corresponding top-level tab.
const allBranches = new Map();
function allBranch(group=state.activeGroup) {
  return allBranches.get(group);
}
function catalogView(group=state.activeGroup) {
  return allBranch(group)?.group || group;
}
function catalogSortKey() {
  const branch=allBranch();
  return state.activeGroup+(branch ? "."+branch.group+"."+(branch.source || "") : "");
}

function switchCatalogGroup(group,query,branch,choice) {
  dismissChoices();
  clearTimeout(els.searchInput._timer);
  if (state.activeGroup===group && query===undefined && branch===undefined) return;
  if ((group==="expression" || isWordView(group)) && query && !state.total) state.query="";
  const previous=state.activeGroup, oldView=catalogView();
  state.filtersByGroup[previous]=cloneFilters(state.filters);
  state.queriesByGroup[previous]=state.query;
  let anchor=0;
  if (branch!==undefined) {
    if (branch) allBranches.set(group,{...branch,anchor:allBranch(group)?.anchor ?? catalogFlow.index(),query});
    else {
      const was=allBranch(group);
      if (was?.query===query) anchor=was.anchor;
      allBranches.delete(group);
    }
    state.filtersByGroup[group]={};
  }
  const view=catalogView(group);
  if (textLibrary(oldView) || textLibrary(view) || branch!==undefined) {
    els.tagGrid.replaceChildren();
    const cards=["tools","my_tags","work-styles"].includes(view);
    els.tagGrid.classList.toggle("text-library",!!textLibrary(view) && !cards);
    els.tagGrid.classList.toggle("tools-library",cards);
    els.tagGrid.classList.toggle("catalog-words",isWordView(view));
    els.tagGrid.setAttribute("aria-label",allBranch(group)?.title || (isWordView(view) ? groupNames[catalogParent(view)]+"词条" :
      ({"work-styles":"作品画风",tools:"扩展词库",my_tags:"我的 Tag",r18:"R18 中英标签",expression:"表情标签"})[view] || "预览列表"));
  }
  if (group === "tools" && catalogParent()!=="all") toolsLibrary.reset();
  if (group === "my_tags" || (typeof allMaterials!=="undefined" && catalogParent(group)==="all" && catalogParent()!=="all"))
    toolsLibrary.personal.reset();
  state.activeGroup = group;
  state.filters = cloneFilters(state.filtersByGroup[group]);
  if (group==="action") delete state.filters.trait;
  if (isWordView(group) && query && query!==state.queriesByGroup[group]) state.filters={};
  // A cross-section search promises matches. Drop only incompatible expression filters.
  if (choice) setFacetChoice(choice.field,choice.value);
  if (group==="expression" && query && state.filters.expressionKind?.size &&
      !expressionLibrary.count(query,state.filters.expressionKind)) state.filters={};
  state.query = query ?? state.queriesByGroup[group] ?? "";
  state.queriesByGroup[group] = state.query;
  els.searchInput.value = state.query;
  renderGroups();
  updateFilterControls();
  updateRandomFilterHint();
  const sidebar=els.facetFilters;
  const target=branch && [...sidebar.querySelectorAll("[data-all-section]")].find(s=>s.dataset.allSection===branch.title);
  const offset=target && target.getBoundingClientRect().top-sidebar.getBoundingClientRect().top;
  loadFacets(branch!==undefined ? sidebar.scrollTop : 0,offset);
  loadTags(anchor);
}

function cloneFilters(filters={}) {
  const clone={};
  for (const facet of Object.keys(filters ?? {})) {
    const values=filters[facet];
    const value=Array.from(values || []).at(-1);
    if (value) clone[facet]=new Set([value]);
  }
  return clone;
}

function defaultSortForGroup(group = catalogView()) {
  const configured=state.defaultSorts[group];
  if (configured) return configured;
  const [first]=sortOptionsForGroup(group);
  return first?.id || "";
}

function sortOptionsForGroup(group = catalogView()) {
  const choices=state.sortOptions[group];
  return choices ?? [];
}

function updateFilterControls(){
  catalogSort.sync();
  artistView.syncFilters();
}

function getFilterSet(facet){
  return state.filters[facet] ||= new Set();
}

// Preserve the filter API format. A field owns at most one choice, including
// when restoring an older link. An empty value clears only this field.
function setFacetChoice(facet,value) {
  const selected=getFilterSet(facet);
  if (selected.size===Number(!!value) && (!value || selected.has(value))) return false;
  selected.clear();
  if (value) selected.add(value);
  return true;
}

async function loadFacets(position=0,offset) {
  const facetSeq = ++state.facetSeq;
  state.facetData = null;
  state.sidebarCounts = null;
  els.facetFilters.refreshScope = null;
  const search=byId("filterSearch");
  search.value="";
  search.oninput=null;
  byId("facetLookup").hidden = true;
  els.facetFilters.replaceChildren();
  if (!allBranch() && catalogParent()==="all" && typeof allMaterials!=="undefined") {
    // Both modes build the category list from the same buckets as the grid.
    byId("filterSearch").value="";
    return;
  }
  try {
    const library = textLibrary();
    const data = library ? await (library.loadView?.() ?? library.load()) :
      (allBranch() && allMaterials.combinedGroup()) || await api("/api/facets?group=" + encodeURIComponent(catalogView()) + "&sidebar=1");
    if (facetSeq === state.facetSeq) {
      if (library?.facets) {
        state.facetData = data;
        renderFacetFilters(library.facets(data,state.filters));
        // The library may have pruned saved categories that no longer exist.
        artistView.syncFilters();
      } else renderFacetFilters(data.facets || []);
      if (allBranch()) {
        const sidebar=els.facetFilters;
        const host=sidebar.querySelector(".is-current");
        sidebar.scrollTop=position;
        if (host) {
          const top=host.getBoundingClientRect().top-sidebar.getBoundingClientRect().top;
          const inset=sidebar.querySelector("[data-all-overview]")?.offsetHeight || 0;
          const wanted=Math.max(inset,Math.min(offset ?? inset,sidebar.clientHeight-110));
          sidebar.scrollTop+=top-wanted;
          const picked=host.querySelector('details .facet-option.selected:not([hidden])');
          if (picked && sidebar.clientHeight>0) {
            const bottom=picked.getBoundingClientRect().bottom-sidebar.getBoundingClientRect().bottom;
            if (bottom>0) sidebar.scrollTop+=bottom+8;
          }
        }
      }
    }
  } catch (error) {
    if (facetSeq === state.facetSeq) {
      els.facetSidebar.hidden = !allBranch();
      announce(error.message);
    }
  }
}

function filterKey(value) {
  return String(value).normalize("NFKC").toLowerCase().replace(/[\s_./·:()!-]+/g,"");
}

const indexedSidebars = new Set(["artist","character","clothing","scene","action"]);
const facetNames = {
  gender:"性别与主体",hair:"发色",eye:"瞳色",series:"所属作品",
  browseTopic:"素材分类",expressionKind:"表情分类"
};

// Directories whose parent is itself a single available filter. The flat
// values are still the real catalog keys, so existing selections remain valid.
function groupedFacetValues(values, groups, keyFor=option=>option.value) {
  const remaining = new Map(values.map(option=>[keyFor(option),option]));
  const result = [];
  for (const [name,en,keys] of groups) {
    const children = keys.map(key=>remaining.get(key)).filter(Boolean);
    if (!children.length) continue;
    for (const key of keys) remaining.delete(key);
    if (children.length===1) {
      const option=children[0];
      result.push({...option,label:name,aliases:[...(option.aliases||[]),option.label,en]});
      continue;
    }
    const members=children.map(option=>option.value);
    const count=children.reduce((n,option)=>n+option.count,0);
    result.push({value:name,label:name,count,members,aliases:[en]});
    for (const option of children) result.push({...option,parent:name});
  }
  return [...result,...remaining.values()];
}

const poseMembers = new Map();
let poseDirectory=[];
function poseFacet(field,register=true) {
  const values=groupedFacetValues(field.values,poseDirectory,item=>item.value.split(" (")[0]);
  if (register) poseMembers.clear();
  for (const item of values) {
    if (register && item.members) poseMembers.set(item.value,item.members);
    if (item.parent && item.value.startsWith("多人互动 (")) item.label="双人与多人 (Interaction)";
    if (item.parent && item.value.startsWith("日常行为 (")) item.label="日常活动 (Daily actions)";
  }
  return {...field,values,searchable:true,flat:true};
}

function sidebarCounts() {
  const view=catalogView();
  if (view==="expression") {
    const rows = expressionLibrary.matches(state.query);
    const counts = new Map([["",rows.length]]);
    for (const row of rows) counts.set(row.group,(counts.get(row.group)||0)+1);
    return {expressionKind:counts};
  }
  if (view==="words-action" && state.facetData) {
    return catalogWords.actionCounts(state.facetData,state.query,facetValue("termCategory"));
  }
  if (isWordView(view) && state.facetData && !["words-all","words-source"].includes(view)) {
    return catalogWords.counts(state.facetData,state.query,state.filters);
  }
  return state.sidebarCounts;
}

// Several visual groups may share a single field, e.g. all clothing categories.
function directoryRows(field) {
  const values = field.values.filter(v=>v.value!=="");
  if (!field.buckets) return values.length ? [{...field,values}] : [];
  const rest = new Map(values.map(v=>[v.value,v]));
  const rows = [];
  for (const [name,keys] of Object.entries(field.buckets)) {
    const values = [];
    for (const key of keys || []) {
      if (!rest.has(key)) continue;
      values.push(rest.get(key));
      rest.delete(key);
    }
    if (values.length) rows.push({...field,cluster:name,label:name,values,collapsed:true});
  }
  if (rest.size) rows.push({...field,cluster:field.label,values:[...rest.values()],collapsed:true});
  return rows;
}

function renderFacetFilters(facets=[]) {
  els.facetFilters.replaceChildren();
  const visible = facets.filter(f => f.total || facetValue(f.id))
    .map(f=>catalogView()==="action" && f.id==="category" ? poseFacet(f) : f);
  els.facetSidebar.hidden = !visible.length && !allBranch();
  byId("facetLookup").hidden = !visible.length;
  els.facetFilters.refreshScope = null;
  if (!visible.length) {
    if (allBranch()) allMaterials.mount();
    artistView.updateTools();
    return;
  }
  const groups = new Map();
  const fields = [];
  const rows = visible.flatMap(directoryRows);
  const primary=visible[0], ids=visible.map(field=>field.id);
  // The scope row is shared by all fields. It never participates in field counts.
  const allRow=document.createElement("div");
  allRow.className="facet-scope";
  renderFacetOptions(primary.id,[{value:"",label:"全部",count:primary.values.find(v=>v.value==="")?.count ?? primary.allCount}],allRow);
  const all=allRow.firstElementChild;
  all.classList.add("facet-all");
  all.title="清空左侧筛选，保留当前搜索和排序";
  all.setAttribute("aria-label","全部，"+all.title);
  if (allBranch()) {
    all.firstElementChild.textContent="清除";
    all.title="清除当前分类的筛选";
    all.setAttribute("aria-label",all.title);
  }
  els.facetFilters.append(allRow);
  const scope = ["tools","words-source"].includes(catalogView()) ?
    catalogView()+"."+toolsLibrary.singleSource() : catalogView();
  let filtering = false;

  // A disclosure may contain several independent one-choice rows.
  function mountGroup(facet, label) {
    const name = facet.cluster || facet.section || facet.id;
    if (groups.has(name)) return groups.get(name);
    const section = document.createElement("details");
    const key = "anima.catalog.facet.v1."+scope+"."+name;
    let open = !groups.size || (facet.cluster ?
      facet.values.some(item=>item.value===facetValue(facet.id)) :
      visible.some(f=>(f.section || f.id)===name && facetValue(f.id)));
    try {
      const stored = localStorage.getItem(key);
      if (stored !== null) open = stored === "1";
    } catch {}
    const inline=allBranch() && facet.id===primary.id && !facet.cluster && !facet.section;
    if (inline) open=true;
    if (allBranch() && facet.values.some(item=>item.value===facetValue(facet.id)
        || item.members?.includes(facetValue(facet.id)))) open=true;
    const body = document.createElement("div");
    const group = {section,body,open};
    groups.set(name,group);
    section.addEventListener("toggle",()=>{
      if (filtering || group.open === section.open) return;
      group.open = section.open;
      try { localStorage.setItem(key,section.open ? "1" : "0"); } catch {}
    });
    section.className = inline ? "facet-section inline-primary" : "facet-section";
    section.dataset.facet = facet.id;
    if (facet.cluster) section.dataset.directoryGroup = facet.cluster;
    const heading = document.createElement("summary");
    heading.hidden=!!inline;
    heading.className = "facet-heading";
    heading.innerHTML = '<span>'+escapeHtml(label)+'</span>'+studioIcon("down");
    heading.title = facet.hint || "展开或收起" + label;
    body.className = "facet-body";
    section.append(heading,body);
    els.facetFilters.append(section);
    return group;
  }

  for (const facet of rows) {
    const label = facet.cluster || (facet.id==="termLibrary" ? "词条分类" :
      facetNames[facet.id] || facet.label);
    const options=Object.assign(document.createElement("div"),{className:"facet-options"});
    options.setAttribute("data-facet-options",facet.id);
    options.setAttribute("role","group");
    options.setAttribute("aria-label",label+"，单选");
    renderFacetOptions(facet.id,facet.values,options);
    const buttons = [...options.querySelectorAll("[data-facet-option]")];
    if (allBranch() && facet.id===primary.id && !facet.cluster) {
      for (const button of buttons) {
        const label=button.dataset.label;
        const caption=allMaterials.shortLabel(label);
        if (caption!==label && !button._members) {
          button.firstElementChild.textContent=caption;
          button.title=label;
        }
      }
    }
    const field = {id:facet.id,options,buttons,label:filterKey(label),section:filterKey(facet.section || "")};
    field.tree=buttons.some(button=>button._members);
    if (field.tree) options.classList.add("facet-tree");
    fields.push(field);
    const group = mountGroup(facet,facet.section || label);
    field.group = group;
    if (facet.section) {
      const title = document.createElement("div");
      title.className = "facet-subtitle";
      title.textContent = label;
      field.title = title;
      group.body.append(title);
    }
    group.body.append(options);
  }

  const search = byId("filterSearch");
  search.value = "";
  search.dataset.facetSearch = state.activeGroup;
  const empty = document.createElement("span");
  empty.className = "facet-empty";
  empty.textContent = "没有匹配的选项";
  empty.setAttribute("role","status");
  empty.hidden = true;
  els.facetFilters.append(empty);

  function showTree(buttons,selected,query) {
    const activeParent=buttons.find(b=>b.dataset.value===selected)?.dataset.parent || selected;
    const hits = new Set(), parents = new Set();
    if (query) {
      for (const b of buttons) {
        if (!b._searchTerms.includes(query)) continue;
        hits.add(b.dataset.value);
        if (b.dataset.parent) parents.add(b.dataset.parent);
      }
    }
    let count=0;
    for (const button of buttons) {
      const {value,parent}=button.dataset;
      const match=query ? hits.has(value) || parents.has(value) || hits.has(parent) :
        !parent || parent===activeParent;
      button.hidden=!match;
      if (button._members) {
        button.setAttribute("aria-expanded",String(query ? hits.has(value) || parents.has(value) : value===activeParent));
        button.classList.toggle("in-branch",value===activeParent);
      }
      if (!button.hidden) count++;
    }
    return count;
  }

  function showOptions(resetScroll) {
    const query = filterKey(search.value);
    filtering = !!query;
    all.hidden=filtering;
    allRow.hidden=filtering || (!!allBranch() && !ids.some(id=>facetValue(id)));
    const exact = query && fields.some(f=>f.buttons.some(b=>b._exactTerms?.includes(query)));
    const shown = new Set();
    let matches = 0;
    for (const {id,group,title,label,section,options,buttons,tree} of fields) {
      let count = 0;
      const selected = facetValue(id);
      const byGroup = query && (label.includes(query) || section.includes(query));
      if (tree) {
        count=showTree(buttons,selected,byGroup ? "" : query);
        options.hidden=!count;
        if (count && group) shown.add(group);
        matches+=count;
        continue;
      }
      for (const button of buttons) {
        const value = button.dataset.value;
        const match = !query || (exact ? button._exactTerms?.includes(query) :
          (byGroup && value) || button._searchTerms.includes(query));
        const hidden = !match || (button._precise && value!==selected && query!==filterKey(value));
        if (button.hidden !== !!hidden) button.hidden = !!hidden;
        if (!hidden) count++;
      }
      if (title) title.hidden = !count;
      options.hidden = !count;
      if (count && group) shown.add(group);
      if (resetScroll) options.scrollTop = 0;
      matches += count;
    }
    for (const group of groups.values()) {
      group.section.hidden = !shown.has(group);
      // A temporary search must never overwrite the user's open/closed preference.
      group.section.open = filtering ? shown.has(group) : group.open;
    }
    empty.hidden = matches > 0;
    if (resetScroll) els.facetFilters.scrollTop = 0;
  }
  search.oninput=()=>showOptions(true);
  function mark(button,active) {
    if (button.classList.contains("selected")===active) return;
    button.classList.toggle("selected",active);
    button.setAttribute("aria-pressed",String(active));
  }
  let countKey;
  els.facetFilters.refreshScope = (refreshCounts=true) => {
    const chosen=ids.filter(id=>facetValue(id));
    mark(all,!chosen.length);
    const counts=refreshCounts ? sidebarCounts() : null;
    if (counts) {
      // The empty key excludes only *its own* selection. Never report a filtered
      // subtotal as the size of the whole tab when multiple fields are active.
      const key=JSON.stringify([state.query,facetValue("favorite"),facetValue("stars"),facetValue("collection")]);
      const total=chosen.length<=1 ? counts[chosen[0] || primary.id]?.get("") : undefined;
      if (total!=null) all.lastElementChild.textContent=total.toLocaleString();
      else if (key!==countKey) all.lastElementChild.textContent="";
      countKey=key;
    }
    for (const {id,buttons} of fields) {
      const selected=facetValue(id), row=counts?.[id];
      for (const button of buttons) {
        const value=button.dataset.value;
        mark(button,selected===value);
        if (!row) continue;
        const count=button._members && !row.has(value) ?
          button._members.reduce((n,v)=>n+(row.get(v)||0),0) : row.get(value)||0;
        const disabled=!count && value!==selected && !button._members?.includes(selected);
        if (button.disabled!==disabled) button.disabled=disabled;
        const label=count.toLocaleString();
        if (button.lastElementChild.textContent!==label) button.lastElementChild.textContent=label;
      }
    }
    showOptions(false);
  };
  all.onclick=event=>{
    event.stopPropagation();
    if (!ids.some(id=>facetValue(id))) return;
    for (const id of ids) state.filters[id]?.clear();
    updateFacetSelection(primary.id,"",true);
  };
  els.facetFilters.refreshScope();
  if (allBranch()) allMaterials.mount();
  els.facetFilters.scrollTop = 0;
  artistView.updateTools();
}

function facetValue(facet) {
  return state.filters[facet]?.values().next().value || "";
}

function renderFacetOptions(facet,values,container){
  container.replaceChildren();
  if (values.length===0) {
    container.innerHTML = '<span class="facet-empty">没有匹配的选项</span>';
    return;
  }
  const selected = facetValue(facet);
  for (const item of values) {
    const button=catalogButton();
    button.className = `facet-option ${selected===item.value ? "selected" : ""}`;
    button.setAttribute("aria-pressed", String(selected===item.value));
    Object.assign(button.dataset,{value:item.value,label:item.label,facetOption:facet});
    if (item.members) {
      button._members=item.members;
      button.classList.add("facet-parent");
      button.setAttribute("aria-expanded","false");
    }
    if (item.parent) button.dataset.parent=item.parent;
    button._precise = item.precise;
    button._searchTerms = [item.label, item.value, ...(item.aliases || []), ...(item.search || [])]
      .map(filterKey).join("\n");
    if (facet==="gender" || (catalogView()==="clothing" && facet.startsWith("trait"))) {
      button._exactTerms = [item.value, ...item.label.split(" · "), ...(item.search || [])].map(filterKey);
    }
    const caption = document.createElement("span");
    caption.textContent = item.label;
    const bilingual = facet==="category" || facet==="expressionKind" || (facet==="termCategory" && catalogView()==="words-action");
    if (bilingual && item.value) {
      const name = facet==="category" ? item.label.match(/^(.+?)\s*\(([^()]+)\)$/) : item.label.match(/^(.+?) · (.+)$/);
      if (name) {
        caption.textContent = name[1]+" ";
        const english = document.createElement("small");
        english.lang = "en";
        english.textContent = name[2];
        caption.append(english);
        caption.className = "facet-bilingual";
        button.title = item.label;
      }
    }
    const count = document.createElement("span");
    count.textContent = item.count==null ? "" : Number(item.count).toLocaleString();
    if (item.members) {
      const arrow=document.createElement("i");
      arrow.innerHTML=studioIcon("down");
      caption.prepend(arrow);
    }
    button.append(caption,count);
    container.appendChild(button);
  }
}

function selectFacetValue(facet,value) {
  if (value && (facet==="browseTopic" || facet==="termLibrary")) return allMaterials.enter(value);
  if (facetValue(facet)===value) value="";
  if (!setFacetChoice(facet,value)) return;
  if (facet==="termCategory") state.filters.termTopic?.clear();
  if (facet==="termCategory" || facet==="termTopic") state.filters.termBranch?.clear();
  updateFacetSelection(facet,value,false);
}

function updateFacetSelection(facet,value,clearAll) {
  const hierarchical=isWordView(catalogView()) && !["words-all","words-action","words-source"].includes(catalogView());
  if (hierarchical && state.facetData && (clearAll || ["termCategory","termTopic","termBranch"].includes(facet))) {
    const sidebar = els.facetFilters, top = sidebar.scrollTop;
    const search = byId("filterSearch"), text = search.value;
    const restoreFocus = sidebar.contains(document.activeElement);
    renderFacetFilters(textLibrary().facets(state.facetData,state.filters));
    if (text) { search.value=text; search.oninput(); }
    if (restoreFocus) {
      const button = [...sidebar.querySelectorAll("[data-facet-option]")].find(b=>
        b.dataset.facetOption===facet && b.dataset.value===(value || "") && !b.hidden);
      button?.focus({preventScroll:true});
    }
    sidebar.scrollTop = top;
  } else {
    els.facetFilters.refreshScope?.(false);
  }
  artistView.syncFilters();
  updateRandomFilterHint();
  void loadTags();
}


// Browse and random selection share exactly the original API vocabulary.
function catalogFilters(filters,group=catalogView()) {
  const entries = [];
  for (const [field, choices] of Object.entries(filters || {})) {
    const id = field.startsWith("trait.") ? "trait" : field;
    for (const value of choices || []) {
      const members=group==="action" && id==="category" && poseMembers.get(value);
      for (const key of members || [value]) entries.push(id+":"+key);
    }
  }
  return entries;
}

// Only continuous groups can be used as headings. Preserve explicit sorts
// that interleave categories, showing their current scope instead.
function catalogMarkers(items,key) {
  const seen=new Set(),markers=[];
  for (const [start,item] of items.entries()) {
    const title=key(item);
    if (!title) return [];
    if (title===markers.at(-1)?.title) continue;
    if (seen.has(title)) return [];
    seen.add(title);
    markers.push({title,start});
  }
  return markers;
}
function cardSectionTitle(view) {
  if (view==="artist") return "";
  const field=facetValue("category") ? "category" : "series";
  const value=facetValue(field);
  if (!value) return groupNames[view] || "素材卡";
  const selected=els.facetFilters.querySelector('[data-facet-option="'+field+'"][aria-pressed="true"]');
  const label=selected?.dataset.value===value ? selected.dataset.label : value;
  return (field==="series" ? label.split(" · ").at(-1) : label.split(" (")[0]) || groupNames[view];
}
function renderTags(items,total=items.length,read=null,start=0,markers) {
  catalogFlow.clear();
  artistView.setItems(items);
  for (const item of items) rememberLabels(item.tooltip_zh);
  if (!items.length) {
    const hint = document.createElement("div");
    hint.className="grid-loading empty-catalog";
    const scope=catalogView()==="action" ? "动作姿势" : groupNames[catalogView()];
    hint.textContent=state.query ? "在"+scope+"中没有匹配的素材" : "没有符合条件的标签";
    const option=(label,run)=>{
      const btn=document.createElement("button");
      btn.type="button"; btn.textContent=label; btn.onclick=run;
      hint.append(btn);
    };
    if (catalogView()==="action" && state.matches?.expression)
      option("查看动作中的 "+state.matches.expression+" 个表情",()=>switchCatalogGroup("expression",state.query));
    if (state.query) option("在全局搜索",()=>studioSearch.find(state.query));
    if (state.query) option("清空搜索",()=>applySearch("",true));
    if (!state.query || Object.values(state.filters).some(v=>v.size)) option("重置筛选",()=>els.clearFiltersBtn.click());
    els.tagGrid.replaceChildren(hint);
    return;
  }
  catalogFlow.show({
    total, start, read, markers, sectionTitle:cardSectionTitle(catalogView()), items:read ? null : items,
    warm:read && ((a,b)=>{ Promise.resolve(read(a,b)).catch(()=>{}); }),
    estimate:(_,width,pair)=>cardHeight(catalogView(),width,pair),
    card(tag) {
      rememberLabels(tag.tooltip_zh);
      return tag.type==="artist" ? artistView.card(tag) : createTagCard(tag);
    },
    sync:syncTooltipWords, drop:artistView.drop
  });
}

function cardHeight(group,width,pair) {
  if (group==="artist") return width*412/(pair ? 640 : 320)+54;
  if (group==="scene" || group==="action") return width*438/300+52.5;
  return width*1.5+52.5;
}

// Every image library uses the same selection, hover, keyboard and favorite controls.
function createTagCard(tag, pick = () => toggleTag(tag), fallback = tag.type, pickWord) {
  const card = document.createElement("article");
  card.className = `tag-card ${state.selected.has(tag.id) ? "selected" : ""}`;
  card.setAttribute("aria-label", displayName(tag));
  card.dataset.id = tag.id;
  card.dataset.type = tag.type;
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.setAttribute("aria-pressed", state.selected.has(tag.id) ? "true" : "false");

  const image = document.createElement("div");
  image.className = "tag-image";
  if (tag.image) {
    const img = document.createElement("img");
    img.loading = "lazy";
    img.decoding = "async";
    if (tag.cached) gridThumbnails.source(img,tag.image,tag.previewAssetId);
    img.alt = displayName(tag);
    img.addEventListener("error", () => {
      const retry = image.querySelector(".fetch-preview");
      if (retry) {
        retry.disabled = false;
        retry.textContent = "重试直连";
        retry.title = "暂时无法读取预览。检查直连规则或查看运行日志";
      } else {
        image.innerHTML = `<span class="fallback-image">${escapeHtml(fallback)}</span>`;
      }
    });
    image.append(img);
    if (!tag.cached) {
      img.hidden = true;
      const preview = document.createElement("button");
      preview.className = "fetch-preview";
      preview.type = "button";
      preview.textContent = "加载预览";
      preview.addEventListener("keydown", event => event.stopPropagation());
      preview.addEventListener("click", event => {
        event.stopPropagation();
        preview.disabled = true;
        preview.textContent = "直连获取中…";
        img.addEventListener("load", () => {
          tag.cached = true;
          img.hidden = false;
          preview.remove();
        }, {once:true});
        img.loading = "eager";
        img.src = tag.image;
      });
      image.append(preview);
    }
  } else {
    image.innerHTML = `<span class="fallback-image">${escapeHtml(fallback)}</span>`;
  }

  const body = document.createElement("div");
  body.className = "tag-body";
  const origin = tag.source_group || tag.source || "";
  const source = origin === tag.type ? "" : origin;
  const stat = tag.post_count ? `${Number(tag.post_count).toLocaleString()} 件作品` : "";
  const subtitle = tagZh(tag) || (groupNames[tag.type] || tag.type) + (source ? " · "+source : "");
  body.title = displayName(tag);
  body.innerHTML = `
    <p class="tag-name">${escapeHtml(tag.name)}</p>
    <div class="tag-meta" lang="zh-CN">${escapeHtml(subtitle)}</div>
    <span class="tag-stat">${escapeHtml(stat)}</span>
  `;
  const tooltip = renderTagTooltip(tag,pickWord);
  const likeButton = document.createElement("button");
  likeButton.type = "button";
  likeButton.className = `tag-like ${state.liked.has(tag.id) ? "liked" : ""}`;
  likeButton.dataset.id = tag.id;
  likeButton.title = state.liked.has(tag.id) ? "取消收藏" : "收藏";
  likeButton.setAttribute("aria-label", `${likeButton.title} ${tag.name}`);
  likeButton.setAttribute("aria-pressed", state.liked.has(tag.id) ? "true" : "false");
  likeButton.innerHTML = studioIcon("heart");
  likeButton.addEventListener("click", event => toggleLike(tag, event));
  likeButton.addEventListener("keydown", event => {
    if (event.key !== "Enter" && event.key !== " ") return;
    toggleLike(tag, event);
  });
  const showTags = document.createElement("button");
  showTags.type = "button";
  showTags.className = "more-tags";
  showTags.innerHTML = studioIcon("tags");
  card.append(image, tooltip, likeButton, showTags, body);
  bindTagTooltip(card, tooltip, showTags);
  card.addEventListener("click", pick);
  card.addEventListener("keydown", event => {
    if (event.target !== card) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    pick(event);
  });
  return card;
}

// Once a wheel gesture moves the grid, keep it there while new cards pass
// under the pointer. A pause or reversal gives the hovered list priority.
const tagEdgeDelay = 220;
let gridWheelTime = -Infinity, gridWheelDirection = 0;
function markGridWheel(event) {
  if (!event.deltaY || event.ctrlKey || event.shiftKey || event.metaKey) return;
  gridWheelTime = event.timeStamp;
  gridWheelDirection = Math.sign(event.deltaY);
}

// A brief pause opens the first card. Moving between open previews needs less
// dwell time, but crossing a card or scrolling the grid shouldn't open it.
const tagHover = { first: 100, next: 45, reset: 360, settle: 45, scroll: 90 };
let lastTagExit = -Infinity, lastGridScroll = -Infinity;
for (const grid of [els.tagGrid,byId("globalGrid")]) {
  grid.addEventListener("wheel",markGridWheel,{passive:true});
  grid.addEventListener("scroll",()=>{lastGridScroll=performance.now();},{passive:true});
}

function bindTagTooltip(card, overlay, button) {
  const list = overlay.querySelector(".tag-tooltip-list");
  let timer, mouse = false, edge = 0, edgeSince = 0, beyond = 0;
  let readyAt, anchorX, anchorY;
  function reachEdge(dir,time) {
    edge=dir;
    edgeSince=time;
    beyond=0;
  }
  function cancelHover() {
    clearTimeout(timer);
    timer = undefined;
    card.removeEventListener("pointermove", trackMotion);
  }
  function trackMotion(event) {
    if (event.pointerType !== "mouse") return;
    const dx = event.clientX - anchorX, dy = event.clientY - anchorY;
    if (dx*dx + dy*dy < 8*8) return;
    anchorX = event.clientX;
    anchorY = event.clientY;
    // Extend one deadline, without measuring layout or restarting timers on each move.
    readyAt = Math.max(readyAt, performance.now() + tagHover.settle);
  }
  function openWhenStill() {
    if (!mouse || !card.isConnected) return cancelHover();
    const remaining = Math.max(readyAt, lastGridScroll + tagHover.scroll) - performance.now();
    if (remaining > 0) {
      timer = setTimeout(openWhenStill, Math.ceil(remaining));
      return;
    }
    show(true);
  }
  function show(on) {
    cancelHover();
    card.classList.toggle("view-tags",on);
    button.setAttribute("aria-expanded",String(on));
    button.title = on ? "收起关联提示词" : "查看关联提示词";
    button.setAttribute("aria-label",button.title);
    reachEdge(0,0);
  }
  show(false);
  card.addEventListener("pointerenter",event => {
    if (event.pointerType !== "mouse" || card.classList.contains("view-tags")) return;
    mouse = true;
    const now = performance.now();
    const delay = now - lastTagExit < tagHover.reset ? tagHover.next : tagHover.first;
    readyAt = now + delay;
    anchorX = event.clientX;
    anchorY = event.clientY;
    card.addEventListener("pointermove", trackMotion, {passive:true});
    timer = setTimeout(openWhenStill, delay);
  });
  function leave(event) {
    if (event.pointerType !== "mouse" || !mouse) return;
    mouse = false;
    if (!card.classList.contains("view-tags")) return cancelHover();
    lastTagExit = performance.now();
    show(false);
  }
  card.addEventListener("pointerleave", leave);
  card.addEventListener("pointercancel", leave);
  button.onclick = event => {
    event.stopPropagation();
    show(!card.classList.contains("view-tags"));
  };
  card.addEventListener("keydown",event => {
    if (event.key !== "Escape") return;
    if (!card.classList.contains("view-tags")) return cancelHover();
    event.stopPropagation();
    if (overlay.contains(event.target)) button.focus();
    show(false);
  });
  card.addEventListener("wheel",event => {
    if (!list || !event.cancelable || !event.deltaY || event.ctrlKey || event.shiftKey || event.metaKey ||
        !card.classList.contains("view-tags")) return;
    const limit = list.scrollHeight - list.clientHeight;
    if (limit <= 1) return;
    event.preventDefault();
    event.stopPropagation();
    const delta = event.deltaY * (event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? list.clientHeight : 1);
    const dir = Math.sign(delta), now = event.timeStamp;
    const continuing = dir === gridWheelDirection && now >= gridWheelTime && now-gridWheelTime < tagEdgeDelay;
    if (!continuing) {
      gridWheelDirection=0;
      const boundary = dir > 0 ? limit : 0;
      if (Math.abs(list.scrollTop-boundary)>1) {
        list.scrollTop = Math.min(limit,Math.max(0,list.scrollTop+delta));
        // Discard unused movement on the event that actually reached the edge.
        reachEdge(Math.abs(list.scrollTop-boundary)<=1 ? dir : 0,now);
        return;
      }
      if (edge!==dir) reachEdge(dir,now);
      // Measure from first contact, never from the preceding wheel event.
      // Two strong extra notches can also release without waiting.
      beyond+=Math.min(100,Math.abs(delta));
      if (now-edgeSince < tagEdgeDelay && beyond < 180) return;
    }
    markGridWheel(event);
    (card.closest("#globalGrid, #outfitResults") || els.tagGrid).scrollTop+=delta;
  },{passive:false});
}

function renderTagTooltip(tag,pickWord=togglePromptWord) {
  const tags = tooltipTagsFor(tag);
  const outfits = tag.outfits || [];
  const overlay=Object.assign(document.createElement("div"),{className:"tag-tooltip"});
  if (!tags.length && !outfits.length) {
    overlay.innerHTML = '<span class="tag-tooltip-empty">没有关联提示词</span>';
    return overlay;
  }
  overlay.innerHTML=`
    <div class="tag-tooltip-title" title="点素材卡加入整组，点单个词条只添加该词">
      <span>关联提示词</span>
      <span>${String(tags.length)}</span>
    </div>`;
  const list=Object.assign(document.createElement("div"),{className:"tag-tooltip-list"});
  overlay.appendChild(list);
  for (const outfit of outfits) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "tag-tooltip-pill outfit-pick";
    button.dataset.outfit = outfit.id;
    const parts = promptParts(outfit.raw).map(s => s.trim());
    button.dataset.label = outfit.name + " · " + parts.map(s => wordZh(s,tag.tooltip_zh) || s).join("、");
    button.innerHTML = studioIcon("layers");
    button.append(outfit.name);
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      toggleTag(outfit);
    });
    list.append(button);
  }
  for (const value of tags) {
    const button=Object.assign(catalogButton(),{textContent:value,className:"tag-tooltip-pill"});
    const zh=wordZh(value,tag.tooltip_zh);
    if (zh) {
      const translated=document.createElement("span");
      translated.lang="zh-CN";
      translated.textContent=zh;
      button.append(translated);
    }
    button.dataset.word = promptWordKey(value);
    button.dataset.label = value+(zh ? " · "+zh : "");
    button.addEventListener("click", event => pickWord(value,zh,tag.source_group || tag.type,event));
    list.appendChild(button);
  }
  return overlay;
}

function tooltipTagsFor(tag){
  // Older catalogs split commas inside weighted phrases. Use the same
  // boundaries as the editor so a click cannot add half a weight group.
  const text = tag.tooltip_tags?.length ? tag.tooltip_tags.join(", ") : tag.raw || tag.name;
  return promptParts(text).map(value=>value.trim()).filter(Boolean);
}

function paintPromptWord(button, active) {
  const preset = button.dataset.outfit;
  const on=preset ? state.selected.has(preset) : active.has(button.dataset.word);
  if (button.getAttribute("aria-pressed")===String(on)) return;
  button.setAttribute("aria-pressed",String(on));
  button.title=(on ? "取消 " : "添加 ")+button.dataset.label;
  if (button.classList.contains("expression-pick")) button.querySelector(".word-mark").textContent=on ? "✓" : "+";
}

function syncTooltipWords(root=document) {
  const buttons=root.querySelectorAll(".tag-tooltip-pill, .gallery-tag-list button[data-word], .expression-pick");
  const active=highlightedPromptWords();
  for (const button of buttons) paintPromptWord(button,active);
  // A one-word entry is an alias for that word, including picks made on other cards.
  for (const card of root.querySelectorAll(".tag-card[data-word]")) {
    const on=active.has(card.dataset.word);
    card.classList.toggle("selected",on);
    card.setAttribute("aria-pressed",String(on));
  }
}

function saveLikedTags(){
  const serialized=JSON.stringify(Array.from(state.liked));
  localStorage.setItem("animaLikedTags",serialized);
}

function toggleLike(tag,event){
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  const liked=!state.liked.delete(tag.id);
  if (liked) state.liked.add(tag.id);
  saveLikedTags();
  const controls=document.querySelectorAll(".tag-like[data-id]");
  controls.forEach(button=>{
    if (button.dataset.id!==String(tag.id)) return;
    button.setAttribute("aria-pressed",String(liked));
    button.classList.toggle("liked",liked);
    button.title = liked ? "取消收藏" : "收藏";
    button.setAttribute("aria-label",button.title + " " + tag.name);
  });
  if (state.sort.startsWith("favorite-")) loadTags(catalogFlow.index()).catch(error=>announce(error.message));
}

async function loadPromptLabels() {
  const labels=await api("/api/prompt-labels").catch(()=>null);
  // A running Studio can serve new static assets before its next restart.
  const phrases=labels?.includes_phrases ? null : await api("/static/prompt-zh.json?v=1").catch(()=>null);
  return {terms:labels?.terms,phrases};
}

async function loadCatalog(reloaded=null) {
  const [data,labels,clothing,tools] = await Promise.all([reloaded || api("/api/catalog"),loadPromptLabels(),
    typeof catalogWords!=="undefined" ? catalogWords.wardrobe().catch(()=>[]) : [],
    typeof toolsLibrary!=="undefined" ? toolsLibrary.load().catch(()=>null) : null]);
  workFavorites.connect(data.gallery_favorites);
  wordLabels.clear();
  rememberLabels(labels.terms);
  rememberLabels(labels.phrases);
  rememberLabels(workStyleLabels);
  for (const {row} of clothing) rememberLabels(row.tooltip_zh);
  rememberLabels({"collar":"颈圈","shirt collar":"衬衫领","warm muted colors":"暖和低饱和色调"});
  for (const row of expressionLibrary.load().items) rememberLabels({[row.en]:row.zh});
  // Make public associations available before the first draft/queue render.
  // Personal tag titles and the private sheet stay scoped to their own data.
  for (const row of tools?.items || []) rememberLabels(row.tooltip_zh);
  randomMixer.clear();
  await artistView.loadLibrary(data.library);
  poseDirectory=(data.pose_directory || []).map(([label,en,keys])=>
    [label,en,keys.map(key=>key.split(" (")[0])]);
  state.groups = data.groups;
  document.querySelectorAll("[data-mix-enabled]").forEach(input => {
    input.hidden = !state.groups.some(group => group.id === input.dataset.mixEnabled && group.count);
  });
  Object.assign(state,{defaultSorts:data.defaults ?? {},sortOptions:data.sorts ?? {}});
  if (!reloaded) configureGeneration(data);
  els.catalogSummary.textContent = `本地标签库 · ${data.total.toLocaleString()} 个标签`;
  renderGroups();
  updateFilterControls();
  updateRandomFilterHint();
  if (!reloaded) updatePromptFromState(true);
  else syncSelectedCards();
  return data.active_tasks || [];
}

const catalogFlow=continuousGrid(els.tagGrid);
let catalogRequest;
// The fetch size is independent of the number of mounted rows.
function pageCapacity(grid=els.tagGrid) {
  if (!grid.clientWidth || !grid.clientHeight || !window.getComputedStyle) return 30;
  const tracks=window.getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/);
  const width=parseFloat(tracks[0]), columns=tracks.length;
  if (!Number.isFinite(width) || !width || columns>200) return 30;
  const ratio=grid.classList.contains("compare") ? 412/640 : (grid===els.tagGrid ? state.activeGroup==="artist" : grid.dataset.scope==="artist") ? 412/320 : 1.5;
  const targetRows=Math.ceil(4*grid.clientHeight/(width*ratio+70));
  const rows=Math.min(Math.floor(200/columns),Math.max(4,Math.ceil(18/columns),targetRows));
  return columns*rows;
}
// Keep ordinary card searches fast. Load the local text index only for a
// deliberate search or a visit to Words, and ignore late answers after switching.
async function showWordMatches(seq) {
  const group = catalogView(), query = state.query;
  const tab = byId("actionModes").querySelector('[data-catalog-view="words"]');
  delete tab.dataset.matchQuery;
  tab.textContent = "词条";
  if (!hasWordView(group) || !query.trim()) return;
  try {
    const data = await catalogWords.load(group==="all" ? "words-all" : group);
    if (seq!==state.loadSeq) return;
    const count = catalogWords.matches(data,query).length;
    if (!count) return;
    tab.dataset.matchQuery = query;
    tab.textContent = "词条 · "+count.toLocaleString();
    const empty = els.tagGrid.querySelector(".empty-catalog");
    if (empty) {
      const link = document.createElement("button");
      link.type = "button";
      link.textContent = "查看"+count.toLocaleString()+" 个"+groupNames[group]+"词条";
      link.onclick = ()=>switchCatalogGroup("words-"+group,query);
      empty.insertBefore(link,empty.querySelector("button"));
    }
  } catch {
    // The optional library reports errors in its own tab. Keep the card results.
  }
}

async function loadTags(start = 0) {
  catalogRequest?.abort();
  catalogFlow.clear();
  clearTimeout(els.searchInput._timer);
  byId("clearQuery").hidden=!els.searchInput.value;
  const loadSeq = ++state.loadSeq, view=catalogView();
  artistView.updateTools();
  const library = textLibrary();
  if (library) {
    dismissChoices();
    artistView.setItems([]);
    els.tagGrid.classList.remove("loading-grid");
    try {
      const data = await (library.loadView?.() ?? library.load());
      if (loadSeq===state.loadSeq && view==="words-action" && state.query) {
        await expressionLibrary.loadView();
      }
      if (loadSeq === state.loadSeq) {
        if (view==="words-all") library.render(data,undefined,start);
        else library.render(data);
        catalogFlow.observeExamples();
        catalogFlow.observeSections();
        els.facetFilters.refreshScope?.();
      }
    } catch (error) {
      if (loadSeq === state.loadSeq) {
        els.tagGrid.textContent = error.message;
        byId("totalItems").textContent = "词表读取失败";
      }
    }
    return;
  }
  const size=Math.max(72,pageCapacity());
  els.tagGrid.classList.add("loading-grid");
  if (!els.tagGrid.childElementCount) els.tagGrid.innerHTML = '<div class="grid-loading">正在读取预览…</div>';
  const params = new URLSearchParams({
    group: view,
    q: state.query,
    page_size: size,
  });
  if (sortOptionsForGroup().length>0) {
    const sort=state.sort || defaultSortForGroup(view);
    params.append("sort",sort);
    if (state.sort==="random") {
      state.randomSeed ||= Date.now().toString();
      params.append("seed",state.randomSeed);
    }
    if (view !== "artist" && state.sort.startsWith("favorite-")) {
      for (const id of state.liked) {
        if (!/^(tools-|work-style-)/.test(String(id))) params.append("liked", id);
      }
    }
  }
  const mixed=allBranch() && allMaterials.combinedGroup(view);
  const bySeries=view==="character" && typeof allMaterials!=="undefined" &&
    params.get("sort")==="catalog" && !facetValue("series");
  if (mixed || bySeries) params.set("card_order","1");
  for (const filter of catalogFilters(state.filters)) {
    if (mixed && filter.startsWith("category:") && !mixed.native.has(filter.slice(9))) continue;
    params.append("filter",filter);
  }
  if (indexedSidebars.has(view)) params.set("sidebar","1");
  const query="/api/tags?"+params.toString()+"&page=";
  const request=(page,signal)=>api(query+page+(page===1 ? "&rail=1" : ""),{signal});
  catalogRequest=typeof AbortController==="function" ? new AbortController() : null;
  try {
    if (view==="all" && typeof allMaterials!=="undefined")
      return await allMaterials.load(loadSeq,start,catalogRequest?.signal);
    const firstPage = request(1,catalogRequest?.signal);
    const data = view==="action" && state.query
      ? (await Promise.all([firstPage,expressionLibrary.loadView()]))[0] : await firstPage;
    if (loadSeq!==state.loadSeq) return;
    if (indexedSidebars.has(view)) {
      state.sidebarCounts = Object.fromEntries(Object.entries(data.sidebar_counts || {})
        .map(([id,row])=>[id,new Map(Object.entries(row))]));
      if (!mixed) els.facetFilters.refreshScope?.();
    }
    state.matches={...data.matches,expression:expressionLibrary.count(state.query)};
    if (mixed) return allMaterials.renderMixed(mixed,data,start);
    if (bySeries && data.card_order) return await allMaterials.renderCharacters(data,start,loadSeq);
    if (searching && !composing && state.query && state.query===els.searchInput.value) renderChoices(data);
    catalogCount(data.total);
    renderTags(data.items,data.total,browsePages(size,data,request),start,data.markers);
    showWordMatches(loadSeq);
  } catch (err) {
    if (loadSeq!==state.loadSeq || err.name==="AbortError") return;
    const retry=document.createElement("button");
    retry.type="button";
    retry.className="grid-loading";
    retry.textContent="读取失败，点击重试";
    retry.onclick=()=>loadTags(start);
    els.tagGrid.replaceChildren(retry);
    byId("totalItems").textContent="读取失败";
    console.error(err);
  } finally {
    if (loadSeq===state.loadSeq) els.tagGrid.classList.remove("loading-grid");
  }
}

function catalogCount(total) {
  state.total=total;
  byId("totalItems").textContent="共 "+total.toLocaleString()+" 项";
  els.pageInfo.textContent=(allBranch()?.title || groupNames[catalogParent()])+" · "+total.toLocaleString()+" 项";
}

function syncSelectedCards() {
  for (const card of document.querySelectorAll(".tag-card[data-id]")) {
    if (card.dataset.word) continue;
    const on=state.selected.has(card.dataset.id) || Boolean(card.dataset.artist && artistView.selectedByKey(card.dataset.artist));
    if (card.classList.contains("selected")===on) continue;
    card.classList.toggle("selected",on);
    (card.querySelector(".pick-style") || card).setAttribute("aria-pressed",String(on));
  }
}

const choices=byId("searchChoices");
let composing=false, searching=false, activeChoice=-1;
function dismissChoices() {
  searching=false;
  activeChoice=-1;
  choices.hidden=true;
  choices.replaceChildren();
  els.searchInput.removeAttribute("aria-activedescendant");
  els.searchInput.setAttribute("aria-expanded","false");
}

function renderChoices(data) {
  dismissChoices();
  searching=true;
  const query=state.query;
  function option(label, hint, run) {
    const row=document.createElement("button");
    row.type="button";
    row.id="choice-"+choices.childElementCount;
    row.setAttribute("role","option");
    row.setAttribute("aria-selected","false");
    row.tabIndex=-1;
    const title=document.createElement("span"), note=document.createElement("small");
    title.textContent=label;
    note.textContent=hint;
    row.append(title,note);
    row.onmousedown=e=>e.preventDefault();
    row.onclick=run;
    choices.append(row);
  }
  for (const tag of data.items.slice(0,3)) {
    option(displayName(tag),groupNames[tag.type],()=>{
      const text=tag.type==="artist" ? "@"+tag.name : tag.name;
      applySearch(text,true);
    });
  }
  if (catalogView()==="action" && state.matches.expression) {
    option("在动作 · 表情中搜索「"+query.trim()+"」",state.matches.expression.toLocaleString()+" 项",
      ()=>switchCatalogGroup("expression",query));
  }
  choices.hidden = !choices.childElementCount;
  els.searchInput.setAttribute("aria-expanded",String(!choices.hidden));
}

function applySearch(text,commit=false) {
  dismissChoices();
  const input=els.searchInput;
  clearTimeout(input._timer);
  if (!text.trim()) text="";
  if (input.value!==text) input.value=text;
  byId("clearQuery").hidden=!text;
  searching=!!text && !commit;
  state.loadSeq++; // Discard a previous response even during the debounce window.
  state.query=state.queriesByGroup[state.activeGroup]=text;
  catalogSort.sync();
  updateRandomFilterHint();
  artistView.updateTools();
  const run=()=>loadTags().catch(err=>announce(err.message));
  if (commit || !text) run();
  else input._timer=setTimeout(run,160);
}
els.searchInput.addEventListener("compositionstart",()=>{
  composing=true;
  clearTimeout(els.searchInput._timer);
  dismissChoices();
});
els.searchInput.addEventListener("compositionend",()=>{
  composing=false;
  applySearch(els.searchInput.value);
});
els.searchInput.addEventListener("input",e=>{
  if (!composing && !e.isComposing) applySearch(e.target.value);
});
els.searchInput.addEventListener("keydown",e=>{
  if (composing || e.isComposing || e.keyCode===229) return;
  const rows=choices.children;
  if ((e.key==="ArrowDown" || e.key==="ArrowUp") && !choices.hidden && rows.length) {
    e.preventDefault();
    activeChoice=activeChoice<0 ? (e.key==="ArrowDown" ? 0 : rows.length-1) :
      (activeChoice+(e.key==="ArrowDown" ? 1 : -1)+rows.length)%rows.length;
    for (const row of rows) row.setAttribute("aria-selected",String(row===rows[activeChoice]));
    els.searchInput.setAttribute("aria-activedescendant",rows[activeChoice].id);
    rows[activeChoice].scrollIntoView?.({block:"nearest"});
  } else if (e.key==="Enter") {
    e.preventDefault();
    if (activeChoice>=0 && rows[activeChoice]) rows[activeChoice].click();
    else applySearch(els.searchInput.value,true);
  } else if (e.key==="Escape") {
    e.preventDefault();
    if (els.searchInput.value) applySearch("",true);
    else els.searchInput.blur();
  } else if (e.key==="Tab") dismissChoices();
});
byId("clearQuery").onclick=()=>{
  applySearch("",true);
  els.searchInput.focus();
};
document.addEventListener("pointerdown",e=>{
  if (searching && !byId("catalogSearch").contains(e.target)) dismissChoices();
});
els.tagGrid.addEventListener("wheel",()=>{if (searching) dismissChoices();},{passive:true});
catalogSort.init();
els.facetFilters.addEventListener("click",event=>{
  const option=event.target.closest?.("[data-facet-option]");
  if (!option || option.disabled) return;
  const {facetOption,value}=option.dataset;
  selectFacetValue(facetOption,value);
});
function clearCatalogFilters() {
  dismissChoices();
  state.filtersByGroup[state.activeGroup]={};
  state.filters={};
  updateFilterControls();
  updateRandomFilterHint();
  void loadFacets();
  void loadTags();
}

function resetCatalogView() {
  state.query = "";
  state.queriesByGroup[state.activeGroup] = "";
  els.searchInput.value = "";
  catalogSort.reset();
  clearCatalogFilters();
}
els.clearFiltersBtn.addEventListener("click",resetCatalogView);
byId("resetFacets").addEventListener("click",resetCatalogView);
async function reloadCatalog() {
  const data=await api("/api/reload-data", {method:"POST",body:"{}"});
  gridThumbnails.clear();
  if (typeof toolsLibrary!=="undefined") {
    toolsLibrary.reset();
    toolsLibrary.personal.reset();
  }
  materialIndex.reset();
  if (typeof catalogWords!=="undefined") catalogWords.reset();
  if (typeof allMaterials!=="undefined") {
    for (const group of allBranches.keys()) {
      state.filtersByGroup[group]={};
      if (group===state.activeGroup) state.filters={};
    }
    allBranches.clear();
    allMaterials.reset();
  }
  expressionLibrary.reset();
  outfitPicker.reset();
  await loadCatalog(data);
  renderSelected();
  await loadFacets();
  await loadTags();
  if (!byId("searchPage").hidden) studioSearch.refresh();
}
els.reloadDataBtn.addEventListener("click",async()=>{
  if (els.reloadDataBtn.disabled) return;
  els.reloadDataBtn.disabled=true;
  try { await reloadCatalog(); }
  catch (error) { announce("刷新素材库失败 · "+error.message); }
  finally { els.reloadDataBtn.disabled=false; }
});
