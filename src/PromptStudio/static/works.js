// Adapt a live result, task replay or saved record once, before rendering.
// Never derive the exact prompt from translated chips or trust a stored graph.
const workChanges=studioSignal();
const normalisedWork=Symbol("normalisedWork");
function workRecord(source,request={}) {
  if (source[normalisedWork]) return source;
  const meta=source.metadata || {};
  const workflow={...meta.workflow,...source.workflow};
  const sampling={...meta.sampling,...source.sampling};
  const image_size={...meta.image_size,...source.image_size};
  const comfyui={...meta.comfyui,...source.comfyui};
  const list=value=>Array.isArray(value) ? value : typeof value==="string" && value ? [value] : [];
  const selected_tags=list(source.selected_tags?.length ? source.selected_tags : meta.selected_tags);
  const tags=list(source.tags ?? meta.tags ?? request.tags);
  const prompt_parts={};
  for (const key of ["positive_source","raw_prefix","extra_direction"]) {
    if (typeof request[key]==="string") prompt_parts[key]=request[key];
  }
  Object.assign(prompt_parts,meta.prompt_parts,source.prompt_parts);
  const final_prompt=savedWorkPrompt(source);
  const random_plan=source.random_plan ?? meta.random_plan;
  const tooltip_zh={...request.tooltip_zh,...meta.tooltip_zh,...source.tooltip_zh};
  const fields={workflow,sampling,image_size,comfyui,selected_tags,tags,prompt_parts,final_prompt,random_plan,tooltip_zh};
  let images=source.images;
  if (!Array.isArray(images)) {
    // Prefer Studio's persisted copy. A partially failed save must never shift
    // the mapping from a ComfyUI image to its thumbnail.
    const saved=source.saved?.images || [], live=comfyui.images || [];
    images=live.length ? live.map((image,i)=>{
      const item=saved[i];
      if (item?.asset_path && saved.length===live.length &&
          (!item.source?.filename || item.source.filename===image.filename)) return item;
      return image;
    }) : saved;
  }
  return {...source,...fields,images,metadata:{...meta,...fields},[normalisedWork]:true};
}

// A favorite identifies the saved generation, including all images in that
// record. The live result has a saved asset path before it has a gallery name.
const workFavorites=(()=>{
  const key="anima.studio.gallery.favorites.v1";
  const valid=name=>typeof name==="string" && /^\d{8}-\d{6}-[\w-]{1,180}$/.test(name);
  function nameOf(run) {
    const path=run?.images?.find(image=>image.asset_path)?.asset_path;
    const name=path?.split("/")[0];
    return valid(name) ? name : null;
  }
  function pending() {
    try {
      const names=JSON.parse(localStorage.getItem(key) || "[]");
      if (Array.isArray(names)) return names.filter(valid);
    } catch {}
    return [];
  }
  // An older, running service can continue draining its queue. Keep only IDs
  // locally until the service supports the shared on-disk index.
  let names=new Set(pending()), connected=false, imported=false, busy=false, revision=0;
  function paint(button) {
    const on=names.has(button.dataset.workFavorite);
    button.setAttribute("aria-pressed",String(on));
    button.title=on ? "取消收藏" : "收藏作品";
    button.setAttribute("aria-label",button.title);
    button.disabled=busy;
  }
  function sync() {
    for (const button of document.querySelectorAll("[data-work-favorite]")) paint(button);
  }
  function bind(button,run,notify=announce) {
    const name=nameOf(run);
    button.hidden=!name;
    if (!name) {
      delete button.dataset.workFavorite;
      button.onclick=null;
      return;
    }
    button.dataset.workFavorite=name;
    paint(button);
    button.onclick=()=>set([name],!names.has(name),notify);
  }
  function button(run) {
    const el=document.createElement("button");
    el.type="button";
    el.className="work-favorite";
    el.innerHTML=studioIcon("heart");
    bind(el,run);
    return el;
  }
  async function set(ids,favorite,notify=announce,importing=false) {
    if (busy || !ids.length) return false;
    const before=names;
    names=new Set(names);
    for (const id of ids) favorite ? names.add(id) : names.delete(id);
    revision++;
    busy=true;
    sync();
    try {
      if (connected) {
        const data=await api("/api/generated/favorites",{method:"POST",headers:{"X-Anima-Studio":"gallery"},
          body:JSON.stringify({names:ids,favorite})});
        names=new Set(data.gallery_favorites);
        if (importing) {
          // A blocked storage cleanup must not trigger another import on every refresh.
          imported=true;
          try { localStorage.removeItem(key); } catch {}
        }
      } else {
        localStorage.setItem(key,JSON.stringify([...names]));
      }
      const missing=favorite && ids.some(id=>!names.has(id));
      if (!importing) notify(missing ? "部分作品已移除，请刷新图库。" :
        (favorite ? "已收藏" : "已取消收藏")+(ids.length>1 ? " "+ids.length+" 件作品" : ""));
      workChanges.emit("favorites");
      return true;
    } catch (error) {
      names=before;
      notify(connected ? "收藏保存失败，请刷新图库后重试。" : "无法保存收藏，请检查浏览器本地存储。");
      return false;
    } finally {
      busy=false;
      revision++;
      sync();
    }
  }
  function connect(stored,expected=revision) {
    if (stored===null) {
      // Do not fall back to a second store when an existing index is unreadable.
      connected=true;
      return;
    }
    if (!Array.isArray(stored) || busy || expected!==revision) return;
    names=new Set(stored);
    const legacy=imported ? [] : pending();
    connected=true;
    if (legacy.length) return set(legacy,true,announce,true);
    sync();
  }
  function forget(ids) {
    if (!ids.some(id=>names.has(id))) return;
    for (const name of ids) names.delete(name);
    if (!connected) {
      try { localStorage.setItem(key,JSON.stringify([...names])); } catch {}
    }
    revision++;
    sync();
  }
  window.addEventListener("storage",event=>{
    if (connected || (event.key!==key && event.key!==null)) return;
    names=new Set(pending());
    revision++;
    sync();
    workChanges.emit("favorites");
  });
  return {nameOf,button,bind,set,connect,forget,has:name=>names.has(name),get revision(){return revision;}};
})();

