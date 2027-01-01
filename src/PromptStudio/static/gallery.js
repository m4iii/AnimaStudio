let galleryLoadTimer;
let galleryArchiveAvailable=false;

function galleryView() {
  return state.galleryFavorites ? "favorites" : state.galleryTrash ? "trash" : "gallery";
}
function setGalleryMode(active,favorites=false) {
  // Only one header search is active. Discard pending suggestions on navigation.
  if (active || !byId("searchPage").hidden) studioSearch.exit();
  closeWorkMenu();
  dismissChoices();
  if (!active) {
    galleryReturn=null;
    gallerySearch.dismiss();
    clearGallerySelection();
    clearTimeout(galleryLoadTimer);
    galleryLoadTimer=undefined;
  }
  for (const [node,token,enabled] of [[els.galleryPage,"hidden",!active],
      [document.body,"gallery-active",active],[els.workspace,"gallery-mode",active]]) {
    node.classList.toggle(token,enabled);
  }
  byId("studioSearch").hidden=active;
  byId("historySearch").hidden=!active;
  byId("homeBtn").setAttribute("aria-current", active ? "false" : "page");
  els.galleryBtn.setAttribute("aria-current", active ? "page" : "false");
  els.reloadDataBtn.hidden = active;
  els.refreshGalleryBtn.hidden = !active;
  byId("focusGallery").hidden = active;
  if (narrowScreen.matches) setPanel(false);
  window.scrollTo({left:0,top:0,behavior:"auto"});
  if (active) {
    if (state.galleryFavorites!==favorites || state.galleryTrash) return switchGallery(false,favorites);
    if (!state.galleryLoaded) return loadGallery(!!galleryRead);
    galleryFlow.resize();
  }
}

const galleryFlow=continuousGrid(els.galleryGrid,{zoom:false});
const galleryZoom=createBrowseZoom("anima.studio.gallery.zoom",(grid,value)=>{
  const tile=186+36*Number(value);
  grid.browseSizes={tile,scale:tile/330};
  grid.style.setProperty("--tile",tile+"px");
  grid.style.setProperty("--gallery-scale",String(grid.browseSizes.scale));
});
galleryZoom.bind(byId("galleryZoom"),els.galleryGrid,galleryFlow);
let galleryRead=null, galleryLoading;
let runningIndex=null;
let galleryReturn=null;

function locateGalleryReturn() {
  const target=galleryReturn;
  if (!target || !galleryRead || !state.galleryLoaded) return;
  const {entries}=galleryRead.snapshot;
  const index=entries.findIndex(row=>row.name===target.name);
  // A removed favorite may no longer be in this filtered list.
  if (index<0) {
    galleryReturn=null;
    els.galleryGrid.focus({preventScroll:true});
    return;
  }
  galleryFlow.reveal(index,row=>{
    if (target!==galleryReturn || byId("imagePreview").open) return;
    galleryReturn=null;
    const card=row.querySelector('[data-browse-index="'+index+'"]');
    if (!card) return;
    const button=[...card.querySelectorAll(".preview-trigger")].find(btn=>
      previewFrames.get(btn)?.file?.asset_path===target.path);
    if (!button) return;
    // A multi-image generation can be taller than the viewport.
    const box=button.getBoundingClientRect(), grid=els.galleryGrid.getBoundingClientRect();
    if (box.height && grid.height && (box.top<grid.top || box.bottom>grid.bottom))
      els.galleryGrid.scrollTop+=box.top-grid.top+(box.height-grid.height)/2;
    button.focus({preventScroll:true});
    button.animate?.([
      {outline:"3px solid var(--accent)",outlineOffset:"-3px",offset:0.55},
      {outline:"3px solid transparent",outlineOffset:"-3px"},
    ],{duration:1250,easing:"ease-out"});
  });
}

// The API still pages through metadata. Visible time ranges are independent of
// those page boundaries and do not insert spacer rows into the grid.
let galleryPeriod=null, selectingPeriod=null;
function galleryTimeline(entries,trash,now=new Date()) {
  const dayKey=d=>d.getFullYear()+"-"+(d.getMonth()+1)+"-"+d.getDate();
  const today=dayKey(now), yesterday=new Date(now);
  yesterday.setDate(yesterday.getDate()-1);
  const previous=dayKey(yesterday);
  const pad=n=>String(n).padStart(2,"0");
  const counts=new Map();
  const timeline=entries.map(entry=>{
    const date=new Date(entry.created_at);
    const valid=Number.isFinite(date.getTime());
    const day=valid ? dayKey(date) : "";
    const hour=pad(date.getHours());
    const title=!valid ? "时间未知" : day===today ? "今天" : day===previous ? "昨天" :
      (date.getFullYear()===now.getFullYear() ? "" : date.getFullYear()+"年")+
      (date.getMonth()+1)+"月"+date.getDate()+"日";
    counts.set(day,(counts.get(day) || 0)+1);
    const url=entry.asset_path && entry.version && generatedAssetUrl(entry.asset_path,trash);
    return {name:entry.name,day,hour,title,caption:valid ? title+" "+hour+":"+pad(date.getMinutes()) : title,
      tiny:url && galleryPreviewUrl(url,entry.version,"small"),
      card:url && galleryPreviewUrl(url,entry.version,"card")};
  });
  const markers=[];
  for (const [i,item] of timeline.entries()) {
    const hours=item.day && (counts.get(item.day)>60 || counts.size===1 && timeline.length>12);
    const title=item.title+(hours ? " "+item.hour+"时" : "");
    if (markers.at(-1)?.title!==title) markers.push({start:i,title});
    markers.at(-1).endIndex=i+1;
  }
  return {timeline,markers};
}

function galleryPeriodChanged(period,entries=[]) {
  galleryPeriod=period;
  periodWorks=period ? entries.slice(period.start,period.endIndex) : [];
  els.gallerySummary.textContent=(period ? period.title+" · " : "")+"共 "+state.galleryTotal.toLocaleString()+" 条记录";
  byId("pickPageLabel").textContent="全选本时段";
  byId("pickPage").title=period ? period.title+" · "+periodWorks.length+" 件作品" : "";
  syncPicked();
}
function galleryPosition() {
  return {...galleryFlow.anchor(),total:state.galleryTotal};
}

