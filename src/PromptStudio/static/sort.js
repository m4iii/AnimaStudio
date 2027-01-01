"use strict";
// One preference per catalog. The API advertises complete sort IDs and the
// first direction for each field. Relevance exists only while searching.
const catalogSort = (() => {
  const get = id=>document.getElementById(id);
  const root = get("sortControl"), trigger = get("sortBy"), shortcut = get("sortDirection");
  const menu = get("sortMenu");
  const fields = {
    relevance:{label:"相关性",icon:"search"},
    catalog:{label:"按分类",icon:"grid"},
    works:{label:"作品数",icon:"images",asc:"从少到多",desc:"从多到少"},
    rating:{label:"评分",icon:"star",asc:"从低到高",desc:"从高到低"},
    name:{label:"名称",icon:"text",asc:"A → Z",desc:"Z → A"},
    id:{label:"收录顺序",icon:"layers",asc:"较早优先",desc:"最新优先"},
    favorite:{label:"收藏状态",icon:"heart",asc:"未收藏优先",desc:"已收藏优先"},
    random:{label:"随机浏览",icon:"shuffle"}
  };
  const key = ()=>"anima.catalog.sort.v1."+catalogSortKey();
  const cache = new Map();
  const preferences = () => {
    if (!cache.has(key())) {
      let saved = "";
      try { saved = localStorage.getItem(key()) || ""; } catch {}
      cache.set(key(),{id:saved, directions:{}, seed:"", relevance:false});
    }
    return cache.get(key());
  };
  function choices() {
    const result = new Map();
    const options = sortOptionsForGroup();
    if (state.query && options.length) result.set("relevance",["relevance"]);
    for (const option of options) {
      const field = option.field || option.id.split("-")[0];
      if (!Object.hasOwn(fields,field)) continue;
      if (!result.has(field)) result.set(field,[]);
      result.get(field).push(option.id);
    }
    return result;
  }
  const fieldOf = id=>id.split("-")[0];
  const direction = id=>id.endsWith("-asc") ? "asc" : "desc";
  const arrow = id=>direction(id)==="asc" ? "sort-up" : "sort-down";
  const orderLabel = id=>direction(id)==="asc" ? "升序" : "降序";
  const hint = id=>fields[fieldOf(id)][direction(id)];
  const newSeed = ()=>Date.now()+"-"+Math.random().toString(36).slice(2);

  function close(restoreFocus=false) {
    menu.hidden = true;
    trigger.setAttribute("aria-expanded","false");
    if (restoreFocus) trigger.focus({preventScroll:true});
  }
  function sync() {
    close();
    const groups = choices(), pref = preferences();
    root.hidden = !groups.size;
    state.sort = "";
    state.randomSeed = "";
    if (!groups.size) return;
    if (!groups.get(fieldOf(pref.id))?.includes(pref.id)) pref.id = "";
    if (!state.query) pref.relevance = false;
    state.sort = state.query && (pref.relevance || !pref.id) ? "relevance" : pref.id || defaultSortForGroup();
    const field = fieldOf(state.sort), label = fields[field].label;
    pref.directions[field] = state.sort;
    get("sortLabel").textContent = label;
    trigger.setAttribute("aria-label","排序依据，当前为"+label);
    trigger.title = "选择排序依据和顺序";
    const other = groups.get(field)?.find(id=>id!==state.sort);
    shortcut.hidden = !other && field!=="random";
    if (shortcut.hidden) return;
    if (field==="random") {
      state.randomSeed = pref.seed ||= newSeed();
      shortcut.innerHTML = studioIcon("shuffle")+"重排";
      shortcut.title = "重新打乱顺序，回到第一页";
    } else {
      const text = ["works","rating"].includes(field) ? orderLabel(state.sort) : hint(state.sort);
      shortcut.innerHTML = studioIcon(arrow(state.sort))+text;
      shortcut.title = label+" · "+hint(state.sort)+"，点击切换为"+hint(other);
    }
    shortcut.setAttribute("aria-label",shortcut.title);
  }

  function choose(id) {
    const pref = preferences();
    const reshuffle = id==="random" && id===state.sort;
    close(!menu.hidden);
    if (id===state.sort && !reshuffle) return;
    pref.relevance = id==="relevance";
    if (!pref.relevance) {
      pref.id = id;
      if (id==="random") pref.seed = newSeed();
      try { localStorage.setItem(key(),id); } catch {}
    }
    dismissChoices();
    sync();
    loadTags().catch(error=>announce(error.message));
  }

  function reset() {
    cache.delete(key());
    try { localStorage.removeItem(key()); } catch {}
  }

  function section(title) {
    const group = document.createElement("div");
    group.setAttribute("role","group");
    group.setAttribute("aria-label",title);
    const heading = document.createElement("div");
    heading.className = "sort-caption";
    heading.textContent = title;
    group.append(heading);
    menu.append(group);
    return group;
  }
  function option(parent, id, label, icon, selected, help="") {
    const button=Object.assign(document.createElement("button"),{type:"button"});
    button.tabIndex = -1;
    button.setAttribute("role","menuitemradio");
    button.setAttribute("aria-checked",String(selected));
    button.dataset.sort = id;
    button.innerHTML = studioIcon(icon);
    button.append(document.createTextNode(label));
    if (help) {
      const note = document.createElement("small");
      note.textContent = help;
      button.append(note);
    }
    if (selected) button.insertAdjacentHTML("beforeend",studioIcon("check"));
    button.onclick = ()=>choose(id);
    parent.append(button);
    return button;
  }

  function open(last=false) {
    const groups = choices(), selected = fieldOf(state.sort);
    if (!groups.size) return;
    dismissChoices();
    menu.replaceChildren();
    const by = section("排序依据");
    let active;
    for (const [field,ids] of groups) {
      const saved = preferences().directions[field];
      const id = ids.includes(saved) ? saved : ids[0];
      const item = option(by,id,fields[field].label,fields[field].icon,field===selected);
      if (field===selected) active = item;
    }
    const ids = groups.get(selected);
    if (ids?.length===2) {
      const order = section("排列顺序");
      for (const id of [...ids].sort()) {
        option(order,id,orderLabel(id),arrow(id),id===state.sort,hint(id));
      }
    }
    menu.hidden = false;
    trigger.setAttribute("aria-expanded","true");
    const bottom = root.getBoundingClientRect?.().bottom;
    if (bottom && window.innerHeight) menu.style.maxHeight = Math.max(96,window.innerHeight-bottom-18)+"px";
    (last ? menu.lastElementChild.lastElementChild : active)?.focus();
  }

  function init() {
    trigger.onclick = ()=>menu.hidden ? open() : close(true);
    trigger.onkeydown = e=>{
      if (!["ArrowDown","ArrowUp"].includes(e.key)) return;
      e.preventDefault();
      open(e.key==="ArrowUp");
    };
    shortcut.onclick = ()=>{
      const options = choices().get(fieldOf(state.sort));
      const id = state.sort==="random" ? "random" : options?.find(id=>id!==state.sort);
      if (id) choose(id);
    };
    menu.addEventListener("keydown",event=>{
      if (event.key==="Tab") { close(true); return; }
      const items = [...menu.querySelectorAll("button")], at = items.indexOf(event.target);
      const next = {ArrowDown:(at+1)%items.length,ArrowUp:(at+items.length-1)%items.length,
        Home:0,End:items.length-1}[event.key];
      if (next===undefined && event.key!=="Escape") return;
      event.preventDefault();
      if (event.key==="Escape") close(true);
      else items[next].focus();
    });
    const outside = event=>{ if (!menu.hidden && !root.contains(event.target)) close(); };
    document.addEventListener("pointerdown",outside);
    document.addEventListener("focusin",outside);
    window.addEventListener("blur",()=>close());
  }

  return {init,sync,reset,choose};
})();