async function fetchWorkRecord(name,trash=false) {
  const url="/api/generated/record?"+new URLSearchParams({name,trash:trash?"1":"0"});
  const response=await studioRequest(url);
  // Older servers match the record URL to a POST-only route. Never guess
  // which result to delete from its list position or a partial search match.
  if (response.status===405) {
    const {items}=await listWorks({q:name,trash,pageSize:4});
    const match=items.find(item=>item.name===name);
    if (match) return match;
  } else {
    const data=await response.json();
    if (response.ok && data.item?.name===name) return workRecord(data.item);
    if (data.error) throw Error(data.error);
  }
  throw Error("作品已变化，请刷新图库后重试。");
}

async function listWorks({page=1,pageSize=24,q="",tags=[],trash=false,favorites=false,timeline=false,signal}={}) {
  const params=new URLSearchParams({page,page_size:pageSize});
  if (timeline) {
    params.set("timeline","1");
    params.set("tag_options","1");
  }
  for (const tag of tags) params.append("tag",tag);
  if (trash) params.set("trash","1");
  if (favorites) params.set("favorites","1");
  if (q.trim()) params.set("q",q.trim());
  const data=await api("/api/generated?"+params,{signal});
  return {...data,items:data.items.map(item=>workRecord(item))};
}

// Compatibility for a running Studio that cannot restart until its queue drains.
// Look at actual files only when the same ComfyUI output has been returned twice.
const sameSavedOutput=(()=>{
  const verified=new Set();
  return async function(a,b,signal) {
    const seed=a.workflow?.seed;
    if (!/^\d+$/.test(String(seed)) || String(seed)!==String(b.workflow?.seed) ||
        !a.final_prompt || a.final_prompt!==b.final_prompt || !a.images.length ||
        a.images.length!==b.images.length || a.errors?.length || b.errors?.length ||
        a.saved?.errors?.length || b.saved?.errors?.length) return false;
    for (const [i,x] of a.images.entries()) {
      const y=b.images[i], p=x.source, q=y.source;
      if (!x.asset_path || !y.asset_path || !p?.filename || p.type!=="output" || q?.type!=="output" ||
          p.filename!==q.filename || p.subfolder!==q.subfolder || x.bytes!==y.bytes) return false;
    }
    const id=a.revision && b.revision && JSON.stringify([a.name,a.revision,b.name,b.revision]);
    if (id && verified.has(id)) return true;
    const bytes=async image=>{
      const response=await fetch(generatedAssetUrl(image.asset_path,false),{mode:"same-origin",redirect:"error",signal});
      if (!response.ok) return null;
      return new Uint8Array(await response.arrayBuffer());
    };
    try {
      for (const [i,image] of a.images.entries()) {
        const [x,y]=await Promise.all([bytes(image),bytes(b.images[i])]);
        if (!x?.length || x.length!==y?.length || !x.every((v,n)=>v===y[n])) return false;
      }
    } catch (e) {
      if (signal?.aborted) throw e;
      return false;
    }
    if (id) verified.add(id);
    return true;
  };
})();