async function loadGallery(keepPosition=false,position=null) {
  clearTimeout(galleryLoadTimer);
  galleryLoadTimer=undefined;
  closeWorkMenu();
  const requestId=++state.galleryRequest;
  galleryLoading?.abort();
  galleryLoading=typeof AbortController==="function" ? new AbortController() : null;
  const query={trash:state.galleryTrash,favorites:state.galleryFavorites,q:state.galleryQuery,tags:gallerySearch.keys()};
  const favoriteRevision=workFavorites.revision;
  const anchor=position || (keepPosition && galleryPosition());
  const page=anchor ? Math.floor(anchor.start/state.galleryPageSize)+1 : 1;
  if (!keepPosition) {
    galleryFlow.clear();
    galleryRead=null;
    galleryPeriod=null;
    periodWorks=[];
    syncPicked();
    els.galleryGrid.innerHTML='<div class="grid-loading">正在读取生成记录…</div>';
  }
  try {
    const data=await listWorks({...query,page,timeline:true,pageSize:state.galleryPageSize,signal:galleryLoading?.signal});
    if (requestId!==state.galleryRequest) return;
    const remaining=Number(data.trash_count || 0);
    if (query.trash && remaining===0) {
      await switchGallery(false);
      return;
    }
    workFavorites.connect(data.gallery_favorites,favoriteRevision);
    const localFavorites=query.favorites && data.gallery_favorites===undefined;
    if (localFavorites && !data.timeline) throw Error("请重启 Studio 以启用图库收藏。");
    if ((!localFavorites && Array.isArray(data.tag_options)) || !data.timeline) runningIndex=null;
    else {
      if (!runningIndex || runningIndex.trash!==query.trash || runningIndex.favorites!==localFavorites)
        runningIndex=runningGalleryIndex(query.trash,localFavorites);
      if (localFavorites || runningIndex.started || query.tags.length || gallerySearch.requested()) {
        runningIndex.started=true;
        await runningIndex.filter(data,query,galleryLoading?.signal);
        if (requestId!==state.galleryRequest) return;
      }
    }
    const localPreview=!!data.localPage;
    await collapseLegacyOutputs(data,query,galleryLoading?.signal);
    if (requestId!==state.galleryRequest) return;
    const trash=byId("galleryTrash");
    trash.hidden=query.favorites || !remaining;
    trash.innerHTML=studioIcon(query.trash ? "left" : "trash")+(query.trash ? "返回图库" : "旧回收区 · "+remaining);
    state.galleryLoaded=true;
    gallerySearch.update(data.tag_options);
    if (requestId!==state.galleryRequest) return; // Enter while the tag list was still loading.
    galleryArchiveAvailable=data.archive_available===true;
    const total=state.galleryTotal=Number(data.total || 0);
    const size=state.galleryPageSize=Number(data.page_size || state.galleryPageSize);
    pickAnchor=null;
    if (!total) {
      galleryReturn=null;
      galleryFlow.clear();
      galleryRead=null;
      galleryPeriodChanged(null);
      const empty=document.createElement("p");
      empty.className="grid-loading";
      empty.textContent=query.q || query.tags.length ? "没有匹配的作品" : query.favorites ?
        "还没有收藏的作品。切到「全部」，点击图片右上角的爱心即可收藏。" : "暂无生成记录";
      els.galleryGrid.replaceChildren(empty);
      return;
    }

    function checkRevisions(items) {
      for (const run of items) {
        if (picked.has(run.name) && picked.get(run.name).revision!==run.revision) picked.delete(run.name);
      }
    }
    const entries=data.timeline || data.items;
    if (entries.length!==total) throw Error("请重启 Studio 以启用图库时间轴。");
    checkRevisions(data.items);
    galleryRead=browsePages(size,data,async (next,signal)=>{
      let result;
      try {
        result=data.localPage ? await data.localPage(next) : await listWorks({...query,page:next,pageSize:size,signal});
      } catch (error) {
        if (error.galleryChanged && requestId===state.galleryRequest) refreshGallerySoon();
        throw error;
      }
      if (requestId!==state.galleryRequest) throw Error("图库已切换");
      // Files may also be added or removed outside this tab. Never splice
      // two different offsets into the same set of visible rows.
      if (result.total!==total || result.page!==next ||
          result.items.some((r,i)=>entries[(next-1)*size+i]?.name!==r.name)) {
        refreshGallerySoon();
        throw Error("图库已更新");
      }
      checkRevisions(result.items);
      return result;
    });
    // Keep only truly local filters in the viewer. Server pages can shift
    // with a new save, so resolve them by name even after collapsing copies.
    galleryRead.snapshot={entries,query,size,localPage:localPreview ? data.localPage : null};
    // New works arrive at the front. Stay at the top for live results, but
    // keep the reader's current work in view when browsing older records.
    const start=anchor ? Math.min(total-1,anchor.start+
      (anchor.start || anchor.offset ? Math.max(0,total-anchor.total) : 0)) : 0;
    const {timeline,markers}=galleryTimeline(entries,query.trash);
    galleryFlow.show({
      total,timeline,markers,read:galleryRead,start,offset:anchor?.offset ?? 0,
      card:renderGalleryCard,onMarker:mark=>galleryPeriodChanged(mark,entries),
      estimate:(_,width)=>Math.min(480,Math.max(286,(window.innerHeight || 900)*.4))*
        els.galleryGrid.browseSizes.scale+(width<=294 ? 84 : 44),
      sync:row=>{ if (picking || changingWorks) syncPicked(row); },
    });
    locateGalleryReturn();
  } catch (error) {
    if (requestId!==state.galleryRequest) return;
    if (error.galleryChanged) return refreshGallerySoon();
    gallerySearch.dismiss();
    state.galleryLoaded=false;
    galleryFlow.clear();
    galleryRead=null;
    galleryPeriod=null;
    periodWorks=[];
    syncPicked();
    els.gallerySummary.textContent=error.message;
    els.galleryGrid.innerHTML=`<p class="error-text">${escapeHtml(error.message)}</p>`;
  }
}
// Freeze the filtered order, not the current page or the mounted DOM rows.
// Only metadata is read ahead. The viewer alone requests original images.
function galleryPreviewFrames(button) {
  const card=button.closest("[data-browse-index]");
  const read=galleryRead;
  if (!card || !read?.snapshot) return null;
  const {entries,query,size,localPage}=read.snapshot;
  const start=Number(card.dataset.browseIndex), clicked=previewFrames.get(button).run;
  const photo=[...card.querySelectorAll(".preview-trigger")].indexOf(button);
  if (entries[start]?.name!==clicked.name || photo<0) return null;
  galleryReturn=null;
  const positions=new Map(entries.map((entry,i)=>[entry.name,i]));
  const records=entries.map((entry,row)=>Array.from({length:entry.image_count ?? 1},(_,image)=>({row,image})));
  const pending=new Map(), controller=new AbortController();
  let shift=0;
  function remember(items) {
    for (const run of items) {
      const i=positions.get(run.name);
      if (i===undefined || records[i][0]?.run) continue;
      records[i]=run.images.map(img=>workImageFrame(run,img,query.trash));
    }
  }
  remember([clicked]);
  for (let i=0;i<entries.length;i+=size) remember(read.cachedPage(i/size+1) || []);
  const frames=records.flat();

  function pageAt(i) {
    const page=Math.floor(i/size)+1;
    if (pending.has(page)) return pending.get(page);
    const task=listWorks({...query,page,pageSize:size,signal:controller.signal}).then(result=>{
      shift=result.total-entries.length;
      remember(result.items);
    }).finally(()=>pending.delete(page));
    pending.set(page,task);
    return task;
  }
  function unresolved(i) { return records[i].length && !records[i][0].run; }
  async function ensure(i) {
    if (!unresolved(i)) return;
    if (localPage) return remember((await localPage(Math.floor(i/size)+1)).items);
    await pageAt(Math.max(0,i+shift));
    if (!unresolved(i)) return;
    // An insert or removal moved this record across a page boundary. Find it
    // by its stable name, never by the contents of the old slot.
    const latest=await listWorks({...query,timeline:true,pageSize:size,signal:controller.signal});
    remember(latest.items);
    const current=latest.timeline.findIndex(t=>t.name===entries[i].name);
    if (current<0) records[i]=[];
    else if (unresolved(i)) await pageAt(current);
    if (unresolved(i)) throw Error("图库正在变化，请重试。");
  }
  async function resolve(slot,direction) {
    let i=slot.row;
    while (i>=0 && i<records.length) {
      await ensure(i);
      const row=records[i];
      if (row.length) {
        // Older servers omit image_count. Enter the last photo when moving
        // backwards into a previously unseen multi-image generation.
        const image=direction<0 && entries[i].image_count==null ? row.length-1 :
          Math.min(i===slot.row ? slot.image : 0,row.length-1);
        const frames=records.flat();
        return {frames,at:frames.indexOf(row[image])};
      }
      i+=direction;
    }
    return {frames:records.flat(),at:-1};
  }
  return {frames,at:frames.indexOf(records[start][photo]),resolve,
    warm(slot) { if (slot && !slot.run) ensure(slot.row).catch(()=>{}); },
    close(last) {
      controller.abort();
      if (!last?.file || !els.workspace.classList.contains("gallery-mode") ||
          (last===records[start][photo] && button.isConnected)) return false;
      galleryReturn={name:last.run.name,path:last.file.asset_path};
      locateGalleryReturn();
      return true;
    }};
}

