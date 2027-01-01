// Capture the current form before evaluating the other material groups.
function rememberMixScope() {
  const {activeGroup,filters,query}=state;
  state.queriesByGroup[activeGroup]=query;
  state.filtersByGroup[activeGroup]=cloneFilters(filters);
}

function randomFiltersPayload(){
  rememberMixScope();
  const payload={};
  for (const group of Object.keys(state.filtersByGroup)) {
    const filters=state.filtersByGroup[group];
    if (group==="all" || textLibrary(group)) continue;
    const values = catalogFilters(filters,group);
    if (!values.length) continue;
    payload[group]=values;
  }
  return payload;
}

function randomQueriesPayload(){
  const payload={}, queries=state.queriesByGroup;
  queries[state.activeGroup]=state.query;
  for (const group of Object.keys(queries)) {
    const query=queries[group];
    if (group==="all" || textLibrary(group)) continue;
    const text=String(query || "").trim();
    if (text.length) payload[group]=text;
  }
  return payload;
}

// Preserve the editor as the base. Presets change quantities, never the
// user's category switches. A preview seed belongs only to this exact mix.
const randomMixer = (() => {
  const groups = [...byId("randomGroups").querySelectorAll(".mix-item")];
  const limits = [...byId("randomLength").querySelectorAll("button")];
  const preview = byId("randomPreview"), test = byId("previewRandomBtn");
  const mixTags = byId("mixTags"), copy = byId("copyMixPrompt");
  const expand = byId("mixExpand"), quantities = byId("randomGroups");
  let expanded = true;
  let originalPrompt = "", finalPrompt = "", previewFields = [];
  const removed = new Set();
  let canEdit = false;
  const usage = byId("randomUsage"), customLimit = byId("mixLimit");
  const fields = {style:byId("wearStyle"), legs:byId("wearLegs"), feet:byId("wearFeet")};
  const presets = {
    32:{artist:1, character:1, scene:1, clothing:4, action:1},
    48:{artist:2, character:1, scene:1, clothing:6, action:2},
    72:{artist:3, character:1, scene:2, clothing:6, action:3},
  };
  const order = {clothing:["top","bottom","legs","feet","head","accent"],action:["upper","lower","whole"]};
  const rows = {};
  for (const item of groups) {
    const id = item.dataset.kind;
    const count = item.querySelector("[data-random-count]");
    const toggle = document.querySelector('[data-mix-enabled="'+id+'"]');
    rows[id] = {item,count,max:order[id]?.length || Number(count.max || count.getAttribute("max")),
      toggle,label:toggle.querySelector("span").textContent,
      minus:item.querySelector('[data-delta="-1"]'), plus:item.querySelector('[data-delta="1"]'),
      parts:[...item.querySelectorAll("[data-part]")], fold:item.querySelector(".mix-fold"),
      details:item.querySelector(".mix-detail"), open:false};
  }
  let mode = "48", limit = 48, previewKey = "", seed = "", pending = false;
  let amounts = {...presets[48]}, parts = {clothing:order.clothing.slice(),action:order.action.slice(0,2)};
  const enabled = new Set();
  const defaults = {style:"mix",legs:"auto",feet:"auto"};
  let wear = {...defaults}, custom = null;

  function settings() {
    return {version:2,mode,limit,enabled:[...enabled],custom,amounts:{...amounts},
      parts:{clothing:[...parts.clothing],action:[...parts.action]},wear:{...wear}};
  }

  function restore(mix) {
    // Earlier versions selected every category by default. Do not silently
    // apply that to an edited manual prompt on first use of additive mode.
    if (mix?.version!==2) return;
    custom = mix.custom || null;
    mode = Object.hasOwn(presets,mix.mode) ? String(mix.mode) : "custom";
    limit = mode==="custom" ? Math.min(120,Math.max(8,Math.trunc(mix.limit)||48)) : Number(mode);
    enabled.clear();
    for (const [id,row] of Object.entries(rows)) {
      const value = mode==="custom" ? Math.trunc(mix.amounts?.[id]) : presets[mode][id];
      amounts[id] = Math.min(row.max,Math.max(1,value || 1));
      if (Array.isArray(mix.enabled) && mix.enabled.includes(id)) enabled.add(id);
      if (order[id]) {
        const saved = order[id].filter(k=>Array.isArray(mix.parts?.[id]) && mix.parts[id].includes(k));
        parts[id] = mode==="custom" && saved.length===amounts[id] ? saved : order[id].slice(0,amounts[id]);
      }
    }
    for (const [key,select] of Object.entries(fields)) {
      wear[key] = [...select.querySelectorAll("option")].some(o=>o.value===mix.wear?.[key]) ? mix.wear[key] : defaults[key];
    }
    if (typeof mix.expanded==="boolean") expanded=mix.expanded;
    if (Array.isArray(mix.open)) for (const id of Object.keys(order)) rows[id].open=mix.open.includes(id);
    for (const [id,row] of Object.entries(rows)) if (row.count) row.count.value=String(amounts[id]);
    customLimit.value=String(limit);
    sync();
  }

  function clear() {
    seed = previewKey = originalPrompt = finalPrompt = "";
    previewFields = [];
    removed.clear();
    canEdit = false;
    preview.hidden = true;
    preview.classList.remove("problem");
    copy.disabled = true;
    mixTags.replaceChildren();
    test.querySelector("span").textContent = "试搭一组";
    r18Library.syncSafeStatus();
  }

  // Keep the saved profile intact while an explicit exclusion masks a part.
  function available(id,list=parts[id]) {
    return id==="clothing" ? list.filter(part=>!outfitPanel.excludes(part)) : list;
  }

  function value(id) {
    if (!enabled.has(id) || rows[id].toggle.hidden) return 0;
    return order[id] ? available(id).length : amounts[id];
  }

  function base(fixedIds=state.fixed) {
    const selected = [...state.selected.values()];
    const fixed = selected.filter(tag=>fixedIds.has(tag.id));
    // Strip only words contributed exclusively by unchecked cards. If a fixed
    // card or the prefix supplies the same word it must stay in the prompt.
    const keep = new Set([els.rawPrefixInput.value,els.extraDirectionInput.value,...tagPromptValues(fixed)]
      .flatMap(promptParts).map(promptWordKey));
    const drop = new Set(tagPromptValues(selected.filter(tag=>!fixedIds.has(tag.id)))
      .flatMap(promptParts).map(promptWordKey));
    const text = filterPrompt(state.promptSource || "",key=>!drop.has(key) || keep.has(key));
    const extra = els.randomExtraInput.value;
    const hide = r18Library.masksSafe(fixed, sourceText({text,extra}));
    const effective = value=>hide ? filterPrompt(value,key=>conflictKey(key)!=="safe") : value;
    return {text:effective(text),fixed,extra:effective(extra)};
  }

  function sourceText({text,extra}=base()) {
    return [text,extra].filter(Boolean).join(", ");
  }

  function fitWear(text,preferences=wear,extra=els.randomExtraInput.value) {
    const blocked = negativeFilter();
    const words = [];
    function collect(raw) {
      const key = conflictKey(promptWordKey(raw));
      if (!key || blocked(key)) return;
      if (/^\(.*[,，].*\)$/.test(key)) {
        promptParts(key.slice(1,-1).replace(/:\s*[+-]?[\d.]+\s*$/,"")).forEach(collect);
      } else words.push(key);
    }
    [text,extra].flatMap(promptParts).forEach(collect);
    const barefoot = words.some(k=>/^(barefoot|bare ?feet|bare foot)$/.test(k));
    const bare = barefoot || words.some(k=>/^(bare legs|no socks|no legwear|sockless)$/.test(k));
    const off = barefoot || words.some(k=>/^(no shoes|shoeless|without shoes|no footwear)$/.test(k));
    const socks = words.find(k=>!/^no /.test(k) && /(^| )(thighhighs?|stockings|socks|pantyhose|tights|kneehighs|leggings|legwear)$/.test(k));
    const shoes = words.some(k=>!/^no |^without /.test(k) && /(^| )(shoes|boots|footwear|sandals|heels|loafers|sneakers|slippers|flats|mary janes|pumps|geta|flip-flops)$/.test(k));
    const locked = {legs:bare || !!socks || outfitPanel.excludes("legs"),
      feet:off || shoes || outfitPanel.excludes("feet")};
    const outfit = {...preferences};
    if (locked.legs) outfit.legs = "auto";
    if (locked.feet) outfit.feet = "auto";
    const hasSocks = !!socks || ["white","black","short"].includes(outfit.legs);
    if (hasSocks && outfit.feet==="barefoot") outfit.feet = "auto";
    return {outfit,locked,hasSocks,without:barefoot || outfit.feet==="barefoot"};
  }

  function syncWear(text) {
    const {outfit,locked,hasSocks,without} = fitWear(text);
    const none = wear.style==="none";
    for (const [key,select] of Object.entries(fields)) {
      const fixed = !!locked[key];
      select.disabled = fixed || (key!=="style" && none);
      for (const option of select.querySelectorAll("option")) {
        if (option.value==="auto") option.textContent = outfitPanel.excludes(key) ? "已排除" : fixed ? "已固定" : "随机";
        option.disabled = key==="feet" ? option.value==="barefoot" && hasSocks :
          key==="legs" && without && ["white","black","short"].includes(option.value);
      }
      if (select.value!==outfit[key]) select.value=outfit[key];
    }
    byId("wearHint").textContent = none ? "仅用于明确成年的原创插画，与现有衣物、角色或安全标签冲突时跳过。" :
      outfitPanel.excludes("legs") || outfitPanel.excludes("feet") ? "已排除的部位不会随机添加。可在分类搭配中改回「不指定」。" :
      locked.legs || locked.feet ? "已固定的部位沿用原词。光脚不穿鞋袜，不穿鞋可保留腿袜。" :
      hasSocks ? "不穿鞋可保留腿袜。要选光脚，请先将腿袜改为随机。" :
      without ? "光脚不穿鞋袜。要搭配腿袜，请先将鞋履改为不穿鞋。" :
      "不穿鞋可保留腿袜，光脚不穿鞋袜。";
  }

  // The bridge reads effective controls but undo keeps the previous hidden
  // quantities, saved custom profile and open sections as well.
  function snapshot() {
    return {...settings(),expanded,open:Object.keys(order).filter(id=>rows[id].open)};
  }

  function describe() {
    const {outfit,locked}=fitWear(base().text);
    const counts=Object.fromEntries(Object.keys(rows).map(id=>[id,value(id)]));
    return {profile:mode,limit,enabled:Object.keys(rows).filter(id=>counts[id]),counts,
      clothing_parts:counts.clothing ? available("clothing") : [],
      action_parts:counts.action ? [...parts.action] : [],outfit,
      locked:Object.keys(locked).filter(id=>locked[id]),expanded,
      open:Object.keys(order).filter(id=>rows[id].open)};
  }

  // Build and validate a detached settings object. Dropping a pin, for
  // example, must take effect for a shoe choice in that same command.
  function prepare(patch) {
    if (pending || els.runRandomBtn.disabled) throw Error("正在试搭或生成，请结束后再调整随机设置");
    const m=snapshot(), edit=patch.mix || {};
    const pins=new Set(patch.fixed ?? state.fixed);
    if ([...pins].some(id=>!state.selected.has(id))) throw Error("标签已经变化，请重新读取");
    if (edit.profile && edit.profile!==mode) {
      if (mode==="custom") m.custom={limit,amounts:{...amounts},parts:settings().parts,wear:{...wear}};
      if (edit.profile==="custom") {
        if (custom) Object.assign(m,{limit:custom.limit,amounts:{...custom.amounts},wear:{...custom.wear},
          parts:{clothing:[...custom.parts.clothing],action:[...custom.parts.action]}});
      } else {
        m.limit=Number(edit.profile);
        m.amounts={...presets[m.limit]};
        for (const id of Object.keys(order)) m.parts[id]=order[id].slice(0,m.amounts[id]);
        m.wear={...defaults};
      }
      m.mode=edit.profile;
    }
    const on=new Set(edit.enabled ?? m.enabled);
    if (edit.limit!==undefined) { m.mode="custom"; m.limit=edit.limit; }
    const prefs=edit.outfit || {};
    for (const id of Object.keys(rows)) {
      const explicit=edit[id+"_parts"];
      const n=explicit?.length ?? edit.counts?.[id];
      const dress=id==="clothing" && edit.outfit;
      if (n===undefined && !dress) continue;
      if (n===0) { on.delete(id); continue; }
      on.add(id);
      m.mode="custom";
      if (!order[id]) { m.amounts[id]=n; continue; }
      const required=[];
      if (dress) {
        if (["dress","maid","separates","none"].includes(prefs.style)) required.push("top","bottom");
        for (const part of ["legs","feet"]) if (prefs[part] && prefs[part]!=="auto") required.push(part);
      }
      const priority=[...new Set([...required,...m.parts[id],...order[id]])];
      const next=explicit ?? priority.slice(0,n ?? Math.max(m.amounts[id],new Set([...required,...m.parts[id]]).size));
      if (required.some(k=>!next.includes(k))) throw Error("指定的穿搭需要对应的服装部位，请检查数量和部位");
      m.parts[id]=order[id].filter(k=>next.includes(k));
      m.amounts[id]=m.parts[id].length;
      if (id==="clothing") {
        if (!next.includes("top") || !next.includes("bottom")) m.wear.style="mix";
        for (const part of ["legs","feet"]) if (!next.includes(part)) m.wear[part]="auto";
        Object.assign(m.wear,prefs);
      }
    }
    if ([...on].some(id=>!rows[id] || rows[id].toggle.hidden)) throw Error("当前素材库没有启用该分类");
    if (edit.outfit) {
      const {locked,outfit}=fitWear(base(pins).text,m.wear,patch.random_extra);
      for (const key of ["legs","feet"]) {
        if (locked[key] && prefs[key] && prefs[key]!=="auto") throw Error("该部位已有固定词，请先取消对应的固定标签");
      }
      if (!locked.feet && m.wear.feet==="barefoot" && outfit.feet!=="barefoot") throw Error("光脚与腿袜冲突，不穿鞋可保留腿袜");
      if (m.wear.style==="none" && (m.wear.legs!=="auto" || m.wear.feet!=="auto")) throw Error("此衣着不能单独指定腿袜或鞋履");
    }
    m.enabled=[...on];
    if (patch.mix) {
      m.expanded=edit.expanded ?? true;
      m.open=edit.open ?? Object.keys(order).filter(k=>on.has(k));
    }
    return m;
  }

  function request(options=promptOptions()) {
    const {text,fixed,extra} = base();
    const payload = {
      base_prompt:text, base_tags:fixed,
      raw_prefix:els.rawPrefixInput.value, extra_direction:els.extraDirectionInput.value,
      random_extra:extra, random_limit:limit,
      random_filters:randomFiltersPayload(), random_queries:randomQueriesPayload(),
      ...options,
    };
    for (const id of Object.keys(rows)) {
      payload[id+"_count"] = value(id);
      if (order[id]) payload[id+"_parts"] = value(id) ? [...available(id)] : [];
      if (!value(id)) {
        delete payload.random_filters[id];
        delete payload.random_queries[id];
      }
    }
    if (value("clothing")) payload.outfit = fitWear(text).outfit;
    return payload;
  }

  let editing=0,dirty=false;
  // Defer expensive exclusion checks and panel rendering until a compound edit
  // has finished changing tags, exclusions, controls and pinned choices.
  function transaction(edit) {
    editing++;
    try { return edit(); }
    finally {
      if (!--editing && dirty) {
        dirty=false;
        sync();
      }
    }
  }

  function sync() {
    if (editing) { dirty=true;return; }
    const blocked = negativeFilter();
    const {text,fixed,extra} = base();
    outfitPanel.sync(byId("randomActions").hidden ? state.promptSource : sourceText({text,extra}));
    byId("fixedCount").textContent = fixed.length+" / "+state.selected.size;
    byId("pinActions").hidden = !state.selected.size;
    byId("selectAllFixedBtn").disabled = fixed.length===state.selected.size;
    byId("clearFixedBtn").disabled = !fixed.length;
    const used = [text,extra].flatMap(promptParts)
      .map(promptWordKey).filter(word=>word && !blocked(word)).length;
    usage.textContent = "正向词条 "+used+" / "+limit;
    usage.title = "当前正向提示词和补充描述的已用项数，已应用负向排除";
    usage.classList.toggle("over",used>limit);
    for (const button of limits) button.setAttribute("aria-pressed",String(button.dataset.limit===mode));
    byId("mixLimitRow").hidden = mode!=="custom";
    if (document.activeElement!==customLimit) customLimit.value = String(limit);
    const filters = [];
    const summary = [];
    for (const [id,row] of Object.entries(rows)) {
      const n = value(id);
      row.toggle.setAttribute("aria-pressed",String(n>0));
      row.item.hidden = !n;
      if (row.count) {
        if (document.activeElement!==row.count) row.count.value = String(n || amounts[id]);
        row.minus.disabled = n<=1;
        row.plus.disabled = n>=(order[id] ? available(id,order[id]).length : row.max);
      }
      if (row.fold) {
        row.details.hidden = !(n && row.open);
        row.fold.setAttribute("aria-expanded",String(!row.details.hidden));
      }
      for (const button of row.parts) {
        button.disabled = id==="clothing" && outfitPanel.excludes(button.dataset.part);
        button.title = button.disabled ? "已在分类搭配中排除" : "";
        button.setAttribute("aria-pressed",String(Boolean(!button.disabled && n && parts[id].includes(button.dataset.part))));
      }
      if (!n) continue;
      summary.push(id==="clothing" ? (wear.style==="none" ? "不穿衣物" : n===6 ? "全身穿搭" : "服装 "+n+" 部位")
        : id==="action" ? "动作 "+n+" 类" : row.label+" "+n+(id==="scene" ? " 组" : " 位"));
      const here = id===state.activeGroup;
      const selected = here ? state.filters : state.filtersByGroup[id];
      const query = here ? state.query : state.queriesByGroup[id];
      if (String(query || "").trim() || Object.values(selected || {}).some(values=>values?.size)) filters.push(row.label);
    }
    syncWear(text);
    expand.hidden = !summary.length;
    quantities.hidden = !summary.length || !expanded;
    expand.setAttribute("aria-expanded",String(!quantities.hidden));
    expand.title = quantities.hidden ? "展开数量设置" : "收起数量设置";
    expand.setAttribute("aria-label",expand.title);
    const hint = [];
    if (quantities.hidden && summary.length) hint.push(summary.join(" · "));
    if (filters.length) hint.push("沿用筛选 · "+filters.join("、"));
    els.randomFilterHint.textContent = hint.join("\n");
    els.randomFilterHint.hidden = !hint.length;
    if (previewKey && previewKey!==JSON.stringify(request())) clear();
    else r18Library.syncSafeStatus();
  }

  function commit() {
    sync();
    studioDraft.schedule();
  }

  function resetWear() {
    wear = {...defaults};
  }

  function adjustParts(id,next) {
    // Keep the disabled row's previous choice for a later re-enable.
    if (!next.length) {
      enabled.delete(id);
      return;
    }
    parts[id] = next;
    amounts[id] = next.length;
    enabled.add(id);
    if (id==="clothing") {
      if (!next.includes("top") || !next.includes("bottom")) wear.style = "mix";
      if (!next.includes("legs")) wear.legs = "auto";
      if (!next.includes("feet")) wear.feet = "auto";
    }
  }

  function setCount(id,count) {
    const choices = order[id] && available(id,order[id]);
    const n = Math.min(choices?.length ?? rows[id].max,Math.max(0,Math.trunc(count)||0));
    if (n===value(id)) return;
    mode = "custom";
    if (!n) enabled.delete(id);
    else if (order[id]) {
      if (!enabled.has(id) || id==="clothing" && wear.style==="none") {
        if (id==="clothing") resetWear();
        adjustParts(id,choices.slice(0,n));
      } else {
        const next = [...available(id),...choices.filter(k=>!parts[id].includes(k))];
        if (id==="clothing" && wear.feet==="barefoot" && next.includes("legs")) {
          next.splice(next.indexOf("legs"),1);
          next.push("legs");
          if (n===next.length) wear.feet = "auto";
        }
        adjustParts(id,next.slice(0,n));
      }
    } else {
      enabled.add(id);
      amounts[id] = n;
    }
    commit();
  }

  function setProfile(key) {
    if (key==="custom") {
      expanded = true;
      for (const id of Object.keys(order)) rows[id].open = true;
    }
    if (key===mode) return sync();
    if (mode==="custom") {
      custom = {limit, amounts:{...amounts},parts:{clothing:[...parts.clothing],action:[...parts.action]},wear:{...wear}};
    }
    mode = key;
    if (key!=="custom") {
      limit = Number(key);
      amounts = {...presets[key]};
      for (const id of Object.keys(order)) parts[id] = order[id].slice(0,amounts[id]);
      resetWear();
    } else if (custom) {
      restore({...custom,custom,version:2,mode,enabled:[...enabled]});
    }
    commit();
  }

  function setWear(key,choice) {
    const option = [...fields[key].querySelectorAll("option")].find(o=>o.value===choice);
    if (fields[key].disabled || !option || option.disabled) return sync();
    mode = "custom";
    const next = new Set(value("clothing") ? parts.clothing : []);
    if (key==="style") {
      wear.style = choice;
      if (choice==="none") {
        next.clear();
        wear.legs = wear.feet = "auto";
      }
      next.add("top");
      next.add("bottom");
    } else {
      next.add(key);
      wear[key] = choice;
      if (choice==="barefoot" && wear.legs==="auto") {
        next.delete("legs");
      } else if (key==="legs" && choice==="auto" && wear.feet==="barefoot") {
        wear.feet = "auto";
      }
    }
    adjustParts("clothing",[...next]);
    commit();
  }

  function removeMixTag(index,chip,event) {
    if (pending || !originalPrompt || removed.has(index)) return;
    const target = chip.nextElementSibling || chip.previousElementSibling;
    removed.add(index);
    chip.remove();
    const kept = previewFields.filter((_,i)=>!removed.has(i));
    finalPrompt = joinPromptFields(kept);
    r18Library.syncSafeStatus();
    copy.disabled = !finalPrompt;
    if (!finalPrompt) {
      mixTags.textContent = "标签已清空，请换一组。";
      copy.hidden = true;
      test.focus();
    } else if (event.detail===0) {
      target?.querySelector("button")?.focus({preventScroll:true});
    }
  }

  function renderMixTags(text, labels) {
    // Match the server's top-level fields. Preserve composite separators,
    // repeated words, grouped weights and the original escapes for copying.
    const chips = document.createDocumentFragment();
    previewFields = visiblePromptFields(text);
    removed.clear();
    for (const [index,{part}] of previewFields.entries()) {
      const raw = part.trim();
      const chip = promptWordChip(raw,labels,"从试搭移除 ",event=>removeMixTag(index,chip,event));
      chips.append(chip);
    }
    mixTags.replaceChildren(chips);
  }

  function trial() {
    return originalPrompt ? {seed,previewKey,originalPrompt,canEdit,removed:[...removed]} : null;
  }

  function removeTrial(indices) {
    const available=previewFields.map((_,i)=>i).filter(i=>!removed.has(i));
    if (pending || !originalPrompt || !canEdit || new Set(indices).size!==indices.length ||
        indices.some(i=>!Number.isInteger(i) || i<0 || i>=available.length)) throw Error("试搭或标签位置无效");
    for (const i of [...indices].sort((a,b)=>b-a)) removeMixTag(available[i],mixTags.children[i],{detail:1});
  }

  function restoreTrial(value) {
    clear();
    if (!value || value.previewKey!==JSON.stringify(request())) return;
    ({seed,previewKey,originalPrompt,canEdit}=value);
    finalPrompt=originalPrompt;
    renderMixTags(originalPrompt,{});
    preview.hidden=copy.hidden=copy.disabled=false;
    preview.classList.remove("problem");
    test.querySelector("span").textContent="换一组";
    if (value.removed.length) removeTrial(value.removed);
    r18Library.syncSafeStatus();
  }

  async function tryMix(remote=false) {
    if (pending) {
      if (remote===true) throw Error("正在试搭，请稍候");
      return;
    }
    sync();
    const key = JSON.stringify(request());
    pending = test.disabled = copy.disabled = true;
    preview.setAttribute("aria-busy","true");
    test.querySelector("span").textContent = "正在试搭…";
    try {
      const result = await api("/api/random-preview",{method:"POST",body:key});
      if (key!==JSON.stringify(request())) return clear();
      const text = savedWorkPrompt(result);
      if (!text) throw Error("试搭没有返回提示词，请重新试搭。");
      rememberLabels(result.tooltip_zh);
      renderMixTags(text,result.tooltip_zh);
      seed = result.plan.seed;
      previewKey = key;
      originalPrompt = finalPrompt = text;
      r18Library.syncSafeStatus();
      canEdit = result.preview_edits===true;
      preview.classList.remove("problem");
      preview.hidden = copy.hidden = false;
      mixTags.scrollTop = 0;
    } catch (error) {
      if (key!==JSON.stringify(request())) return clear();
      clear();
      previewKey = key;
      preview.classList.add("problem");
      const message = document.createElement("span");
      message.setAttribute("role","alert");
      message.textContent = error.message;
      mixTags.append(message);
      copy.hidden = true;
      preview.hidden = false;
      if (remote===true) throw error;
    } finally {
      preview.removeAttribute("aria-busy");
      pending = test.disabled = false;
      copy.disabled = !finalPrompt;
      test.querySelector("span").textContent = seed ? "换一组" : "试搭一组";
      if (typeof studioWorkspace!=="undefined") studioWorkspace.schedule?.();
      // Reveal the mix above the sticky controls without moving the catalog.
      if (!preview.hidden && !byId("randomActions").hidden) {
        const editor = preview.closest(".editor-scroll");
        const edge = Math.min(editor.getBoundingClientRect().bottom,byId("randomActions").getBoundingClientRect().top);
        const overflow = preview.getBoundingClientRect().bottom + 16 - edge;
        const available = test.getBoundingClientRect().top - editor.getBoundingClientRect().top - 8;
        if (overflow>0 && available>0) editor.scrollTop += Math.min(overflow,available);
      }
    }
  }

  function take(options) {
    if (pending) throw Error("正在试搭，请稍候");
    sync();
    const payload = request(options);
    if (usage.classList.contains("over")) throw Error("已有正向词已超出上限，请调整搭配方案或自定义上限");
    if (seed && previewKey===JSON.stringify(payload)) {
      if (!finalPrompt) throw Error("试搭标签已清空，请换一组");
      payload.random_plan_seed = seed;
      // A submitted trial is the only random first frame known in advance.
      if (state.taskQueue) payload.queue_preview = finalPrompt;
      if (removed.size) {
        if (!canEdit) throw Error("当前服务尚未支持试搭删词，请更新服务后重新试搭");
        payload.random_preview_edit = {original:originalPrompt,removed:[...removed]};
      }
    }
    clear();
    return payload;
  }

  expand.onclick = ()=>{
    expanded = !expanded;
    sync();
  };
  for (const [id,row] of Object.entries(rows)) {
    row.toggle.title = "按住 Shift 点击可同时开启或关闭所有随机类别";
    row.toggle.onclick = event=>{
      if (event.shiftKey) {
        const enableAll = !enabled.has(id);
        enabled.clear();
        if (enableAll) {
          for (const [key,entry] of Object.entries(rows)) if (!entry.toggle.hidden) enabled.add(key);
          expanded = true;
        }
      } else if (value(id)) enabled.delete(id);
      else {
        if (id==="clothing" && !available(id).length) {
          adjustParts(id,available(id,order[id]).slice(0,amounts[id]));
        }
        enabled.add(id);
        expanded = true;
      }
      commit();
    };
    if (row.count) {
      for (const button of [row.minus,row.plus]) {
        button.onclick = ()=>setCount(id,value(id)+Number(button.dataset.delta));
      }
      row.count.addEventListener("input",()=>{
        if (row.count.value!=="") setCount(id,Math.max(1,Number(row.count.value)));
      });
      row.count.addEventListener("change",()=>{
        setCount(id,Math.max(1,Number(row.count.value)));
        row.count.value = String(value(id));
      });
    }
    if (row.fold) row.fold.onclick = ()=>{
      row.open = !row.open;
      sync();
    };
    for (const button of row.parts) button.onclick = ()=>{
      if (button.disabled) return;
      mode = "custom";
      const current = new Set(value(id) ? available(id) : []);
      const key = button.dataset.part;
      if (current.has(key)) current.delete(key);
      else current.add(key);
      if (id==="clothing") {
        if (wear.style==="none") resetWear();
        if (current.has("legs") && wear.feet==="barefoot") wear.feet = "auto";
      }
      adjustParts(id,[...current]);
      commit();
    };
  }
  for (const [key,select] of Object.entries(fields)) {
    select.addEventListener("change",()=>setWear(key,select.value));
  }
  for (const button of limits) button.onclick = ()=>setProfile(button.dataset.limit);
  customLimit.addEventListener("input",()=>{
    if (customLimit.value!=="") {
      limit = Math.min(120,Math.max(8,Math.trunc(customLimit.value)||48));
      commit();
    }
  });
  customLimit.addEventListener("change",()=>{ customLimit.value = String(limit); });
  test.onclick = tryMix;
  copy.onclick = ()=>{
    if (pending || !finalPrompt) return;
    if (previewKey !== JSON.stringify(request())) {
      clear();
      return announce("搭配已修改，请重新试搭。");
    }
    return copyPromptText(finalPrompt,announce,"无法访问剪贴板，请允许此页面写入剪贴板后重试。");
  };
  return {settings,restore,sync,transaction,clear,take,tryMix,trial,restoreTrial,removeTrial,describe,snapshot,prepare,sourceText,
    get previewPrompt(){ return originalPrompt ? finalPrompt : null; }};
})();

function updateRandomFilterHint() {
  rememberMixScope();
  randomMixer.sync();
}