async function collapseLegacyOutputs(data,query,signal) {
  if (!data.timeline || query.trash || data.outputs_deduplicated) return;
  const candidates=new Map(), duplicate=new Set();
  data.timeline.forEach((entry,i)=>{
    const file=entry.asset_path?.split("/").at(-1);
    if (!file || !/^\d{3,}-/.test(file)) return;
    if (!candidates.has(file)) candidates.set(file,[]);
    const list=candidates.get(file);
    list.push(i);
    if (list.length>1) duplicate.add(list);
  });
  if (!duplicate.size) return;
  const {page_size:size,localPage,timeline}=data, hidden=new Set();
  const source=browsePages(size,data,async (page,requestSignal)=>{
    const result=localPage ? await localPage(page) :
      await listWorks({...query,page,pageSize:size,signal:requestSignal});
    if (result.total!==timeline.length || result.items.some((r,i)=>timeline[(page-1)*size+i]?.name!==r.name))
      throw Object.assign(Error("图库已更新，请刷新。"),{galleryChanged:true});
    return result;
  });
  for (const list of duplicate) {
    const group=[];
    for (const i of list) group.push(...await source(i,i+1));
    group.sort((a,b)=>String(a.created_at).localeCompare(String(b.created_at)) ||
      (b.comfyui.timing?.execution_s || 0)-(a.comfyui.timing?.execution_s || 0));
    for (let i=1;i<group.length;i++) for (let j=0;j<i;j++) {
      if (!hidden.has(group[j].name) && await sameSavedOutput(group[j],group[i],signal)) {
        hidden.add(group[i].name);
        break;
      }
    }
  }
  if (!hidden.size) return;
  const order=timeline.map((_,i)=>i).filter(i=>!hidden.has(timeline[i].name));
  data.timeline=order.map(i=>timeline[i]);
  data.total=order.length;
  data.page_count=Math.max(1,Math.ceil(order.length/size));
  data.page=Math.min(data.page,data.page_count);
  data.localPage=async page=>{
    const slice=order.slice((page-1)*size,page*size);
    const items=slice.length ? await source(slice[0],slice.at(-1)+1) : [];
    return {page,total:order.length,items:items.filter(item=>!hidden.has(item.name))};
  };
  data.items=(await data.localPage(data.page)).items;
}

// With a previous server still running, index only the pages needed for
// a tag search or a favorite. Never load unrelated images for this fallback.
function runningGalleryIndex(trash,favorites=false) {
  const cache=new Map();
  function index(work) {
    const words=new Map();
    const labels=promptLabelsFor(work.tags,work.tooltip_zh);
    const saved=work.selected_tags.length ? work.selected_tags : work.tags;
    for (const entry of [work.final_prompt,...saved]) {
      const raw=typeof entry==="string" ? entry : entry?.raw || entry?.name || "";
      const parts=promptParts(raw);
      for (const part of parts) {
        const value=conflictKey(promptWordKey(part));
        if (!value || words.get(value)) continue;
        words.set(value,wordZh(part.trim(),labels));
      }
    }
    return {work,words};
  }
  async function filter(data,query,signal) {
    const {timeline,page_size:size}=data, byName=new Map(timeline.map(t=>[t.name,t]));
    const included=t=>!favorites || workFavorites.has(t.name);
    if (!query.q) {
      for (const [name,row] of cache) if (!byName.has(name) || byName.get(name).version!==row.version) cache.delete(name);
    }
    function remember(items) {
      for (const work of items) {
        const t=byName.get(work.name);
        if (t && included(t) && (!cache.has(work.name) || cache.get(work.name).work.revision!==work.revision))
          cache.set(work.name,{...index(work),version:t.version});
      }
    }
    remember(data.items);
    // Sequential, metadata only. New saves at the head won't shift rows:
    // merge by record name and stop as soon as all requested names exist.
    const batch=48;
    for (let i=0;i<timeline.length;i+=batch) {
      if (timeline.slice(i,i+batch).every(t=>!included(t) || cache.has(t.name))) continue;
      const part=await listWorks({page:i/batch+1,pageSize:batch,trash,q:query.q,tags:query.tags,signal});
      remember(part.items);
    }
    if (timeline.some(t=>included(t) && !cache.has(t.name))) throw Error("图库已变化，请刷新图库。");
    const options=new Map(), matches=new Set();
    for (const entry of timeline) {
      if (!included(entry)) continue;
      const name=entry.name, {words}=cache.get(name);
      if (!query.tags.every(tag=>words.has(tag))) continue;
      matches.add(name);
      for (const [value,zh] of words) {
        if (query.tags.includes(value)) continue;
        if (!options.has(value)) options.set(value,{value,zh,count:0});
        const item=options.get(value);
        item.zh ||= zh;
        item.count++;
      }
    }
    data.tag_options=[...options.values()];
    if (!favorites && !query.tags.length) return;
    data.timeline=timeline.filter(t=>matches.has(t.name));
    data.total=data.timeline.length;
    data.page=Math.max(1,Math.min(data.page,Math.ceil(data.total/size)));
    const filtered=data.timeline.map(t=>cache.get(t.name).work);
    data.localPage=page=>({page,total:filtered.length,items:filtered.slice((page-1)*size,page*size)});
    data.items=data.localPage(data.page).items;
  }
  return {trash,favorites,filter};
}