function renderGalleryCard(source) {
  const run=workRecord(source);
  const card=Object.assign(document.createElement("article"),{className:"gallery-card"});
  const images=Object.assign(document.createElement("div"),{className:"gallery-images"});
  images.classList.toggle("multi",run.images.length>1);
  const fileActions=appendWorkImages(images,run,els.galleryGrid,state.galleryTrash);
  if (!run.images.length) {
    images.innerHTML = '<div class="gallery-empty-image">暂无图片</div>';
  }

  const {image_size:imageSize,sampling,workflow}=run;
  const timing = timingLabel(run.comfyui.timing,"");
  const prompt = savedWorkPrompt(run);
  const body=Object.assign(document.createElement("div"),{className:"gallery-body"});
  const title=run.label || run.name || "Generated";
  const meta=[formatDateTime(run.created_at),workflowLabel(workflow),imageSizeLabel(imageSize),samplingLabel(sampling)];
  body.innerHTML=`<div class="gallery-card-heading">
      <h3>${escapeHtml(title)}</h3><span>${escapeHtml(run.mode || "run")}</span>
    </div>
    <div class="gallery-meta-line">
      ${meta.map(value=>"<span>"+escapeHtml(value)+"</span>").join("")}
      <span>${Number(run.images?.length || 0)} 张</span>
      ${timing ? '<span>'+escapeHtml(timing)+'</span>' : ""}
    </div>
    <p class="gallery-prompt">${escapeHtml(prompt || "未保存提示词")}</p>
    <details class="gallery-details">
      <summary>查看生成参数</summary>
      <pre></pre>
    </details>`;
  body.querySelector(".gallery-details pre").textContent=JSON.stringify(run.metadata ?? {},null,2);
  appendWorkContent(body,run,body.querySelector(".gallery-details"));
  card.append(images);
  if (!state.galleryTrash && workFavorites.nameOf(run)) card.append(workFavorites.button(run));
  if (run.name && run.revision) {
    card.dataset.work=run.name;
    const pick=document.createElement("button");
    pick.type="button";
    pick.className="work-pick";
    pick.title="选择作品";
    pick.setAttribute("aria-pressed","false");
    pick.setAttribute("aria-label","选择 "+formatDateTime(run.created_at)+" 的作品");
    pick.innerHTML="<span>"+studioIcon("check")+"</span>";
    pick.onclick=event=>toggleWork(run,event.shiftKey,Number(card.dataset.browseIndex));
    images.append(pick);
    const action=document.createElement("button");
    action.type="button";
    const date=formatDateTime(run.created_at);
    if (state.galleryTrash) {
      action.className="quiet restore-work";
      action.innerHTML=studioIcon("undo")+"恢复";
      action.setAttribute("aria-label","恢复 "+date+" 的作品");
      action.onclick=()=>restoreWorks([run]);
    } else {
      action.className="work-more";
      action.innerHTML=studioIcon("more");
      action.title="更多操作";
      action.setAttribute("aria-label",date+" 的作品，更多操作");
      action.setAttribute("aria-haspopup","menu");
      action.setAttribute("aria-controls","workMenu");
      action.setAttribute("aria-expanded","false");
      action.onclick=()=>workContext?.trigger===action ? closeWorkMenu(true) : openWorkMenu(action,run,workflow.seed);
      action.onkeydown=event=>{
        if (!["ArrowUp","ArrowDown"].includes(event.key)) return;
        event.preventDefault();
        openWorkMenu(action,run,workflow.seed,event.key==="ArrowUp");
      };
      card.addEventListener("keydown",event=>{
        if (picking || !isDeleteKey(event) || !event.target.closest(".work-more,.preview-trigger,.gallery-info > summary,.work-pick")) return;
        event.preventDefault();
        confirmWorkRemoval([run]);
      });
    }
    card.append(action);
  }
  if (fileActions.childElementCount) card.append(fileActions);
  card.append(generationDetails(body));
  return card;
}

