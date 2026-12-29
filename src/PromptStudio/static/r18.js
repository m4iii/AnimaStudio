// The local spreadsheet is loaded on demand by this tab or a global query.
// Opening the library alone never modifies a prompt.
const r18Library = (() => {
  let pending, library;
  const isNegative = row => row.stage === "负面";
  const id = row => "r18-" + row.en.replaceAll(" ","_");
  const qualityLabels = new Map([
    ["worst quality","最差质量"],["low quality","低质量"],["score 1","评分 1"],
    ["score 2","评分 2"],["score 3","评分 3"],["blurry","模糊"],
    ["jpeg artifacts","JPEG 压缩痕迹"],["sepia","棕褐色调"]
  ]);
  const maleTerms = new Map([
    ["1boy","一名男性"],["2boys","两名男性"],["multiple boys","多名男性"],["male focus","男性主体"]
  ]);
  let addedByButton = [];
  // Track only actions in this tab. A default negative or a normal catalog
  // tag can have the same spelling without being a selection in this list.
  let suspended = null;
  const negativePicks = new Map();
  const fromR18 = tag => tag.source_group === "r18";
  const hasPicks = () => negativePicks.size > 0 || [...state.selected.values()].some(fromR18);
  const isSafe = part => part.trim().toLowerCase() === "safe";
  const parts = text => text.split(",").map(s=>s.trim()).filter(Boolean);

  function withoutSafe(text) {
    const fields = text.split(",");
    if (!fields.some(isSafe)) return text;
    return fields.filter(s=>!isSafe(s)).join(",").trimStart();
  }

  function restoredPrefix(text) {
    if (!suspended || text.split(",").some(isSafe)) return text;
    if (text === suspended.masked) return suspended.original;
    // Preserve edits made while safe was hidden. Keep an end marker at the
    // end, or put an internal one back next to its original neighbors.
    const old = parts(suspended.original);
    const index = old.findIndex(isSafe);
    const tags = parts(text);
    const next = old.slice(index+1).find(word=>!isSafe(word));
    const at = next && tags.includes(next) ? tags.indexOf(next) : next ? Math.min(index,tags.length) : tags.length;
    tags.splice(at,0,old[index]);
    return tags.join(", ") + (/,\s*$/.test(text) ? "," : "");
  }

  // A manually edited final prompt can be independent of the prefix field.
  // Replace only a matching leading block, never a word in the user's body.
  function replaceLeading(text, before, after) {
    const head = parts(before);
    const fields = text.split(",");
    if (!head.every((word,i)=>fields[i]?.trim().toLowerCase()===word.toLowerCase())) return null;
    const rest = fields.slice(head.length).join(",");
    const prefix = parts(after).join(", ");
    if (!prefix) return rest.trimStart();
    return prefix + (rest.trim() ? (head.length ? ","+rest : ", "+rest) : "");
  }

  function alignPrefix() {
    const before = els.rawPrefixInput.value;
    const active = hasPicks();
    const after = active ? withoutSafe(before) : restoredPrefix(before);
    if (after === before) {
      if (!active) suspended = null;
      return false;
    }
    const final = state.promptSource;
    const replaced = replaceLeading(final, before, after);
    if (state.finalEdited && replaced !== null && (active || suspended.linked)) {
      state.promptSource = replaced;
    }
    suspended = active ? {original:before, masked:after, linked:!state.finalEdited || replaced!==null} : null;
    els.rawPrefixInput.value = after;
    return true;
  }

  function randomPrefix(fixed) {
    const text = els.rawPrefixInput.value;
    return fixed.some(fromR18) ? withoutSafe(text) : restoredPrefix(text);
  }

  function snapshot() {
    return {suspended, negative:[...negativePicks], addedByButton:[...addedByButton]};
  }

  function restore(snapshot) {
    suspended = snapshot?.suspended || null;
    addedByButton = (snapshot?.addedByButton || []).filter(word=>maleTerms.has(word));
    negativePicks.clear();
    for (const [word,row] of snapshot?.negative || []) negativePicks.set(word,row);
  }

  function negativeChanged(text) {
    if (!negativePicks.size) return;
    const present = promptTokens(text || "");
    for (const word of negativePicks.keys()) if (!present.has(promptWordKey(word))) negativePicks.delete(word);
    renderSelected();
    updatePromptFromState();
  }

  function clearNegativePicks() {
    if (!negativePicks.size) return;
    let next = negativeText();
    for (const word of negativePicks.keys()) next = changePromptText(next,word,false);
    negativePicks.clear();
    setNegative(next===workflowNegative() ? null : next);
  }

  function negativeChips() {
    return [...negativePicks.values()].map(row=>({
      name:"负向 · "+row.en, name_zh:row.zh, raw:row.en, removeNegative:()=>toggle(row)
    }));
  }

  const node = (kind, cls, text) => {
    const el = document.createElement(kind);
    el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  };

  function addCommonNegatives(data) {
    // Present the actual workflow literals once, without changing the imported spreadsheet.
    const sheetRows = new Map(data.items.filter(isNegative).map(row=>[promptWordKey(row.en),row]));
    const category = data.items.find(isNegative)?.category || "负面词";
    const common = new Map();
    function include(en,zh,origin) {
      const key = promptWordKey(en);
      if (!key || common.has(key)) return;
      const original = sheetRows.get(key);
      common.set(key, {...(original || {en,zh:zh || en,stage:"负面",category,origin}),general:true});
    }
    for (const text of Object.values(data.negative_defaults || state.negativeDefaults)) {
      for (const en of parts(text)) include(en,qualityLabels.get(promptWordKey(en)),"workflow");
    }
    data.categories["排除男性"] = "Male subjects";
    for (const [en,zh] of maleTerms) {
      include(en,zh,"people");
      common.get(en).category = "排除男性";
    }
    data.origins.workflow = "工作流负向提示词";
    data.origins.people = "常用人物负向词";
    data.items = [...data.items.filter(row=>!isNegative(row) || !common.has(promptWordKey(row.en))),
      ...common.values()];
  }

  // Keep worksheet keys, row IDs and example links unchanged. A parent and
  // any of its children share one selection, regardless of the other facets.
  const sections = [
    ["基础设定","Basics",["人数","状态","分级"]],
    ["动作与互动","Actions and interaction",["前戏","插入/过程","口交/手交/非插入","多人"]],
    ["体位与姿势","Positions and poses",["体位","辅助姿势"]],
    ["身体部位","Anatomy",["女性身体","男性身体"]],
    ["高潮与事后","Climax and aftermath",["高潮","射精","体液","事后"]],
    ["道具与束缚","Props and restraint",["玩具/道具","BDSM"]],
    ["场景与镜头","Setting and camera",["场景","镜头","内部视角"]],
    ["负向提示词","Negative prompts",["负面词","排除男性"]]
  ];
  function categoryDirectory(data) {
    const groups=new Map(), ordered=[];
    for (const row of data.items) {
      if (!groups.has(row.category)) groups.set(row.category,[]);
      groups.get(row.category).push(row);
    }
    const categories=[...groups].map(([value,items])=>{
      const zh=value==="BDSM" ? data.categories[value] : value;
      const en=value==="BDSM" ? value : data.categories[value];
      for (const row of items) row.heading=en ? zh+" · "+en : zh;
      return {value,label:en ? zh+" ("+en+")" : zh,count:items.length};
    });
    const values=groupedFacetValues(categories,sections);
    for (const option of values) {
      if (option.members) continue;
      const section=sections.find(([, ,keys])=>keys.includes(option.value));
      for (const row of groups.get(option.value)) {
        row.section=option.parent || "";
        row.sectionEn=section?.[1] || "";
        ordered.push(row);
      }
    }
    data.ordered=ordered;
    values.unshift({value:"",label:"全部",count:ordered.length});
    return {id:"category",label:"内容分类",values,total:values.length,flat:true,searchable:true};
  }

  function prepare(data) {
    addCommonNegatives(data);
    rememberLabels(Object.fromEntries(data.items.filter(row=>!isNegative(row)).map(row=>[row.en,row.zh])));
    const facet = (field, label, labels) => {
      const values = Object.entries(labels).map(([value, name]) => ({
        value, label: field==="origin" ? name : value+" · "+name,
        count: data.items.filter(row=>row[field]===value).length,
      })).filter(option=>option.count);
      return {id:field, label, values, total:values.length, searchable:true};
    };
    data.facets = [categoryDirectory(data),
      {...facet("stage","阶段",data.stages),collapsed:true}, exampleFacet(data),
      {...facet("origin","词条来源",data.origins),collapsed:true}];
    for (const row of data.items) {
      row.search = [row.en,row.zh,row.note,row.stage,row.category,row.section,row.sectionEn,data.stages[row.stage],
        data.categories[row.category],data.origins[row.origin]].map(filterKey).join("\n");
    }
    for (const row of data.items) rememberLabels({[row.en]:row.zh});
    library = data;
    return data;
  }

  function load() {
    if (!pending) pending = api("/api/r18-tags").then(prepare).catch(error=>{
      pending = null;
      throw error;
    });
    return pending;
  }

  function exampleFacet(data) {
    let yes=0;
    for (const row of data.items) {
      row.exampleState=catalogExamples.example(row) ? "yes" : "no";
      if (row.exampleState==="yes") yes++;
    }
    const values=[{value:"yes",label:"有例图",count:yes},
      {value:"no",label:"暂无例图",count:data.items.length-yes}].filter(v=>v.count);
    return {id:"exampleState",label:"例图",values,total:values.length,searchable:true,collapsed:true};
  }

  async function loadView() {
    const [data]=await Promise.all([load(),typeof catalogWords!=="undefined" ?
      catalogWords.load("all").catch(()=>null) : null]);
    // Global search can load this data before the shared image index is ready.
    data.facets=data.facets.map(field=>field.id==="exampleState" ? exampleFacet(data) : field);
    return data;
  }

  function negativeText() {
    return negativeInput.dataset.custom === "true" ? negativeInput.value : workflowNegative();
  }

  function applyNegative(next) {
    const original = workflowNegative();
    const same = original !== undefined &&
      JSON.stringify(parts(next).sort()) === JSON.stringify(parts(original).sort());
    setNegative(same ? null : next);
  }

  function syncMaleButton() {
    const button = byId("excludeMale");
    const text = negativeText();
    const selected = promptTokens(text || "");
    const on = [...maleTerms.keys()].every(word=>selected.has(word));
    if (!on) addedByButton = [];
    button.disabled = text === undefined;
    button.setAttribute("aria-pressed",String(on));
    button.title = (on ? "移除" : "添加") + "负向词 " + (addedByButton.length ? addedByButton : [...maleTerms.keys()]).join(", ");
  }

  function toggleMale() {
    let next = negativeText();
    if (next === undefined) return;
    const present = promptTokens(next);
    const missing = [...maleTerms.keys()].filter(word=>!present.has(word));
    if (missing.length) {
      addedByButton = missing;
      for (const word of missing) next = changePromptText(next,word,true);
    } else {
      // A second click must not remove the user's own partial exclusion list.
      for (const word of addedByButton.length ? addedByButton : maleTerms.keys()) {
        next = changePromptText(next,word,false);
      }
      addedByButton = [];
    }
    applyNegative(next);
  }

  function toggle(row) {
    if (isNegative(row)) {
      const before = negativeText();
      if (before === undefined) return announce("未能读取工作流负向词，请先手动设置负向提示词。");
      const add = !promptTokens(before).has(promptWordKey(row.en));
      const next = changePromptText(before,row.en,add);
      if (add && !row.general) negativePicks.set(row.en,row);
      applyNegative(next);
      byId("negativeEdit").open = true;
    } else {
      const picked = matchingPromptWord(promptTokens(state.promptSource),promptWordKey(row.en));
      if (picked || state.selected.has(id(row))) removePositiveWord(picked || row.en,{selectedId:id(row)});
      else toggleTag({id:id(row), type:"tag", source_group:"r18", name:row.en,
        name_zh:row.zh, raw:row.en, tooltip_tags:[row.en]});
    }
    if (!isNegative(row) && byId("manualActions").hidden) setMode("selected");
    sync();
  }

  function picked(row,positive=promptTokens(state.promptSource),negative=promptTokens(negativeText() || "")) {
    const key=promptWordKey(row.en);
    return isNegative(row) ? negative.has(key) : !!matchingPromptWord(positive,key) || state.selected.has(id(row));
  }

  function sync() {
    syncMaleButton();
    if (!library || (state.activeGroup!=="r18" && byId("globalGrid").dataset.scope!=="r18" && catalogParent()!=="all")) return;
    const positive = promptTokens(state.promptSource);
    for (const key of positive) positive.add(basePromptKey(key));
    const negative = promptTokens(negativeText() || "");
    for (const button of document.querySelectorAll(".word-choice[data-target]")) {
      const row = button._row;
      const active = picked(row,positive,negative);
      button.setAttribute("aria-pressed", String(active));
      button.querySelector(".word-mark").textContent = active ? "✓" : "+";
    }
    const hint = byId("wordPrefix");
    if (hint) {
      hint.hidden = !suspended && !els.rawPrefixInput.value.split(",").some(isSafe);
      hint.textContent = suspended ? "已临时移除 safe，全部取消后恢复" : "仅选择 R18 专属词时移除前缀中的 safe";
    }
  }

  function render(data) {
    const query = state.query.trim().split(/\s+/).map(filterKey).filter(Boolean);
    // Show the result size of switching a single filter, including when
    // searching within the library or restricting to entries with examples.
    const fields=data.facets.map(f=>[f.id,facetValue(f.id)]);
    const counts=Object.fromEntries(fields.map(([id])=>[id,new Map()]));
    const matches=[];
    for (const row of data.ordered) {
      if (!query.every(q=>row.search.includes(q))) continue;
      const misses=fields.filter(([id,value])=>value && value!==row[id] &&
        !(id==="category" && value===row.section));
      if (misses.length>1) continue;
      if (!misses.length) matches.push(row);
      for (const [id] of misses.length ? misses : fields) {
        const options=counts[id];
        const increase=key=>options.set(key,(options.get(key)||0)+1);
        increase("");
        increase(row[id]);
      }
    }
    state.sidebarCounts=counts;
    state.matches = {};
    state.total = matches.length;
    els.pageInfo.textContent = matches.length+" 个标签";
    byId("totalItems").textContent = matches.length+" / "+data.items.length+" 个标签";
    const grid = els.tagGrid;
    grid.replaceChildren();
    const guide = node("div","word-guide");
    guide.append(node("span","","仅限成人 · 点击缩略图放大，点击词条添加或移除。负面词写入负向提示词。"));
    const prefix = node("span","quiet");
    prefix.id = "wordPrefix";
    prefix.setAttribute("role","status");
    guide.append(prefix);
    grid.append(guide);
    if (!matches.length) grid.append(node("p","word-empty","没有匹配的标签。可清空搜索或重置筛选。"));
    let previous, cards;
    for (const row of matches) {
      if (previous!==row.category) {
        const group = node("section","word-group");
        const heading = node("h3","");
        heading.append(node("span","",row.section || row.stage),document.createTextNode(row.heading));
        cards = node("div","word-list");
        group.append(heading,cards);
        grid.append(group);
        previous = row.category;
      }
      cards.append(card(row,grid));
    }
    sync();
    grid.scrollTop = 0;
  }

  function card(row,grid) {
    const data=library;
    const button = node("button","word-choice");
    button.type = "button";
    button._row = row;
    button.dataset.tag = row.en;
    button.dataset.target = isNegative(row) ? "negative" : "positive";
    button.title = [row.note,data.origins[row.origin],row.row && data.sheet+" · 第 "+row.row+" 行"].filter(Boolean).join("\n");
    button.setAttribute("aria-label",(isNegative(row)?"负向":"正向")+" · "+row.zh+" · "+row.en);
    const label=(grid!==els.tagGrid || state.activeGroup!=="r18") && isNegative(row) ? "负向 · "+row.zh : row.zh;
    button.append(node("strong","",label),node("span","word-en",row.en),node("span","word-mark","+"));
    button.onclick = ()=>toggle(row);
    return catalogExamples.wrap(button,row,row.zh,grid);
  }

  return {load,loadView,render,sync,card,alignPrefix,randomPrefix,snapshot,restore,toggleMale,
    negativeChanged,negativeChips,clearNegativePicks};
})();