function workImageFrame(run,image,trash=false) {
  const file=image.asset_path ? {asset_path:image.asset_path,trash} : null;
  const src=file ? generatedAssetUrl(file.asset_path,trash) : image.url;
  return {src,name:image.filename || "生成图片",run,file};
}

function galleryPreviewUrl(src,version,kind) {
  return src+"?thumb="+kind+"&v="+encodeURIComponent(version);
}

function workImageButton({run,src,name,file},scope,version) {
  const thumb=scope===els.galleryGrid && file && version ? galleryPreviewUrl(src,version,"card") : null;
  const button=previewButton(src,name,scope,run,file,thumb);
  if (file && scope===els.resultsArea) {
    button.addEventListener("keydown",event=>{
      if (!isDeleteKey(event) || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      requestImageRemoval({run,file},()=>button.isConnected && document.activeElement===button);
    });
  }
  return button;
}

async function copyWorkImage(button,img,notify=announce,current=()=>true) {
  if (button.disabled) return;
  if (!navigator.clipboard?.write || typeof ClipboardItem==="undefined") {
    return notify("当前浏览器不支持复制图片，请使用「下载原图」。");
  }
  button.disabled=true;
  try {
    await writeClipboardImage(img);
    if (current()) notify("已复制图片");
  } catch (error) {
    if (current()) notify(error.name==="NotAllowedError"
      ? "请允许浏览器访问剪贴板后重试。"
      : "图片复制失败，请使用「下载原图」。");
  } finally {
    if (current()) button.disabled=false;
  }
}

function appendFileActions(actions,{src,name,file},original) {
  if (original) {
    const copy=document.createElement("button");
    copy.type="button";
    copy.className="copy-work-image";
    copy.title="复制图片";
    copy.setAttribute("aria-label",copy.title);
    copy.innerHTML=studioIcon("images");
    copy.disabled=!original.naturalWidth;
    original.addEventListener("load",()=>{copy.disabled=false;},{once:true});
    copy.onclick=()=>copyWorkImage(copy,original);
    actions.append(copy);
  }
  if (file) {
    const folder=document.createElement("button");
    folder.type="button";
    folder.className="gallery-reveal";
    folder.title="在文件夹中显示";
    folder.setAttribute("aria-label",folder.title+" "+name);
    folder.innerHTML=studioIcon("folder");
    folder.onclick=()=>openGalleryLocation(folder,file);
    actions.append(folder);
  }
  // Before the gallery copy is available, Studio still serves the original.
  if (!file && !src?.startsWith("/api/comfy-image?")) return;
  const download=document.createElement("a");
  download.className="gallery-download";
  download.title="下载原图";
  download.setAttribute("aria-label",download.title+" "+name);
  download.setAttribute("href",src);
  download.setAttribute("download",name);
  download.innerHTML=studioIcon("save-image");
  actions.append(download);
}

// Keep the run controls beside the disclosure. For multi-image runs only the
// file controls follow each photo, so they always act on the image above.
function appendWorkImages(parent,run,scope,trash=false) {
  const toolbar=document.createElement("div");
  toolbar.className="gallery-file-actions";
  if (!trash) toolbar.append(...workActionButtons(run,true));
  const recent=scope===els.resultsArea;
  for (const image of run.images) {
    const frame=workImageFrame(run,image,trash);
    const preview=workImageButton(frame,scope,image.preview_version);
    // Recent results already show full-size originals. Never copy a grid thumbnail.
    const original=recent ? previewFrames.get(preview).img : null;
    if (run.images.length===1) {
      parent.append(preview);
      appendFileActions(toolbar,frame,original);
    } else {
      const photo=document.createElement("div"), files=document.createElement("div");
      photo.className=recent ? "result-photo" : "gallery-photo";
      files.className="gallery-file-actions";
      photo.append(preview);
      appendFileActions(files,frame,original);
      if (files.childElementCount) photo.append(files);
      parent.append(photo);
    }
  }
  return toolbar;
}

async function openGalleryLocation(button,target,notify=announce) {
  if (button.disabled) return;
  button.disabled=true;
  try {
    await api("/api/generated/reveal",{
      method:"POST",headers:{"X-Anima-Studio":"gallery"},body:JSON.stringify(target)
    });
  } catch (error) {
    notify(error.message || "无法打开文件夹，请刷新图库后重试。");
  } finally {
    button.disabled=false;
  }
}

function appendWorkContent(body,run,before=null) {
  appendWorkTags(body,run,before);
  appendWorkActions(body,run,run.workflow);
}

function appendResult(result, title = "Generated", request = {}) {
  const run=workRecord(result,request);
  const {images}=run;
  if (result.error && !images.length) return;
  const name=workFavorites.nameOf(run) || run.name;
  if (run.studio_seq && Array.from(els.resultsArea.children).some(node=>
      node.dataset.seq===String(run.studio_seq) || (name && node.dataset.savedWork===name))) return false;
  const card=Object.assign(document.createElement("article"),{className:"result-card"});
  if (run.studio_seq) card.dataset.seq=String(run.studio_seq);
  const toolbar=images.length ? appendWorkImages(card,run,els.resultsArea) : null;
  if (name) {
    const previous=els.resultsArea.firstElementChild;
    const last=previewFrames.get(previous?.querySelector(".preview-trigger"))?.run;
    // Older services lack the reused flag. Only compare an adjacent result
    // with the very same ComfyUI output, leaving unrelated jobs synchronous.
    if (last?.images[0]?.source?.filename && last.images[0].source.filename===images[0]?.source?.filename) {
      sameSavedOutput(last,run).then(same=>{
        if (!same || previous.parentNode!==els.resultsArea || card.parentNode!==els.resultsArea) return;
        card.remove();
        byId("resultCount").textContent=els.resultsArea.childElementCount;
      });
    }
    card.dataset.savedWork=name;
    card.append(workFavorites.button(run));
  }
  const body=Object.assign(document.createElement("div"),{className:"result-body"});
  body.innerHTML=`
    <h3>${escapeHtml(title)}${escapeHtml(timingLabel(run.comfyui.timing))}</h3>
    <p>${escapeHtml(savedWorkPrompt(run))}</p>
  `;
  if (run.random_plan?.count!=null) {
    const summary = document.createElement("p"), plan = run.random_plan;
    summary.textContent = ["随机搭配 "+plan.count+" / "+plan.limit+" 项",...(plan.notes || [])].join(" · ");
    body.append(summary);
  }
  const workflowName = run.workflow.label || run.workflow.id || "";
  if (result.workflow_path || workflowName) {
    const workflowLine=body.ownerDocument.createElement("p");
    workflowLine.textContent = `工作流 · ${workflowName || "已配置"}${result.workflow_path ? ` (${result.workflow_path})` : ""}`;
    body.append(workflowLine);
  }
  appendWorkContent(body,run);
  if (!images.length) {
    const note=Object.assign(document.createElement("p"),{className:"error-text"});
    note.textContent = run.comfyui.submitted ? "ComfyUI 没有返回图片。" : "已保存工作流，未提交到 ComfyUI。";
    body.appendChild(note);
  }
  if (result.saved && result.saved.dir) {
    const saved=body.ownerDocument.createElement("p");
    saved.textContent = `保存位置 · ${result.saved.dir}`;
    body.append(saved);
  }
  if (toolbar?.childElementCount) card.append(toolbar);
  card.append(images.length ? generationDetails(body) : body);
  if (run.studio_seq) {
    const next=Array.from(els.resultsArea.children).find(node=>Number(node.dataset.seq||0)<run.studio_seq);
    els.resultsArea.insertBefore(card,next||null);
  } else els.resultsArea.prepend(card);
  const recent = byId("recent");
  if (recent.hidden) recent.open = true;
  recent.hidden = false;
  byId("resultCount").textContent = els.resultsArea.childElementCount;
  return true;
}

function removeRecentWorks(names) {
  const removed=new Set(names);
  for (const card of els.resultsArea.querySelectorAll("[data-saved-work]")) {
    if (removed.has(card.dataset.savedWork)) card.remove();
  }
  const count=els.resultsArea.childElementCount;
  byId("resultCount").textContent=count;
  byId("recent").hidden=!count;
}

function generationDetails(body) {
  const info = document.createElement("details");
  info.className = "gallery-info";
  const summary = document.createElement("summary");
  summary.innerHTML = '<span class="show-info">查看生成详情</span><span class="hide-info">收起生成详情</span>' + studioIcon("down");
  info.append(summary,body);
  return info;
}

function generatedAssetUrl(assetPath,trash=state.galleryTrash) {
  const route=trash ? "generated-trash" : "generated-assets";
  return `/${route}/${String(assetPath || "").split("/").map(part => encodeURIComponent(part)).join("/")}`;
}

function savedWorkPrompt(run) {
  // Keep the exact generation text, including weights, escapes and line breaks.
  return [run.final_prompt, run.metadata?.final_prompt].find(value=>typeof value==="string" && value.trim()) || "";
}

function hasWorkPrompt(run) {
  return !!(savedWorkPrompt(run) || run.metadata?.tags?.length || run.tags?.length || run.selected_tags?.length || run.metadata?.selected_tags?.length);
}

async function copyPromptText(prompt, notify, failure) {
  try {
    await writeClipboard(prompt);
  } catch {
    return notify(failure);
  }
  notify("已复制提示词");
}

async function copyWorkPrompt(run, notify=announce) {
  const prompt=savedWorkPrompt(run);
  if (!prompt) return notify("这件作品没有保存提示词");
  return copyPromptText(prompt,notify,"无法访问剪贴板，请在生成详情中选中提示词手动复制。");
}

// Keep the compact gallery bar and the expanded controls in the same order,
// with identical availability, icons and behavior.
function workActionButtons(run, iconsOnly=false) {
  const buttons=[];
  function add(className,icon,label,action,title=label) {
    const button=document.createElement("button");
    button.type="button";
    button.title=title;
    button.innerHTML=studioIcon(icon);
    if (iconsOnly) {
      button.setAttribute("aria-label",label);
    } else {
      button.className=className;
      button.append(label);
    }
    button.onclick=action;
    buttons.push(button);
    return button;
  }
  if (hasWorkPrompt(run)) {
    add("reuse-work","layers","复用全部设置",()=>reuseWork(run));
    add("use-work-prompt","tags","仅用提示词",()=>useWorkPrompt(run));
  }
  const seed=run.workflow?.seed;
  if (generationRules.validSeed(seed)) {
    const button=add("small-button seed-copy","dice","复用 Seed · "+seed,()=>{
      localControls.setSeed(String(seed));
      if (iconsOnly) announce("已固定 Seed · "+seed);
      else button.lastChild.textContent="已固定 · "+seed;
    });
  }
  if (savedWorkPrompt(run)) {
    add("copy-work-prompt","copy","复制提示词",()=>copyWorkPrompt(run),"复制完整正向提示词");
  }
  return buttons;
}

function appendWorkActions(body, run, workflow) {
  if (Array.isArray(workflow?.loras)) {
    const line=document.createElement("div");
    line.className="work-loras";
    line.textContent="LoRA · "+(workflow.loras.map(item=>String(item.name).replace(/\.safetensors$/i,"")+
      " × "+(item.strength_model ?? 1)+(item.enabled===false ? "（已停用）" : "")).join("，") || "无");
    body.append(line);
  }
  const actions=document.createElement("div");
  actions.className="work-prompt-actions";
  actions.append(...workActionButtons(run));
  if (actions.childElementCount) body.append(actions);
}

function workPrompt(source) {
  const run=workRecord(source), meta=run.metadata;
  const saved=run.tags.length ? run.tags : run.selected_tags;
  const labels=promptLabelsFor(saved,run.tooltip_zh);
  const tags=[];
  for (const entry of saved) {
    const raw=typeof entry==="string" ? entry : entry?.raw || entry?.name;
    if (!raw) continue;
    const tag=typeof entry==="string" ? {} : entry;
    tags.push({...tag,name_zh:tag.name_zh || wordZh(raw,labels),id:tag.id || "restored-"+tags.length+"-"+slugForId(raw),
      type:tag.type || "tag", name:tag.name || raw,raw});
  }
  const final=meta.prompt_parts?.positive_source ?? savedWorkPrompt(run);
  const negative=run.workflow.negative_prompt;
  const parts=meta.prompt_parts || {};
  if (typeof parts.raw_prefix==="string" && typeof parts.extra_direction==="string") {
    return {tags,final,negative,prefix:parts.raw_prefix,extra:parts.extra_direction};
  }
  // Older runs only saved the final text and ordered tags. Locate that block
  // without treating the commas inside a clothing/character entry as new chips.
  const tokens=text=>promptParts(text).map(s=>s.trim()).filter(Boolean);
  const literal=text=>text.replace(/\\([()])/g,"$1");
  const values=tokens(final), raw=tokens(tagPromptValues(tags).join(", "));
  const matchAt=(block,start)=>block.every((value,i)=>literal(values[start+i] || "")===literal(value));
  const start=raw.length ? values.findIndex((_,i)=>matchAt(raw,i)) : -1;
  const defaults=tokens(state.defaultPrefix || "");
  const cut=start>=0 ? start : (matchAt(defaults,0) ? defaults.length : 0);
  const prefix=cut===defaults.length && matchAt(defaults,0) ? state.defaultPrefix : values.slice(0,cut).join(", ");
  let rest=values.slice(cut+(start>=0 ? raw.length : 0));
  if (start<0 && raw.length) {
    for (const word of raw) {
      const at=rest.findIndex(v=>literal(v)===literal(word));
      if (at>=0) rest.splice(at,1);
    }
  }
  return {tags,final,negative,prefix,extra:rest.join(", ")};
}

async function reuseWork(source, ready=()=>true, notify=announce) {
  const run=workRecord(source);
  const {workflow:wf,image_size:size,sampling}=run;
  const option=state.workflows.find(item=>item.id===wf.id);
  try {
    if (!option || !Array.isArray(wf.loras) || !generationRules.validSeed(wf.seed) ||
        !generationRules.valid("image_width",size.width) || !generationRules.valid("image_height",size.height) ||
        !generationRules.valid("steps",sampling.steps) || !generationRules.valid("cfg",sampling.cfg))
      throw Error("缺少工作流、Seed、LoRA 或采样记录，可选择「仅用提示词」");
    if (wf.components && Object.entries(wf.components).some(([k,v])=>option.components?.[k]!==v))
      throw Error("工作流的模型或采样器已变化，无法完整复用");
    const stackKey=items=>JSON.stringify((items || []).map(x=>[x.name,x.enabled!==false,Number(x.strength_model ?? 1)]));
    if ((wf.id==="base" && wf.loras.length) ||
        (wf.id==="turbo" && stackKey(wf.loras)!==stackKey(option.preset_loras)))
      throw Error("工作流的原始 LoRA 预设已变化");
    const fingerprint=()=>JSON.stringify([captureDraft(),generationSettings()]);
    const before=fingerprint();
    const local=await localControls.forWork(wf);
    if (before!==fingerprint()) throw Error("工作区已发生变化，请重新选择作品");
    if (!ready()) return;
    // Reproduce this one frame using the exact saved 64-bit seed.
    useWorkPrompt(run,{...generationSettings(),...size,...sampling,workflow:wf.id,local,count:1,open:true});
  } catch(error) {
    notify(error.message+"，已保留当前工作区");
  }
}

function useWorkPrompt(source, settings=null) {
  const run=workRecord(source);
  const draft=workPrompt(run);
  if (!draft.final && !draft.tags.length) return announce("这件作品没有保存提示词");
  const before=captureDraft();
  const previous=settings && generationSettings();
  const defaultNegative=typeof draft.negative!=="string";
  if (settings) {
    applyGenerationSettings(settings);
    const wf=run.workflow;
    if (wf?.negative_custom===false && draft.negative===workflowNegative()) draft.negative=undefined;
  }
  if (!draft.final) draft.final=null;
  setGalleryMode(false);
  setPanel(true);
  restoreDraft(draft,typeof run.metadata?.prompt_parts?.raw_prefix==="string");
  byId("finalEdit").open=true;
  els.finalPromptInput.focus({preventScroll:true});
  els.finalPromptInput.scrollTop=0;
  const notice=byId("libraryNotice");
  announce(settings ? "已复用生成设置，固定原图 Seed，生成张数为 1"+(defaultNegative ? "。原图未记录负向词，沿用工作流默认值" : "")
    : state.selected.size ? "已带入提示词和 "+state.selected.size+" 个标签" : "已带入提示词，原记录没有独立标签");
  const undo=document.createElement("button");
  undo.type="button";
  undo.className="undo-prompt";
  undo.textContent="撤销";
  undo.onclick=()=>{
    if (previous) applyGenerationSettings(previous);
    restoreDraft(before);
    announce(previous ? "已恢复之前的工作区" : "已恢复之前的提示词");
  };
  notice.append(undo);
  clearTimeout(notice._timer);
  notice._timer=setTimeout(()=>{notice.hidden=true;undo.remove();},7000);
}

function formatDateTime(value){
  if (!value) return "";
  const instant=new Date(value);
  return Number.isFinite(instant.valueOf()) ? instant.toLocaleString() : value;
}

function imageSizeLabel(size){
  const {width,height}=size ?? {};
  return width && height ? [width,height].join(" x ") : "size unknown";
}

function samplingLabel(sampling){
  const {steps,cfg}=sampling ?? {};
  return steps || cfg!==undefined ? (steps || "?")+" steps / CFG "+(cfg ?? "?") : "sampling unknown";
}

function workflowLabel(workflow){
  const {id,label}=workflow ?? {};
  return label || id || "workflow unknown";
}

function appendWorkTags(body, run, before=null, {fallback="",notify=announce}={}) {
  const tags=Array.isArray(run.metadata?.tags) ? run.metadata.tags : Array.isArray(run.tags) ? run.tags : [];
  const saved=run.selected_tags?.length ? run.selected_tags : run.metadata?.selected_tags;
  const entries=saved?.length ? (Array.isArray(saved) ? saved : [saved]) : tags.length ? tags : [fallback || savedWorkPrompt(run)];
  const labels=promptLabelsFor(entries===tags ? tags : [...tags,...entries],run.tooltip_zh,run.metadata?.tooltip_zh);
  const raw=entry=>typeof entry==="string" ? entry : String(entry?.raw || entry?.name || "");
  const byWord=new Map(tags.filter(t=>t && typeof t==="object").map(t=>[promptWordKey(raw(t)),t]));
  const list=document.createElement("div");
  list.className="gallery-tag-list";
  const active=highlightedPromptWords(), seen=new Set();
  // Keep the saved prompt intact. A click picks one word, even for a compound preset.
  for (const entry of entries) {
    for (const part of promptParts(raw(entry))) {
      const value=part.trim(), key=promptWordKey(value);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const tag=byWord.get(key) || (typeof entry==="object" && promptWordKey(raw(entry))===key ? entry : null);
      const {zh,name}=promptWordLabel(value,labels);
      const source=tag?.source_group==="r18" || String(tag?.id || "").startsWith("r18-") ? "r18" : "gallery";
      const button=document.createElement("button");
      button.type="button";
      button.dataset.word=key;
      button.dataset.label=name;
      button.title=value;
      button.innerHTML='<span>'+chipLabel(button.dataset.label,zh)+'</span>';
      paintPromptWord(button,active);
      button.addEventListener("click",event=>{
        togglePromptWord(value,zh,source,event);
        if (byId("manualActions").hidden) setMode("selected");
        notify((button.getAttribute("aria-pressed")==="true" ? "已加入工作区 · " : "已从工作区移除 · ")+button.dataset.label);
      });
      list.append(button);
    }
  }
  if (list.childElementCount) body.insertBefore(list,before);
  return list.childElementCount;
}

function workTimings(timing) {
  const parts=[];
  for (const [key,label] of [["execution_s","执行"],["queue_s","排队"],["elapsed_s","提交至返回"]]) {
    const value=timing?.[key];
    if (Number.isFinite(value) && (key!=="queue_s" || value>=0.01)) parts.push([label,value.toFixed(2)+" 秒"]);
  }
  return parts;
}

function timingLabel(timing,separator=" · ") {
  const parts=workTimings(timing);
  return parts.length ? separator+parts.map(row=>row.join(" ")).join(" · ") : "";
}