const deleteDialog=byId("deleteDialog");
const deleteButton=byId("confirmDelete");
const cancelDelete=byId("cancelDelete");
const closeDelete=byId("closeDelete");
const workMenu=byId("workMenu");
let workContext=null;

function viewingFavorites() {
  return state.galleryFavorites && els.workspace.classList.contains("gallery-mode");
}

function isDeleteKey(event) {
  return event.key==="Delete" && !event.defaultPrevented && !event.repeat && !event.isComposing &&
    !event.altKey && !event.ctrlKey && !event.shiftKey && !event.metaKey && !deleteDialog.open &&
    !event.target.closest?.("input:not(#pickPage),textarea,select,[contenteditable],[role=textbox]") &&
    !viewingFavorites();
}

function closeWorkMenu(restoreFocus=false) {
  if (!workContext) return;
  const {trigger}=workContext;
  workContext=null;
  workMenu.hidden=true;
  trigger.setAttribute("aria-expanded","false");
  if (restoreFocus) trigger.focus({preventScroll:true});
}

function menuActions() {
  return [...workMenu.querySelectorAll("button")].filter(button=>!button.disabled && !button.hidden);
}

function openWorkMenu(trigger,run,seed,last=false) {
  closeWorkMenu();
  workContext={trigger,run,seed};
  trigger.setAttribute("aria-expanded","true");
  byId("workUse").disabled=!hasWorkPrompt(run);
  byId("workReuse").disabled=!hasWorkPrompt(run);
  byId("workCopy").disabled=!savedWorkPrompt(run);
  byId("workSeed").disabled=!generationRules.validSeed(seed);
  byId("workTrash").hidden=state.galleryFavorites;
  workMenu.hidden=false;
  // The grid is independently scrollable. Keep the menu within the viewport
  // even when the last visible card only shows its top edge.
  const rect=trigger.getBoundingClientRect();
  const grid=els.galleryGrid.getBoundingClientRect();
  const x=Math.min(rect.right,window.innerWidth-8)-workMenu.offsetWidth;
  const below=rect.bottom+6;
  const above=rect.top-6-workMenu.offsetHeight;
  const limit=window.innerHeight-workMenu.offsetHeight-8;
  const fitsBelow=below+workMenu.offsetHeight<=grid.bottom-4;
  const y=!fitsBelow && above>=grid.top+4 ? above : Math.min(below,limit);
  workMenu.style.left=Math.max(8,x)+"px";
  workMenu.style.top=Math.max(8,y)+"px";
  menuActions().at(last ? -1 : 0).focus({preventScroll:true});
}

function dismissOutsideMenu(event) {
  if (workContext && !workMenu.contains(event.target) && !workContext.trigger.contains(event.target)) closeWorkMenu();
}
document.addEventListener("pointerdown",dismissOutsideMenu);
document.addEventListener("focusin",dismissOutsideMenu);
els.galleryGrid.addEventListener("scroll",()=>closeWorkMenu(),{passive:true});
window.addEventListener("resize",()=>closeWorkMenu());
workMenu.addEventListener("keydown",event=>{
  if (!workContext) return;
  if (event.key==="Tab") {
    closeWorkMenu(true);
    return;
  }
  const items=menuActions(), index=items.indexOf(event.target);
  const keys={ArrowDown:(index+1)%items.length,ArrowUp:(index+items.length-1)%items.length,Home:0,End:items.length-1};
  if (event.key==="Escape") closeWorkMenu(true);
  else if (isDeleteKey(event)) byId("workTrash").click();
  else if (Object.hasOwn(keys,event.key)) items[keys[event.key]].focus({preventScroll:true});
  else return;
  event.preventDefault();
  event.stopPropagation();
});
workMenu.addEventListener("click",async event=>{
  const item=event.target.closest("button");
  if (!workContext || !item || item.disabled) return;
  const {run,seed}=workContext;
  closeWorkMenu(true);
  if (item.id==="workUse") useWorkPrompt(run);
  if (item.id==="workReuse") await reuseWork(run);
  if (item.id==="workTrash") confirmWorkRemoval([run]);
  if (item.id==="workSeed") {
    localControls.setSeed(String(seed));
    announce("已固定 Seed · "+seed);
  }
  if (item.id==="workCopy") await copyWorkPrompt(run);
});

// Retain selection across pages within one search, keyed by Studio run and
// revision. Page-wide actions never silently include unvisited results.
const picked=new Map();
let picking=false, pickAnchor=null, periodWorks=[], changingWorks=false;
const galleryLocations=new Map();
let packingImages=false;

function pickedImages() {
  const runs=[], images=[];
  for (const run of picked.values()) {
    const files=run.images.filter(image=>image.asset_path);
    if (!files.length) continue;
    runs.push(run);
    images.push(...files);
  }
  return {runs,images};
}

function syncDownloadButton() {
  const button=byId("downloadPicked");
  const count=pickedImages().images.length;
  button.disabled=changingWorks || packingImages || !count;
  button.title=count>1 ? "下载 "+count+" 张原图（ZIP）" : count ? "下载原图" : "请选择有图片的作品";
  button.querySelector("span").textContent=packingImages ? "打包中…" : "下载所选";
}

function downloadGalleryFile(url,filename) {
  const link=document.createElement("a");
  link.setAttribute("href",url);
  link.setAttribute("download",filename);
  document.body.append(link);
  try { link.click(); } finally { link.remove(); }
}

