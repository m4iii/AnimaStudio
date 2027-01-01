// The preview mode belongs to the browser. Ratings, hearts and collections belong to the local catalog.
const artistView = (() => {
  "use strict";
  const get = id => document.getElementById(id);
  const dialog = get("artistDialog");
  const visualFields = ["color", "light", "contrast", "detail", "temperature"];
  const cards = new Map();
  const searchCards = new Map();
  // Display overrides only. Never overwrite the cache used to analyse the original sample pairs.
  const references = new Map([
    ["artist-aoi-nagisa-metalder-2f4508b657-d16959a5", {
      file:"aoi-nagisa-6655009.jpg", width:827, height:1127, title:"葵渚 · 閃忍ハナコ",
      post:"https://x.com/aoi_nagisa/status/2038943523190579462", index:6655009,
    }],
    ["artist-kirisawa-juuzou-be7d4635fb-cfbbcbcb", {
      file:"kirisawa-juuzou-7316383.jpg", width:1000, height:1256, title:"桐沢十三 · 吹雪",
      post:"https://x.com/paulowniamarsh/status/2121989763842674932", index:7316383,
    }],
  ]);
  const saving = new Set();
  let library = {favorites:0, rated:0, collections:[]};
  let mode = localStorage.getItem("anima.artist.preview");
  if (!["p1","p2","both"].includes(mode)) mode = "p1";
  let current = null, refreshOnClose = false, noticeTimer;

  function node(type, className, label) {
    const el = document.createElement(type);
    el.className = className;
    if (label !== undefined) el.textContent = label;
    return el;
  }

  function button(className, label, title, click) {
    const btn = node("button", className, label);
    btn.type = "button";
    btn.title = title;
    btn.setAttribute("aria-label", title);
    btn.onclick = click;
    return btn;
  }

  function report(text) {
    const notice = get("libraryNotice");
    if (dialog.open) {
      get("artistMessage").textContent = text;
      return;
    }
    notice.textContent = text;
    notice.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { notice.hidden = true; }, 5000);
  }

  const post = data => api("/api/artist-library", {method:"POST", body:JSON.stringify(data)});
  async function loadLibrary(summary) {
    if (summary) library = summary;
    const key = "anima.artist.imported.v1";
    const previous = [...state.liked].filter(id => String(id).startsWith("artist-"));
    if (previous.length && !localStorage.getItem(key)) {
      try {
        library = (await post({legacy_likes:previous})).library;
        localStorage.setItem(key,"1");
      } catch (error) {
        report("原收藏还保留在浏览器中，稍后刷新可重试导入。" + error.message);
      }
    }
    updateLibrary();
  }

  function updateLibrary() {
    get("favCount").textContent = library.favorites.toLocaleString();
    get("ratingFilter").querySelector('[value="mine"]').textContent = "我评过的 · " + library.rated.toLocaleString();
    const filter = get("collectionFilter"), suggestions = get("knownGroups");
    filter.replaceChildren(node("option","","所有分组"));
    filter.firstElementChild.value = "";
    suggestions.replaceChildren();
    for (const {name,count} of library.collections) {
      const option = node("option","",name + " · " + count);
      option.value = name;
      filter.append(option);
      const suggestion = node("option","");
      suggestion.value = name;
      suggestions.append(suggestion);
    }
    syncFilters();
  }

  const selected = field => state.filters[field]?.values().next().value || "";
  function filterBy(field,value) {
    if (!setFacetChoice(field,value)) return;
    syncFilters();
    updateRandomFilterHint();
    loadTags();
  }

  function syncFilters() {
    const artist = state.activeGroup === "artist";
    get("artistFilters").hidden = !artist;
    get("sampleModes").hidden = !artist;
    const scope = isWordView() ? groupNames[catalogParent()]+"词条" :
      ({artist:"画师或画风", action:"姿势、动作或身体部位", expression:"表情", all:"全部素材",
        "work-styles":"作品名、别名或标签",tools:"当前词库", r18:"R18 标签"})[state.activeGroup] || groupNames[state.activeGroup];
    els.searchInput.placeholder = "搜索"+(allBranch()?.title || scope);
    els.searchInput.setAttribute("aria-label",els.searchInput.placeholder);
    get("onlyFavorites").setAttribute("aria-pressed",String(Boolean(selected("favorite"))));
    get("ratingFilter").value = selected("stars");
    get("collectionFilter").value = selected("collection");
    get("starTool").classList.toggle("on",!!selected("stars"));
    get("groupTool").classList.toggle("on",!!selected("collection"));
    updateTools();
  }

  function updateTools() {
    const canReset = Boolean(Object.values(state.filters).some(set=>set.size) || state.query ||
      (state.sort && state.sort!==defaultSortForGroup()));
    const sidebar = !els.facetSidebar.hidden;
    get("clearFiltersBtn").hidden=sidebar || !canReset;
    get("resetFacets").hidden=!sidebar || !canReset;
  }

  function markModes(el,active) {
    el.querySelectorAll("[data-mode]").forEach(btn => {
      btn.setAttribute("aria-pressed",String(btn.dataset.mode === active));
    });
  }

  function pane(tag, variant, large, pair) {
    const second = variant === "p2";
    const reference = second && references.get(tag.id);
    const label = variant.toUpperCase();
    const url = reference ? "/static/artist-references/" + reference.file : second ? tag.image_p2 : tag.image;
    const flag = second ? "cached_p2" : "cached";
    const box = node("div","sample-pane");
    const img = node("img","sample-image");
    img.dataset.mode = variant;
    img.alt = reference ? reference.title + " · 作品参考" : tag.name + " · " + label;
    img.loading = large ? "eager" : "lazy";
    img.decoding = "async";
    img.width = reference ? reference.width : 320;
    img.height = reference ? reference.height : 412;
    const retry = button("sample-retry","加载 " + label,reference ? "重新读取本地作品参考" : "直连加载这张预览", () => {
      retry.disabled = true;
      retry.textContent = reference ? "读取中…" : "直连获取中…";
      img.loading = "eager";
      img.src = url;
    });
    img.onload = () => {
      if (!reference) tag[flag] = true;
      img.hidden = false;
      retry.hidden = true;
    };
    img.onerror = () => {
      img.hidden = true;
      retry.hidden = false;
      retry.disabled = false;
      retry.textContent = label + " 暂缺 · 重试";
    };
    box.append(img,retry);
    if (pair || large) {
      box.append(node("span","sample-label",label + (large ? (reference ? " · 作品参考" : second ? " · 雨衣" : " · 初音") : "")));
    }
    if (!reference && (!url || !url.startsWith("/api/cached-image/"))) {
      img.hidden = true;
      retry.disabled = true;
      retry.textContent = label + " 暂无来源";
    } else if (reference || tag[flag]) {
      retry.hidden = true;
      gridThumbnails.source(img,url);
    } else {
      img.hidden = true;
      retry.textContent = label + " 暂缺 · 尝试加载";
    }
    return box;
  }

  function paintSamples(host,tag,active,large=false) {
    const pair = active === "both";
    host.classList.toggle("pair",pair);
    const choices = pair ? ["p1","p2"] : [active];
    host.replaceChildren(...choices.map(v => pane(tag,v,large,pair)));
    if (large) markModes(get("detailModes"),active);
  }

  function refreshCard(entry,active) {
    entry.mode = active;
    paintSamples(entry.samples,entry.tag,active);
    entry.flip.hidden = active === "both";
    entry.flip.innerHTML = active.toUpperCase() + studioIcon("swap");
    const p2 = references.has(entry.tag.id) ? "P2 作品参考" : "P2 雨衣";
    const title = "切换至 " + (active === "p1" ? p2 : "P1 初音");
    entry.flip.title = title;
    entry.flip.setAttribute("aria-label",title);
  }

  function chooseMode(value) {
    mode = value;
    localStorage.setItem("anima.artist.preview",mode);
    markModes(get("sampleModes"),mode);
    els.tagGrid.classList.toggle("compare",mode === "both");
    cards.forEach(item => refreshCard(item,mode));
    catalogFlow.resize();
  }

  // Keep only mounted artist cards in the interaction maps.
  function drop(row) {
    for (const el of row.querySelectorAll(".style-card")) {
      const id=el.dataset.id;
      for (const map of [cards,searchCards]) if (map.get(id)?.card===el) map.delete(id);
    }
  }

  function setItems(items) {
    cards.clear();
    const hasArtists = items.some(t => t.type === "artist");
    els.tagGrid.classList.toggle("has-artists",hasArtists);
    els.tagGrid.classList.toggle("compare",hasArtists && mode === "both");
    get("sampleModes").hidden = state.activeGroup !== "artist" && !hasArtists;
  }

  function favoriteButton(tag) {
    const heart = button("artist-heart","","收藏",() => edit(tag,{favorite:!tag.favorite}));
    heart.innerHTML = studioIcon("heart");
    return heart;
  }

  function ratingButtons(tag) {
    const row = node("div","star-row");
    row.setAttribute("role","group");
    row.setAttribute("aria-label",tag.name + " 的评分");
    for (let n=1;n<=5;n++) {
      const star = button("star","",n + " 星",() => edit(tag,{rating:n === tag.personal_rating ? 0 : n}));
      star.innerHTML = studioIcon("star");
      star.dataset.stars = n;
      row.append(star);
    }
    return row;
  }

  function paintPreferences(host,tag) {
    const heart = host.querySelector(".artist-heart");
    if (!heart) return;
    heart.title = tag.favorite ? "取消收藏" : "收藏画师";
    heart.setAttribute("aria-pressed",String(!!tag.favorite));
    heart.setAttribute("aria-label",heart.title + " " + tag.name);
    const origin = tag.personal_rating ? "我的评分" : "推荐星级";
    const row = host.querySelector(".star-row");
    row.dataset.origin = tag.personal_rating ? "personal" : "auto";
    row.setAttribute("aria-label",tag.name+" · "+origin+" "+tag.rating+" 星");
    host.querySelectorAll(".star").forEach(star => {
      const n = Number(star.dataset.stars);
      star.classList.toggle("lit",n <= tag.rating);
      star.setAttribute("aria-pressed",String(n === tag.personal_rating));
      star.title = origin+" "+tag.rating+" 星 · "+(n === tag.personal_rating ? "恢复推荐星级" : "我评 "+n+" 星");
      star.setAttribute("aria-label",star.title);
    });
  }

  async function edit(tag,change,checked=false) {
    if (checked && saving.has(tag.id)) throw Error("正在保存该画师的设置");
    if (saving.has(tag.id)) return;
    saving.add(tag.id);
    try {
      const result = await post({id:tag.id,...change});
      library = result.library;
      Object.assign(tag,result.record);
      for (const entry of [cards.get(tag.id),searchCards.get(tag.id)]) {
        if (!entry) continue;
        Object.assign(entry.tag,result.record);
        paintPreferences(entry.card,tag);
      }
      if (current?.id === tag.id) {
        paintPreferences(dialog,tag);
        if (change.collections) {
          get("newGroup").value = "";
          renderMemberships(tag);
        }
        get("artistMessage").textContent = "rating" in change && !change.rating ? "已恢复推荐星级" : "已保存到本机";
      }
      const regroup = Boolean(change.collections && (selected("collection") || state.query));
      if (selected("collection") && !library.collections.some(c => c.name === selected("collection"))) {
        state.filters.collection.clear();
        updateRandomFilterHint();
      }
      updateLibrary();
      if (regroup || ("favorite" in change && (selected("favorite") || state.sort.startsWith("favorite-"))) ||
          ("rating" in change && (selected("stars") || state.sort.startsWith("rating-")))) {
        if (dialog.open) refreshOnClose = true;
        else await loadTags(catalogFlow.index());
      }
    } catch (err) {
      if (checked) throw err;
      report(err.message);
    } finally {
      saving.delete(tag.id);
    }
  }

  function selectedByKey(key) {
    return pickedArtists().find(tag=>promptWordKey(tag.raw)===key);
  }

  function visibleArtist(key) {
    for (const {tag} of cards.values()) if (promptWordKey(tag.raw)===key) return tag;
  }

  function card(tag,results=false) {
    const key = promptWordKey(tag.raw);
    const selected = Boolean(selectedByKey(key));
    const article = node("article","tag-card style-card" + (selected ? " selected" : ""));
    article.dataset.id = tag.id;
    article.dataset.artist = key;
    const art = node("div","style-art");
    const samples = node("div","artist-samples");
    const pick = button("pick-style","",tag.raw + " · 点选或移除画师",() => toggleTag(tag));
    pick.setAttribute("aria-pressed",String(selected));
    const flip = button("sample-flip","","切换预览",() => refreshCard(entry,entry.mode === "p1" ? "p2" : "p1"));
    const entry = {card:article,tag,samples,flip};
    (results ? searchCards : cards).set(tag.id,entry);
    refreshCard(entry,mode);
    const tick = node("span","selected-tick");
    tick.innerHTML = studioIcon("check");
    art.append(samples,pick,flip,favoriteButton(tag),tick);
    const footer = node("div","style-footer");
    const name = button("style-name",tag.name,tag.raw + " · " + tag.post_count.toLocaleString() + " 件作品",() => toggleTag(tag));
    const detail = button("artist-expand","","放大对比、查看画风与管理分组",() => openDetail(tag));
    detail.innerHTML = studioIcon("expand");
    art.append(detail);
    const traits = tag.filter_values.render || [];
    const works = (tag.media || []).filter(i=>i.frequent).map(i=>i.label);
    const source = traits.length ? (references.has(tag.id) ? "原始样图特征" : "双图共同特征") : works.length ? "历史作品" : "";
    const description = button("style-caption", traits.length ? traits.slice(0,2).join(" · ") :
      works.length ? "作品 · "+works[0] : tag.rating_signals?.length ? "查看双图" : "暂无双图",
      source ? source+" · "+(traits.length ? traits : works).join(" · ") : "查看画师详情和样图",()=>openDetail(tag));
    footer.append(name,description,ratingButtons(tag));
    article.append(art,footer);
    paintPreferences(article,tag);
    return article;
  }

  function renderMemberships(tag) {
    const groups = get("memberGroups");
    groups.replaceChildren();
    for (const name of tag.collections || []) {
      const item = button("group-chip",name,"移出分组 " + name,
        () => edit(tag,{collections:tag.collections.filter(item => item !== name)}));
      item.insertAdjacentHTML("beforeend",studioIcon("close"));
      groups.append(item);
    }
  }

  function updatePick() {
    const picked = Boolean(selectedByKey(promptWordKey(current.raw)));
    get("pickArtist").textContent = picked ? "从提示词移除" : "加入提示词";
    get("pickArtist").setAttribute("aria-pressed",String(picked));
  }

  function openDetail(tag) {
    current = tag;
    const reference = references.get(tag.id);
    get("detailModes").querySelector('[data-mode="p2"]').textContent = reference ? "P2 作品参考" : "P2 雨衣";
    get("artistTitle").textContent = [tag.name,tag.name_zh].filter(Boolean).join(" · ");
    get("artistInfo").textContent = tag.raw + " · " + tag.post_count.toLocaleString() + " 件作品";
    get("newGroup").value = "";
    get("artistMessage").textContent = "";
    get("detailRating").replaceChildren(ratingButtons(tag));
    get("detailLike").replaceChildren(favoriteButton(tag));
    paintPreferences(dialog,tag);
    paintSamples(get("artistSamples"),tag,"both",true);
    const evidence = get("styleEvidence");
    evidence.replaceChildren();
    if (reference) {
      const credit = node("div","evidence-line sample-credit");
      credit.append(node("strong","","P2 作品参考"),node("span","",reference.title));
      for (const [label,href] of [["原帖",reference.post],["收录页","https://safebooru.org/index.php?page=post&s=view&id="+reference.index]]) {
        const link = node("a","",label);
        link.href = href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        credit.append(link);
      }
      evidence.append(credit);
    }
    const associated = node("div","evidence-line");
    associated.append(node("strong","","作品统计"));
    for (const {label,tag:raw,count,total,frequent} of tag.media || []) {
      const chip = node("span",frequent ? "source-chip" : "source-chip secondary",label + " · " + (count*100/total).toFixed(1) + "%");
      chip.title = "Danbooru · " + raw + " · 索引中带此标签的作品占 " + (count * 100 / total).toFixed(1) + "%";
      associated.append(chip);
    }
    if (!tag.media?.length) associated.append(node("span","","暂无达到收录条件的作品标签"));
    const visual = node("div","evidence-line");
    visual.append(node("strong","",reference ? "原始样图特征" : "预览特征"));
    const traits = [...(tag.filter_values.render || []), ...visualFields.map(id => tag.filter_values[id]).filter(Boolean)];
    for (const trait of traits) visual.append(node("span","visual-chip",trait));
    if (!traits.length) visual.append(node("span","",tag.rating_signals?.length ? "两张样图没有明显共同特征" : "双图不完整"));
    const recommendation = node("div","evidence-line");
    recommendation.append(node("strong","","推荐 "+tag.auto_rating+" 星"));
    const signals = tag.rating_signals || [];
    recommendation.append(node("span","",signals.length ?
      ["作品量","辨识度","一致性"].map((name,i)=>name+" "+signals[i]).join(" · ")+"（全库百分位）" :
      "双图缺失，仅参考作品量"));
    recommendation.title = "推荐依据为作品量 45%、两张预览的共同辨识度 35%、一致性 20%。手动评分优先，再次点击可恢复推荐。";
    evidence.append(visual,associated,recommendation);
    renderMemberships(tag);
    updatePick();
    dialog.showModal();
    dialog.querySelector(".art-view").scrollTop = 0;
    dialog.querySelector(".art-info").scrollTop = 0;
    window.animaLoras?.artist(tag);
  }

  function pickedArtists() {
    return [...state.selected.values()].filter(tag => tag.type === "artist" ||
      (tag.type === "tag" && /^@[^,]+$/.test(tag.raw) && promptWordKey(tag.raw)!=="@ @"));
  }

  async function lookupArtists(names) {
    const found = new Map();
    // Use the catalog's comma-separated @name search. Always confirm exact names.
    for (let i=0; i<names.length; i+=30) {
      const params = new URLSearchParams({group:"artist",q:names.slice(i,i+30).join(", "),page_size:100});
      const data = await api("/api/tags?"+params);
      for (const tag of data.items) found.set(promptWordKey(tag.raw),tag);
    }
    return found;
  }

  async function inspectArtist(tag,trigger) {
    try {
      const item = cards.get(tag.id)?.tag || (await lookupArtists([tag.raw])).get(promptWordKey(tag.raw));
      if (!trigger.isConnected || dialog.open) return;
      if (!item) return announce("画师库里没有对应的预览");
      openDetail(item);
    } catch (err) { announce("未能读取画师详情 · "+err.message); }
  }

  function setStringEditing(on) {
    const field = get("artistStringText"), edit = get("editArtistString");
    get("artistTokens").hidden = get("copyArtistString").hidden = on;
    get("cancelArtistEdit").hidden = field.hidden = !on;
    edit.textContent = on ? "完成" : "编辑";
    edit.setAttribute("aria-expanded",String(on));
    field.value = field.defaultValue;
    if (on) {
      field.rows = Math.min(5,Math.max(2,Math.ceil(field.value.length/34)));
      field.focus();
    }
  }

  function renderString() {
    if (current) updatePick();
    const artists = pickedArtists(), list = get("artistTokens"), field = get("artistStringText");
    const raw = tagPromptValues(artists).join(", ");
    get("artistString").hidden = !artists.length;
    if (field.hidden || raw !== field.defaultValue) {
      field.defaultValue = raw;
      setStringEditing(false);
    }
    list.replaceChildren();
    for (const tag of artists) {
      const chip = node("span","artist-token");
      chip.setAttribute("role","listitem");
      const name = tag.raw.replace(/\\([()])/g,"$1");
      const view = button("",name,"查看画师参考图 "+name,()=>inspectArtist(tag,view));
      const remove = button("","","移除 "+name,()=>toggleTag(tag));
      remove.innerHTML = studioIcon("close");
      chip.append(view,remove);
      list.append(chip);
    }
  }

  async function applyString() {
    const field = get("artistStringText"), edit = get("editArtistString");
    if (edit.disabled) return;
    const value = field.value, original = field.defaultValue;
    const names = value.split(/[,，\n]/).map(s=>s.trim().replace(/^[@＠]\s*/,"")).filter(Boolean);
    const keys = [...new Set(names.map(name=>promptWordKey("@"+name)))];
    const previous = pickedArtists();
    if (keys.length === previous.length && keys.every((key,i)=>key === promptWordKey(previous[i].raw))) {
      setStringEditing(false);
      return;
    }
    const known = new Map(previous.map(t=>[promptWordKey(t.raw),t]));
    edit.disabled = true;
    try {
      const found = await lookupArtists(keys.filter(key=>!known.has(key)));
      if (field.hidden || value!==field.value || original!==field.defaultValue ||
          previous.some(tag=>!state.selected.has(tag.id))) return;
      const missing = keys.find(key=>!known.has(key) && !found.has(key));
      if (missing) {
        announce("未找到画师 "+missing+"，已保留当前画师串");
        field.focus();
        return;
      }
      const next = keys.map(key=>known.get(key) || found.get(key));
      const keep = new Set(next.map(t=>t.id));
      for (const tag of previous) {
        state.selected.delete(tag.id);
        if (!keep.has(tag.id)) state.fixed.delete(tag.id);
      }
      for (const tag of next) state.selected.set(tag.id,tag);
      if (state.finalEdited) {
        // Keep the new string together at the first complete artist token.
        // Preserve unrelated free text, spacing and weighted expressions.
        const artistKeys = new Set([...known.keys(),...keys]);
        const replacement = tagPromptValues(next).join(", ");
        let placed = false;
        const parts = state.promptSource.split(",").flatMap(part=>{
          if (!artistKeys.has(promptWordKey(part))) return [part];
          if (placed || !replacement) return [];
          placed = true;
          return [part.match(/^\s*/)[0]+replacement];
        });
        const text = parts.join(",").trim();
        state.promptSource = !placed && replacement ? changePromptText(text,replacement,true) : text;
        markFinalPromptCurrent();
      }
      setStringEditing(false);
      syncSelectedCards();
      renderSelected();
      updatePromptFromState();
    } catch (err) { announce("无法更新画师串 · "+err.message); }
    finally { edit.disabled = false; }
  }

  function init() {
    const field = get("artistStringText");
    get("editArtistString").onclick = () => field.hidden ? setStringEditing(true) : applyString();
    get("cancelArtistEdit").onclick = () => setStringEditing(false);
    field.addEventListener("keydown",e=>{
      if (e.isComposing || e.shiftKey || !["Escape","Enter"].includes(e.key)) return;
      e.preventDefault();
      if (e.key === "Escape") setStringEditing(false);
      else applyString();
    });
    get("copyArtistString").onclick = async () => {
      try {
        await writeClipboard(field.defaultValue);
        announce("已复制画师串");
      } catch {
        setStringEditing(true);
        field.select();
        announce("已选中画师串，请按 Ctrl+C 复制");
      }
    };
    // Public, read-only gallery links can preselect sample modes and visual filters.
    const params = new URLSearchParams(window.location?.search || "");
    if (["p1","p2","both"].includes(params.get("preview"))) mode = params.get("preview");
    const fields = ["genre","medium","technique","render",...visualFields];
    for (const entry of params.getAll("filter").slice(0,16)) {
      const [field,old] = entry.split(":");
      const value = ({"浓彩":"高饱和","淡彩":"低饱和","色彩适中":"中等饱和","明亮":"偏亮","暗调":"偏暗",
        "偏暖":"相对偏暖","偏冷":"相对偏冷","强反差":"高对比","简洁":"简练"})[old] || old;
      if (fields.includes(field) && value && value.length <= 32) {
        state.activeGroup = "artist";
        setFacetChoice(field,value);
      }
    }
    get("sampleModes").querySelectorAll("[data-mode]").forEach(btn => btn.onclick = () => chooseMode(btn.dataset.mode));
    markModes(get("sampleModes"),mode);
    get("detailModes").querySelectorAll("[data-mode]").forEach(btn => {
      btn.onclick = () => paintSamples(get("artistSamples"),current,btn.dataset.mode,true);
    });
    get("onlyFavorites").onclick = () => filterBy("favorite",selected("favorite") ? "" : "yes");
    get("ratingFilter").onchange = event => filterBy("stars",event.target.value);
    get("collectionFilter").onchange = event => filterBy("collection",event.target.value);
    get("focusGallery").onclick = () => {
      setPanel(els.workspace.classList.contains("browse-only"));
    };
    get("closeArtist").onclick = () => dialog.close();
    get("pickArtist").onclick = () => { toggleTag(current); updatePick(); };
    get("groupEditor").onsubmit = event => {
      event.preventDefault();
      const name = get("newGroup").value.trim();
      if (!name) return;
      edit(current,{collections:[...new Set([...(current.collections || []),name])]});
    };
    dialog.addEventListener("close",() => {
      window.animaLoras?.closeArtist();
      current = null;
      get("artistSamples").replaceChildren();
      if (refreshOnClose) {
        refreshOnClose = false;
        loadTags(catalogFlow.index());
      }
    });
  }
  return {init,loadLibrary,setItems,card,drop,syncFilters,updateTools,renderString,selectedByKey,visibleArtist,edit,
    chooseMode,previewMode:()=>mode,hasReference:id=>references.has(id),
    clearSearchCards(){searchCards.clear();},paired(){return mode==="both";}};
})();