// Static files may be updated while the current Studio process is still
// generating. Use its existing original-image URLs until it advertises ZIP.
async function packGalleryOriginals(images,trash) {
  const parts=[];
  let size=0;
  const zip=new fflateZip.Zip((error,chunk)=>{
    if (error) throw error;
    size+=chunk.length;
    if (size>=0xffffffff) throw Error("当前服务的打包上限为 4 GB，请分批下载。");
    parts.push(chunk.length>65536 ? new Blob([chunk]) : chunk);
  });
  if (images.length>=65535) throw Error("本次选择的图片过多，请分批下载。");
  for (const [index,image] of images.entries()) {
    const url=generatedAssetUrl(image.asset_path,trash);
    const response=await fetch(url,{mode:"same-origin",redirect:"error"});
    if (!response.ok) throw Error("图片已移动或不存在，请刷新图库后重新选择。");
    const original=await response.blob();
    if (!original.type.startsWith("image/") || !original.size) throw Error("无法读取原图，请刷新图库后重试。");
    const name=image.asset_path.split("/").at(-1).replace(/[\\:]/g,"_");
    const file=new fflateZip.ZipPassThrough(String(index+1).padStart(3,"0")+"-"+name);
    zip.add(file);
    file.push(new Uint8Array(await original.arrayBuffer()),true);
  }
  zip.end();
  return new Blob(parts,{type:"application/zip"});
}

async function galleryArchive({runs,images},trash) {
  if (!galleryArchiveAvailable) return packGalleryOriginals(images,trash);
  const response=await studioRequest("/api/generated/download",galleryRequest(runs,trash));
  if (!response.ok) {
    const result=await response.json().catch(()=>({}));
    throw Error(result.error || "打包失败，请刷新图库后重试。");
  }
  return response.blob();
}

byId("downloadPicked").onclick=async ()=>{
  if (changingWorks || packingImages) return;
  // Snapshot all selected pages. A single record can contain several images.
  const {runs,images}=pickedImages();
  if (!images.length) return;
  if (images.length===1) {
    const image=images[0];
    downloadGalleryFile(generatedAssetUrl(image.asset_path),image.filename);
    return;
  }
  packingImages=true;
  syncDownloadButton();
  try {
    const blob=await galleryArchive({runs,images},state.galleryTrash);
    if (blob.type!=="application/zip" || !blob.size) throw Error("未收到图片压缩包，请重试。");
    const url=URL.createObjectURL(blob);
    // Allow the browser to start reading the download before releasing the URL.
    setTimeout(()=>URL.revokeObjectURL(url),30000);
    downloadGalleryFile(url,"AnimaStudio-"+images.length+"张.zip");
  } catch (error) {
    announce(error.message || "下载失败，请稍后重试。");
  } finally {
    packingImages=false;
    syncDownloadButton();
  }
};

function clearGallerySelection() {
  closeWorkMenu();
  picked.clear();
  syncPicked();
}
byId("comparePicked").onclick=()=>{
  if (picked.size>100) return announce("一次最多对比 100 件作品");
  const params=new URLSearchParams();
  for (const key of picked.keys()) params.append("name",key);
  window.open("/compare?"+params,"_blank","noopener,noreferrer");
};

function syncPicked(root=els.galleryGrid) {
  // Enter on the first checked card and exit when the last selection disappears,
  // even if a single virtual row was refreshed after a revision change.
  const active=picked.size>0;
  if (active!==picking) {
    root=els.galleryGrid;
    picking=active;
    if (!active && document.activeElement?.closest("#gallerySelection, #galleryBulk")) {
      els.galleryGrid.focus({preventScroll:true});
    }
  }
  if (!picking) {
    selectingPeriod=null;
    pickAnchor=null;
  }
  byId("galleryBrowse").hidden=picking;
  byId("gallerySelection").hidden=!picking;
  byId("galleryBulk").hidden=!picking;
  byId("comparePicked").hidden=state.galleryTrash || picked.size<2 || !window.studioResults?.scope;
  els.galleryGrid.classList.toggle("picking",picking);
  const current=periodWorks.filter(r=>picked.has(r.name)).length;
  byId("pickedCount").textContent="已选 "+picked.size+" 件";
  const check=byId("pickPage");
  check.checked=current>0 && current===periodWorks.length;
  check.indeterminate=current>0 && current<periodWorks.length;
  check.disabled=changingWorks || !!selectingPeriod || !periodWorks.length;
  for (const id of ["clearPicked","copyPicked","restorePicked","deletePicked"]) {
    byId(id).disabled=changingWorks || !picked.size;
  }
  syncDownloadButton();
  byId("restorePicked").hidden=!state.galleryTrash;
  byId("copyPicked").hidden=state.galleryTrash;
  byId("deletePicked").hidden=state.galleryFavorites;
  const favorite=byId("favoritePicked");
  favorite.hidden=state.galleryTrash;
  favorite.disabled=changingWorks || !picked.size;
  favorite.querySelector("span").textContent=state.galleryFavorites ? "取消收藏" : "收藏所选";
  for (const card of root.querySelectorAll("[data-work]")) {
    const selected=picked.has(card.dataset.work);
    card.classList.toggle("picked",selected);
    const pick=card.querySelector(".work-pick");
    pick.setAttribute("aria-pressed",String(selected));
    pick.title=selected ? "取消选择" : "选择作品";
    pick.disabled=changingWorks;
    for (const button of card.querySelectorAll(".preview-trigger")) button.disabled=picking;
  }
}

function selectRun(run,on) {
  if (on) picked.set(run.name,run);
  else picked.delete(run.name);
}
function toggleWork(run,range,index) {
  if (changingWorks) return;
  closeWorkMenu();
  selectingPeriod=null;
  const on=!picked.has(run.name);
  const span=[];
  if (range && pickAnchor && galleryRead) {
    // A visible row may straddle a page boundary. Never fetch unseen pages
    // for a selection, or reuse an anchor that disappeared from the cache.
    const size=state.galleryPageSize;
    const end=Math.max(pickAnchor.index,index);
    for (let i=Math.min(pickAnchor.index,index);i<=end;i++) {
      const item=galleryRead.cachedPage(Math.floor(i/size)+1)?.[i%size];
      if (!item?.revision || !item.name || (i===pickAnchor.index && item!==pickAnchor.run)) {
        span.length=0;
        break;
      }
      span.push(item);
    }
  }
  for (const item of span.length ? span : [run]) selectRun(item,on);
  pickAnchor={run,index};
  syncPicked();
}
async function pickCurrentPeriod(on) {
  if (changingWorks || !picking || !galleryPeriod || selectingPeriod) return;
  const period=galleryPeriod, expected=periodWorks, read=galleryRead;
  const token=selectingPeriod={};
  try {
    let runs=expected;
    if (on) {
      runs=[];
      const size=state.galleryPageSize;
      // Fetch in sequence so even an unusually busy hour cannot evict its own
      // in-flight pages. Apply the selection atomically after checking identities.
      for (let i=period.start;i<period.endIndex;) {
        const end=Math.min(period.endIndex,(Math.floor(i/size)+1)*size);
        const result=read(i,end);
        if (result.then) byId("pickPage").disabled=true;
        runs.push(...(result.then ? await result : result));
        if (token!==selectingPeriod || read!==galleryRead || period!==galleryPeriod || !picking || changingWorks) return;
        i=end;
      }
      if (runs.length!==expected.length || runs.some((r,i)=>!r.revision || r.name!==expected[i].name)) {
        refreshGallerySoon();
        throw Error("图库已更新，请重新选择。");
      }
    }
    for (const run of runs) selectRun(run,on);
    pickAnchor=null;
  } catch (error) {
    if (token===selectingPeriod && read===galleryRead) announce(error.message || "暂时无法选择该时段");
  } finally {
    if (token===selectingPeriod) selectingPeriod=null;
    syncPicked();
  }
}
byId("clearPicked").onclick=clearGallerySelection;
byId("favoritePicked").onclick=async()=>{
  if (changingWorks || !picked.size || state.galleryTrash) return;
  const ids=[...picked.keys()];
  changingWorks=true;
  syncPicked();
  try {
    if (await workFavorites.set(ids,!state.galleryFavorites)) clearGallerySelection();
  } finally {
    changingWorks=false;
    syncPicked();
  }
};
byId("pickPage").onchange=event=>pickCurrentPeriod(event.target.checked);
byId("deletePicked").onclick=()=>confirmWorkRemoval([...picked.values()]);
byId("restorePicked").onclick=()=>restoreWorks([...picked.values()]);
byId("copyPicked").onclick=async ()=>{
  const prompts=[...picked.values()].map(savedWorkPrompt).filter(Boolean);
  if (!prompts.length) return announce("所选作品没有保存提示词");
  try {
    await writeClipboard(prompts.join("\n\n"));
    announce("已复制 "+prompts.length+" 组提示词");
  } catch { announce("无法访问剪贴板，请检查浏览器权限。"); }
};

async function switchGallery(trash,favorites=false) {
  galleryReturn=null;
  clearGallerySelection();
  if (!state.galleryTrash) galleryLocations.set(galleryView(),{
    position:galleryRead ? galleryPosition() : null,search:gallerySearch.snapshot(),
  });
  state.galleryTrash=trash;
  state.galleryFavorites=favorites;
  state.galleryLoaded=false;
  const location=galleryLocations.get(galleryView());
  const title=trash ? "旧回收区" : "生成图库";
  byId("galleryViews").hidden=trash;
  byId("galleryAllBtn").setAttribute("aria-pressed",String(!favorites && !trash));
  byId("favoritesBtn").setAttribute("aria-pressed",String(favorites));
  els.galleryPage.setAttribute("aria-label",title);
  els.galleryGrid.setAttribute("aria-label",favorites ? "收藏作品列表" : "生成作品列表");
  els.refreshGalleryBtn.title=favorites ? "刷新收藏" : "刷新"+title;
  els.refreshGalleryBtn.setAttribute("aria-label",els.refreshGalleryBtn.title);
  byId("galleryTrash").hidden=favorites;
  byId("galleryTrash").setAttribute("aria-pressed",String(trash));
  byId("galleryTitle").textContent=title;
  const folder=byId("galleryFolder");
  folder.title=trash ? "打开旧回收区文件夹" : "打开图库文件夹";
  folder.setAttribute("aria-label",folder.title);
  gallerySearch.restore(location?.search);
  await loadGallery(false,location?.position);
}
byId("galleryTrash").onclick=()=>switchGallery(!state.galleryTrash);
byId("galleryFolder").onclick=event=>openGalleryLocation(event.currentTarget,{trash:state.galleryTrash});

function galleryRequest(runs,trash,extra={}) {
  const data={items:runs.map(({name,revision})=>({name,revision})),trash,...extra};
  return {method:"POST",headers:{"X-Anima-Studio":"gallery"},body:JSON.stringify(data)};
}

async function changeWorks(runs,action,originals=false,trash=state.galleryTrash) {
  const extra=action==="delete" ? {confirm:"permanent",originals} : {};
  const result=await api("/api/generated/"+action,galleryRequest(runs,trash,extra));
  if (action==="delete" && !trash) {
    const names=runs.map(run=>run.name);
    workFavorites.forget(names);
    removeRecentWorks(names);
  }
  workChanges.emit(action);
  return result;
}

// A fresh result has an asset path but no gallery revision. Recheck its identity
// before asking for confirmation, and discard a late lookup after navigation.
async function requestImageRemoval({run,file},isCurrent,afterDelete,notify=announce) {
  if (!file?.asset_path || run.wordExample || changingWorks || deleteDialog.open || viewingFavorites()) return;
  const name=run.name || workFavorites.nameOf(run);
  if (!name || !file.asset_path.startsWith(name+"/")) return;
  const trash=!!file.trash;
  try {
    const record=run.revision ? run : await fetchWorkRecord(name,trash);
    if (!isCurrent() || deleteDialog.open) return;
    if (!record.revision || record.name!==name || !record.images.some(i=>i.asset_path===file.asset_path)) {
      return notify("作品已变化，请重新打开后再试。");
    }
    confirmWorkRemoval([record],{trash,afterDelete,path:file.asset_path});
  } catch (error) {
    if (isCurrent()) notify(error.message || "无法读取作品，请刷新图库后再试。");
  }
}

const originalsBox=byId("deleteOriginals");
originalsBox.onchange=()=>{byId("deleteError").textContent="";};
function confirmWorkRemoval(runs,{trash=state.galleryTrash,afterDelete,path}={}) {
  if (viewingFavorites() || !runs.length || changingWorks || deleteDialog.open) return;
  closeWorkMenu();
  const images=runs.flatMap(run=>run.images || []);
  const at=path ? images.findIndex(img=>img.asset_path===path) : -1;
  if (at>0) images.unshift(...images.splice(at,1));
  const count=runs.length;
  const current=new Set(periodWorks.map(run=>run.name));
  const other=count>1 ? runs.filter(r=>!current.has(r.name)).length : 0;
  const previews=byId("deleteImages");
  previews.replaceChildren();
  previews.hidden=!images.length;
  const visible=images.length>6 ? 5 : images.length;
  for (const item of images.slice(0,visible)) {
    const img=document.createElement("img");
    img.alt=item.filename || "待删除的图片";
    const src=generatedAssetUrl(item.asset_path,trash);
    img.src=item.preview_version ? galleryPreviewUrl(src,item.preview_version,"small") : src;
    previews.append(img);
  }
  if (visible<images.length) {
    const more=document.createElement("span");
    more.textContent="+"+(images.length-visible);
    more.setAttribute("aria-label","另有 "+(images.length-visible)+" 张图片");
    previews.append(more);
  }
  byId("deleteTitle").textContent="永久删除 "+count+" 件作品？";
  const scope=[];
  if (images.length && images.length!==count) scope.push("共 "+images.length+" 张图片");
  if (other) scope.push("含其他时段 "+other+" 件作品");
  byId("deleteLabel").textContent=scope.length ? scope.join("，")+"。" : "";
  byId("originalChoice").hidden=!images.length;
  originalsBox.checked=images.length>0;
  byId("deleteError").textContent="";
  deleteButton.onclick=async ()=>{
    if (deleteButton.disabled || !deleteDialog.open || changingWorks) return;
    changingWorks=true;
    byId("deleteError").textContent="";
    deleteButton.textContent="正在删除…";
    deleteButton.disabled=cancelDelete.disabled=closeDelete.disabled=originalsBox.disabled=true;
    try {
      const result=await changeWorks(runs,"delete",originalsBox.checked,trash);
      deleteDialog.close();
      afterDelete?.();
      clearGallerySelection();
      const extras=result.originals ? "及 "+result.originals+" 张原图" : "";
      announce("已永久删除 "+result.count+" 件作品"+extras);
      if (els.workspace.classList.contains("gallery-mode")) await loadGallery(true);
      else refreshGallerySoon();
    } catch(e) {
      byId("deleteError").textContent=e.message;
      if (!deleteDialog.open) announce(e.message);
    } finally {
      changingWorks=false;
      deleteButton.textContent="删除";
      deleteButton.disabled=cancelDelete.disabled=closeDelete.disabled=originalsBox.disabled=false;
      syncPicked();
    }
  };
  deleteDialog.showModal();
}
closeDelete.onclick=cancelDelete.onclick=()=>deleteDialog.close();
deleteDialog.addEventListener("keydown",event=>{
  if (!deleteDialog.open || !["Escape","Enter"].includes(event.key) || event.defaultPrevented) return;
  event.preventDefault();
  event.stopPropagation();
  if (deleteButton.disabled || event.repeat || event.isComposing || event.keyCode===229 ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  // Enter confirms by default. Tab to Cancel or Close to activate that button instead.
  if (event.key==="Escape" || event.target===cancelDelete || event.target===closeDelete) cancelDelete.click();
  else if (event.target===deleteButton || event.target===deleteDialog || event.target===originalsBox) deleteButton.click();
});
deleteDialog.addEventListener("cancel",event=>{if (deleteButton.disabled) event.preventDefault();});
deleteDialog.addEventListener("close",()=>{
  if (deleteDialog.open) return;
  byId("deleteImages").replaceChildren();
  deleteButton.onclick=null;
});
async function restoreWorks(runs) {
  if (!runs.length || changingWorks) return;
  changingWorks=true;
  syncPicked();
  try {
    const result=await changeWorks(runs,"restore");
    clearGallerySelection();
    announce("已恢复 "+result.count+" 件作品");
    await loadGallery(true);
  } catch(e) { announce(e.message); }
  finally { changingWorks=false;syncPicked(); }
}

els.galleryBtn.addEventListener("click", () => {
  setGalleryMode(true);
});
byId("galleryAllBtn").onclick=()=>state.galleryFavorites && switchGallery(false);
byId("favoritesBtn").onclick=()=>!state.galleryFavorites && switchGallery(false,true);
els.refreshGalleryBtn.addEventListener("click",()=>loadGallery(true));
// Keep the editable query separate from exact, confirmed tags. Only the
// gallery timeline provides candidates, never the global material search.
const gallerySearch=(()=>{
  const root=byId("historySearch"), field=els.gallerySearchInput, clear=byId("clearGalleryQuery");
  const chips=byId("gallerySearchTags"), panel=byId("gallerySuggestions"), list=byId("galleryMatches");
  const placeholder=field.placeholder;
  const visible=()=>els.workspace.classList.contains("gallery-mode");
  let selected=[], options=null, active=-1, composing=false, editing=false, pendingEnter=false;

  function dismiss() {
    editing=false;
    pendingEnter=false;
    panel.hidden=true;
    active=-1;
    field.setAttribute("aria-expanded","false");
    field.removeAttribute("aria-activedescendant");
    list.replaceChildren();
  }
  function sync() {
    clear.hidden=!selected.length && !field.value;
    root.querySelector("kbd").hidden=!clear.hidden;
    field.placeholder=selected.length ? "继续添加标签" : state.galleryTrash ? "在旧回收区中搜索" :
      state.galleryFavorites ? "搜索收藏的标签、提示词、Seed 或 LoRA" : placeholder;
  }
  function renderTags() {
    chips.hidden=!selected.length;
    chips.replaceChildren(...selected.map(tag=>{
      const button=document.createElement("button"), label=document.createElement("span");
      button.type="button";
      label.textContent=tag.zh || tag.value;
      button.title=tag.zh ? tag.zh+" · "+tag.value : tag.value;
      button.setAttribute("aria-label","移除标签 "+button.title);
      button.innerHTML=studioIcon("close");
      button.prepend(label);
      button.onclick=()=>changeTags(selected.filter(item=>item!==tag),field.value);
      return button;
    }));
    chips.scrollLeft=chips.scrollWidth;
    sync();
  }
  function search(text,now=true) {
    if (!visible()) return;
    clearGallerySelection();
    state.galleryQuery=text;
    // Invalidate the old response even during the free-text delay.
    state.galleryRequest++;
    state.galleryLoaded=false;
    clearTimeout(galleryLoadTimer);
    if (now || !text) loadGallery();
    else galleryLoadTimer=setTimeout(loadGallery,180);
  }
  function changeTags(next,draft="") {
    dismiss();
    selected=next;
    options=null;
    field.value=draft;
    renderTags();
    field.focus();
    editing=!!draft;
    search(draft ? state.galleryQuery : "");
  }
  function highlight(index) {
    active=index;
    const current=list.children[index];
    for (const row of list.children) row.setAttribute("aria-selected",String(row===current));
    field.setAttribute("aria-activedescendant",current.id);
    current.scrollIntoView?.({block:"nearest"});
  }
  function suggest() {
    dismiss();
    const q=promptWordKey(field.value);
    if (!q || !visible() || composing) return false;
    editing=true;
    if (!options) {
      const status=document.createElement("div");
      status.className="global-hit";
      status.setAttribute("role","status");
      status.textContent="正在读取图库标签…";
      list.append(status);
      panel.hidden=false;
      field.setAttribute("aria-expanded","true");
      return false;
    }
    const rank=word=>word===q ? 0 : word.startsWith(q) ? 1 : word.includes(q) ? 2 : 3;
    const hits=[];
    for (const tag of options) {
      const score=Math.min(rank(tag.value),rank(tag.local));
      if (score<3) hits.push({tag,score});
    }
    if (!hits.length) return false;
    hits.sort((a,b)=>a.score-b.score || b.tag.count-a.tag.count);
    function row(title,detail,choose) {
      const button=document.createElement("button"), label=document.createElement("span"), note=document.createElement("small");
      button.type="button";
      button.className="global-hit";
      button.id="gallery-option-"+list.children.length;
      button.setAttribute("role","option");
      button.tabIndex=-1;
      label.textContent=title;
      note.textContent=detail;
      button.append(label,note);
      button.onmousedown=event=>event.preventDefault();
      button.onclick=choose;
      list.append(button);
    }
    for (const {tag} of hits.slice(0,8)) {
      row(tag.zh ? tag.zh+" · "+tag.value : tag.value,tag.count.toLocaleString()+" 条",
        ()=>changeTags([...selected,tag]));
    }
    row(field.value.trim(),"按文字搜索",()=>{dismiss();search(field.value.trim());});
    panel.hidden=false;
    field.setAttribute("aria-expanded","true");
    highlight(0);
    return true;
  }
  function prepare() {
    if (visible() && runningIndex && !runningIndex.started) {
      runningIndex.started=true;
      options=null;
      loadGallery(true);
    }
  }
  function input() {
    if (!visible()) return;
    if (field.value.trim()) prepare();
    sync();
    if (suggest()) {
      if (state.galleryQuery) search("");
    } else if (!field.value.trim() || (options && (!selected.length || state.galleryQuery))) {
      search(field.value.trim(),false);
    }
  }
  clear.onclick=()=>changeTags([]);
  chips.addEventListener("wheel",event=>{
    if (!event.deltaY || event.deltaX || event.ctrlKey || chips.scrollWidth<=chips.clientWidth) return;
    chips.scrollLeft+=event.deltaY;
    event.preventDefault();
  },{passive:false});
  field.addEventListener("focus",prepare);
  field.addEventListener("compositionstart",()=>{composing=true;dismiss();});
  field.addEventListener("compositionend",()=>{composing=false;input();});
  field.addEventListener("input",event=>{if (!event.isComposing && !composing) input();});
  field.addEventListener("click",()=>{if (panel.hidden) suggest();});
  field.addEventListener("keydown",event=>{
    if (!visible() || event.isComposing || composing || event.keyCode===229) return;
    if (event.key==="Enter") {
      event.preventDefault();
      if (active>=0) list.children[active].click();
      else if (editing && !options) pendingEnter=true;
      else if (field.value.trim() || state.galleryQuery) { dismiss(); search(field.value.trim()); }
    } else if (event.key==="Backspace" && !field.value && selected.length) {
      event.preventDefault();
      changeTags(selected.slice(0,-1));
    } else if (event.key==="Escape") {
      event.preventDefault();
      dismiss();
      field.value="";
      sync();
      if (state.galleryQuery) search("");
    } else if (event.key==="Tab") dismiss();
    else if (["ArrowDown","ArrowUp"].includes(event.key)) {
      if (!options) return;
      if (panel.hidden) { if (suggest()) event.preventDefault(); return; }
      event.preventDefault();
      const n=list.children.length;
      highlight((active+(event.key==="ArrowDown" ? 1 : -1)+n)%n);
    }
  });
  function leave(event) {
    if (editing && !root.contains(event.target)) dismiss();
  }
  document.addEventListener("pointerdown",leave);
  document.addEventListener("focusin",leave);
  return {
    dismiss,
    requested:()=>editing || document.activeElement===field,
    keys:()=>selected.map(tag=>tag.value),
    snapshot:()=>({selected,query:state.galleryQuery,draft:field.value}),
    restore(saved) {
      dismiss();
      options=null;
      selected=saved?.selected || [];
      field.value=saved?.draft || "";
      state.galleryQuery=saved?.query || "";
      const label=state.galleryTrash ? "搜索旧回收区" : state.galleryFavorites ? "搜索收藏" : "搜索生成图库";
      field.setAttribute("aria-label",label);
      root.querySelector("label").setAttribute("aria-label",label);
      renderTags();
    },
    update(tags) {
      options=(tags || []).map(tag=>{
        const zh=wordZh(tag.value,tag.zh ? {[tag.value]:tag.zh} : null);
        return {...tag,zh,local:promptWordKey(zh)};
      });
      if (editing) {
        const confirm=pendingEnter;
        const found=suggest();
        if (confirm) {
          if (found) list.children[active].click();
          else { dismiss(); search(field.value.trim()); }
        }
      }
    },
  };
})();

// Coalesce a batch of completions. Leave a hidden gallery to reload on demand.
function refreshGallerySoon() {
  if (!els.workspace.classList.contains("gallery-mode")) {
    state.galleryRequest++;
    state.galleryLoaded=false;
    return;
  }
  if (galleryLoadTimer) return;
  state.galleryLoaded=false;
  galleryLoadTimer=setTimeout(()=>loadGallery(true),60);
}
workChanges.subscribe(reason=>{
  if (reason==="favorites" && state.galleryFavorites) {
    clearGallerySelection();
    refreshGallerySoon();
  }
  if (reason==="saved" && galleryView()==="gallery") refreshGallerySoon();
});
