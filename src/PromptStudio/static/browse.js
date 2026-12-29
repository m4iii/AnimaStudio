"use strict";

// One size scale for the material browser, standalone pickers and search.
// The virtual layout must use the same values as the non-virtual CSS grids.
function setGridZoom(grid,value) {
  const z=Math.max(0,Math.min(8,Number(value) || 0));
  const sizes={tile:136+16*z,pair:218+26*z,word:148+12*z,illustrated:176+16*z,
    exampleWidth:34+6*z,exampleHeight:54+6*z};
  grid.browseSizes=sizes;
  for (const [key,size] of Object.entries(sizes))
    grid.style.setProperty("--"+key,size+"px");
}

const browseZoom=(()=>{
  const key="anima.studio.zoom", controls=new Map();
  let current=localStorage.getItem(key);
  function bind(input,grid,flow) {
    current ??= input.value;
    input.value=current;
    setGridZoom(grid,input.value);
    controls.set(input,{grid,flow});
    input.oninput=()=>{
      current=input.value;
      for (const [slider,view] of controls) {
        slider.value=current;
        setGridZoom(view.grid,current);
        view.flow.resize();
      }
    };
    input.onchange=()=>localStorage.setItem(key,input.value);
  }
  return {bind};
})();

// Cache data separately from the mounted rows. An API page can end midway
// through a grid row. Adjacent rows share pending requests.
function browsePages(size, first, fetchPage) {
  const cache = new Map(), recent = new Set();
  if (first) cache.set(0, {items:first.items});
  function get(i) {
    let entry = cache.get(i);
    if (!entry) {
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      entry = {controller};
      entry.pending = fetchPage(i+1, controller?.signal).then(data => {
        if (i===0 && data.positions && !read.positions) {
          read.positions=data.positions;
          read.onPositions?.(data.positions);
        }
        entry.items = data.items;
        entry.controller = entry.pending = null;
        return entry.items;
      }).catch(err => {
        if (cache.get(i)===entry) cache.delete(i);
        throw err;
      });
    }
    cache.delete(i);
    cache.set(i,entry);
    if (cache.size>8) {
      const oldest = [...cache.keys()].find(key=>!recent.has(key));
      cache.get(oldest).controller?.abort();
      cache.delete(oldest);
    }
    return entry.items || entry.pending;
  }
  function read(start,end) {
    const parts=[];
    for (let i=Math.floor(start/size); i*size<end; i++) parts.push(get(i));
    const cut = blocks => (blocks.length===1 ? blocks[0] : blocks.flat()).slice(start%size,start%size+end-start);
    return parts.some(p=>p.then) ? Promise.all(parts).then(cut) : cut(parts);
  }
  // Keep the last few actual landing pages when a rapid drag churns
  // through the cache. Pin at most half of the existing eight slots.
  read.positions=first?.positions;
  read.retain = (start,end) => {
    for (let i=Math.floor(start/size); i*size<end; i++) {
      if (!cache.get(i)?.items) continue;
      recent.delete(i);
      recent.add(i);
      if (recent.size>4) recent.delete(recent.values().next().value);
    }
  };
  read.dispose = () => {
    for (const entry of cache.values()) entry.controller?.abort();
    cache.clear();
  };
  return read;
}

// Share the native catalog and its one-field records across all entry points.
// A view may choose its own groups without loading another view to get images.
const materialIndex=(()=>{
  const url="/api/catalog-index?scope=materials";
  let pending,singles;
  function load() {
    if (!pending) {
      const request=api(url).then(data=>{
        if (!Array.isArray(data.single_ids)) throw Error("请重启 Studio 以加载新的素材索引");
        return data;
      });
      pending=request;
      request.catch(()=>{if (pending===request) pending=null;});
    }
    return pending;
  }
  function singleTags() {
    if (!singles) {
      const request=load().then(({single_ids:ids})=>{
        const pages=[];
        for (let i=0;i<ids.length;i+=150) {
          const params=new URLSearchParams();
          for (const id of ids.slice(i,i+150)) params.append("id",id);
          pages.push(api("/api/catalog-cards?"+params));
        }
        return Promise.all(pages).then(results=>results.flatMap(page=>page.items));
      });
      singles=request;
      request.catch(()=>{if (singles===request) singles=null;});
    }
    return singles;
  }
  return {url,load,singleTags,reset(){pending=singles=null;}};
})();

// An exact, single-field prompt has the same picture in every term picker.
// A multi-field entry can illustrate its own combination, never its parts.
const catalogExamples=(()=>{
  const exact=new Map();
  let resolved=new WeakMap();
  const key=row=>promptWordKey(row.en ?? row.parts?.[0] ?? row.raw);
  function index(tools,wardrobe,native) {
    resolved=new WeakMap();
    exact.clear();
    const remember=(word,record)=>{
      if (word && record.preview && !exact.has(word)) exact.set(word,record);
    };
    for (const row of tools) if (row.parts.length===1) remember(key(row),row);
    for (const {row} of wardrobe) remember(key(row),row);
    for (const tag of native) {
      if (tag.cached && tag.image) remember(promptWordKey(tag.raw),{id:tag.id,preview:tag.image,name:tag.name});
    }
  }
  function example(item) {
    const row=item.adult || item;
    if (row.example) return {id:row.example.url,preview:row.example.url,
      name:row.example.name,imageCredit:row.example.name+" · 例图"};
    if (row.stage==="负面") return null;
    if (row.parts?.length>1) return row.preview ? row : null;
    if (!resolved.has(row)) resolved.set(row,exact.get(key(row)) || (row.preview ? row : null));
    return resolved.get(row);
  }
  function cardRow(row) {
    if (row.parts?.length!==1 || row.source==="my_tags") return row;
    const frame=example(row);
    if (!frame || row.preview===frame.preview) return row;
    // Search renders terms as cards. Keep their selection key and prompt,
    // but use the very same local asset and credit as the term picker.
    return {...row,preview:frame.preview,assetId:frame.id,credit:frame.credit,imageCredit:frame.imageCredit};
  }
  function wrap(button,item,label,grid) {
    const frame=example(item);
    if (!frame) return button;
    const box=document.createElement("div");
    box.className="word-with-example";
    const thumb=previewButton(frame.preview,frame.credit ? label+" · "+frame.credit+".jpg" : label,grid,
      {wordExample:true,exampleId:grid===els.tagGrid && isWordView() ? frame.id : null,assetId:frame.id});
    thumb.title="放大查看 · "+(frame.imageCredit || label);
    thumb.setAttribute("aria-label","预览"+label+"的参考图");
    thumb.querySelector("img").addEventListener("error",()=>box.replaceWith(button),{once:true});
    box.append(thumb,button);
    return box;
  }
  return {index,example,cardRow,wrap,reset(){exact.clear();resolved=new WeakMap();}};
})();

// The rail uses a compact array for the exact filtered order. Resolve its
// visible slice against local contact sheets independently of the API pages.
// Optional: a fresh install or an incomplete cache uses the normal card path.
const gridAtlas=(()=>{
  const packs=new Map();
  const enabled=typeof window.fetch==="function" && typeof Image==="function";
  function open(name) {
    if (!enabled || packs.has(name)) return;
    const pack={};
    packs.set(name,pack);
    fetch("/api/grid-atlas/"+name,{priority:"low"}).then(async response=>{
      if (!response.ok) throw Error();
      const bytes=await response.arrayBuffer();
      const n=new DataView(bytes).getUint32(0,true);
      const meta=JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,4,n)));
      let offset=4+n;
      const sheets=[];
      Object.assign(pack,meta,{sheets});
      if (name==="tools" || name==="wardrobe" || name==="cards")
        pack.lookup=new Map(meta.ids.map((id,i)=>[id,i]));
      // Yield between chunks so priming a large catalog cannot block a gesture.
      let slice=performance.now();
      for (const size of meta.sizes) {
        if (packs.get(name)!==pack) return;
        if (performance.now()-slice>5) {
          await new Promise(resolve=>setTimeout(resolve,0));
          slice=performance.now();
        }
        const src=URL.createObjectURL(new Blob([new Uint8Array(bytes,offset,size)],{type:"image/jpeg"}));
        offset+=size;
        const img=new Image();
        img.onload=img.onerror=()=>URL.revokeObjectURL(src);
        img.src=src;
        sheets.push(img);
      }
    }).catch(()=>{ /* Full-resolution cards can still be loaded. */ });
  }
  function prepare(view) {
    if (!enabled) return;
    if (view.tools || view.read?.toolAt) open("tools");
    const positions=view.read?.positions;
    if (!positions) return;
    if (positions.some(i=>i<0)) open("cards");
    if (positions.some(i=>i>0)) {
      const mode=artistView.previewMode();
      if (mode!=="p2") open("p1");
      if (mode!=="p1") open("p2");
    }
  }
  function tile(name,index) {
    const pack=packs.get(name);
    if (!pack?.ids?.[index]) return;
    const {width:w,height:h,cols,rows}=pack;
    const sheet=pack.sheets[Math.floor(index/(cols*rows))];
    if (!sheet?.naturalWidth || !sheet.complete) return;
    const id=pack.ids[index];
    if (name==="p2" && artistView.hasReference(id)) return;
    const canvas=document.createElement("canvas");
    canvas.className="scrub-tile";
    canvas.setAttribute("aria-hidden","true");
    canvas.width=w; canvas.height=h;
    canvas.dataset.scrubId=id;
    const ctx=canvas.getContext("2d",{alpha:false});
    if (!ctx) return;
    ctx.drawImage(sheet,(index%cols)*w,(Math.floor(index/cols)%rows)*h,w,h,0,0,w,h);
    return canvas;
  }
  function preview(view,row) {
    if (!enabled || (!view.tools && !view.read?.positions && !view.read?.toolAt)) return false;
    const fragment=document.createDocumentFragment();
    let filled=0;
    for (let i=row.first;i<row.until;i++) {
      const slot=view.read?.positions?.[i];
      const artist=slot>0;
      const toolId=view.tools ? view.items[i].id : view.read?.toolAt?.(i);
      const kind=artist ? artistView.previewMode() : toolId ? "tools" : "cards";
      const index=toolId ? packs.get("tools")?.lookup?.get(toolId) : Math.abs(slot)-1;
      const holder=document.createElement("div");
      holder.className="scrub-cell"+(artist ? " scrub-art" : "");
      const modes=kind==="both" ? ["p1","p2"] : [kind];
      for (const name of modes) {
        const canvas=tile(name,index);
        if (canvas) {
          canvas.dataset.index=String(i);
          canvas.dataset.mode=name;
          holder.append(canvas);
          filled++;
        }
      }
      fragment.append(holder);
    }
    if (!filled) return false;
    row.el.replaceChildren(fragment);
    return true;
  }
  // An earlier, unfilled buffer row may enter the viewport during a slow
  // sweep. Attach the image without replacing its interactive card.
  function reveal(view,row) {
    if (!enabled || row.preview || (!view.tools && !view.read?.positions && !view.read?.toolAt)) return;
    if (row.pending) {
      row.preview=preview(view,row);
      return;
    }
    for (const img of row.el.querySelectorAll("img[data-grid-src]")) {
      if (img.previousElementSibling?.classList.contains("scrub-tile")) continue;
      const card=img.closest("[data-browse-index]");
      if (!card) continue;
      const i=Number(card.dataset.browseIndex);
      const slot=view.read?.positions?.[i];
      const tool=view.tools || view.read?.toolAt?.(i);
      const name=tool ? "tools" : slot>0 ? img.dataset.mode : "cards";
      const index=tool ? packs.get("tools")?.lookup?.get(card.dataset.id) : Math.abs(slot)-1;
      const canvas=tile(name,index);
      if (canvas && canvas.dataset.scrubId===card.dataset.id) {
        canvas.dataset.index=String(i);
        attach(img,canvas);
      }
    }
  }
  function attach(img,canvas) {
    img.before(canvas);
    const done=()=>canvas.remove();
    img.addEventListener("load",()=>{
      if (img.isConnected && img.decode) img.decode().then(done,done);
      else done();
    },{once:true});
    img.addEventListener("error",done,{once:true});
  }
  // The same term may have a different position in every view. Resolve
  // thumbnails by asset identity, including after filtering or reordering.
  function example(img,path,id) {
    if (!enabled || !id || img.previousElementSibling?.classList.contains("scrub-tile")) return;
    const name=path.startsWith("/static/wardrobe/") ? "wardrobe" :
      path.startsWith("/api/tools-preview/") ? "tools" : "cards";
    const key=name==="wardrobe" ? path.split("/").at(-1) : id;
    open(name);
    const canvas=tile(name,packs.get(name)?.lookup?.get(key));
    if (canvas && canvas.dataset.scrubId===key) attach(img,canvas);
  }
  // Keep the correct thumbnail under its own final image until decoding
  // finishes. Never transfer by ordinal alone after a library change.
  function transfer(el,fragment) {
    for (const canvas of el.querySelectorAll(".scrub-tile")) {
      const card=fragment.querySelector('[data-browse-index="'+canvas.dataset.index+'"]');
      if (card?.dataset.id!==canvas.dataset.scrubId) continue;
      const img=[...card.querySelectorAll(".sample-image,.tag-image img")].find(node=>
        !node.hidden && (!node.dataset.mode || node.dataset.mode===canvas.dataset.mode));
      if (!img || img.complete && img.naturalWidth) continue;
      attach(img,canvas);
    }
  }
  return {prepare,preview,reveal,transfer,example,clear:()=>packs.clear()};
})();

// A single in-flight request per grid prevents
// a long jump from lining up dozens of obsolete image requests in the browser.
const gridThumbnails=(()=>{
  const cache=new Map();
  let bytes=0,collecting=false;
  const enabled=typeof window.fetch==="function";
  function remember(path,src) {
    bytes-=cache.get(path)?.length || 0;
    cache.delete(path);
    cache.set(path,src);
    bytes+=src.length;
    while (cache.size>384 || bytes>16*1024*1024) {
      const oldest=cache.keys().next().value;
      bytes-=cache.get(oldest).length;
      cache.delete(oldest);
    }
  }
  function source(img,path,exampleId) {
    if ((!collecting && (!exampleId || !window.IntersectionObserver)) || !enabled ||
        !/^\/(?:api\/(?:cached-image|tools-preview)|static\/wardrobe)\//.test(path)) {
      img.src=path;
      return;
    }
    const src=cache.get(path);
    if (src) {
      remember(path,src);
      img.loading="eager";
      img.src=src;
    } else {
      img.dataset.gridSrc=path;
      // Defer canvas creation until the image actually intersects the viewport.
      // This also lets a transferred atlas tile win over a second lookup.
      if (exampleId) img.dataset.exampleId=exampleId;
    }
  }
  function card(view,item,active) {
    collecting=true;
    try { return view.card(item,active); }
    finally { collecting=false; }
  }
  function dispose(view) {
    view.closed=true;
    view.observer?.disconnect();
    clearTimeout(view.ahead);
    view.request?.abort();
  }
  // Short, unvirtualized lists (expressions and the dedicated R18 picker)
  // share the visible-image queue and memory cache with the long lists.
  function observe(grid) {
    const images=grid.querySelectorAll("img[data-grid-src]");
    if (!images.length || !window.IntersectionObserver) return;
    const pending=new Set(), view={inline:pending,y:0,height:grid.clientHeight};
    view.observer=new window.IntersectionObserver(entries=>{
      if (view.closed) return;
      for (const {target:img,isIntersecting} of entries) {
        if (isIntersecting && img.dataset.gridSrc) {
          gridAtlas.example(img,img.dataset.gridSrc,img.dataset.exampleId);
          pending.add(img);
        } else pending.delete(img);
      }
      update(view);
    },{root:grid,rootMargin:"100px 0px"});
    for (const img of images) view.observer.observe(img);
    return view;
  }
  function land(view,y) {
    // Do not wait behind a previous screen after a fast sweep.
    if (view.request && Math.abs(view.requestY-y)>view.height) {
      view.request.abort();
      view.request=null;
    }
  }
  // Adjacent rows are often resolved by the same page promise. Collect
  // those completions together before requesting visible images.
  function update(view) {
    if (!enabled || view.closed || view.queuedImages) return;
    view.queuedImages=true;
    queueMicrotask(()=>{
      view.queuedImages=false;
      if (!view.closed) load(view);
    });
  }
  async function load(view) {
    const wanted=new Map(), y=view.y;
    const pad=view.preload ? Math.min(view.height*.5,350) : 0;
    function include(images) {
      for (const img of images) {
        const path=img.dataset.gridSrc;
        if (!path) continue;
        if (cache.has(path) || view.legacyImages) {
          img.src=cache.get(path) || path;
          delete img.dataset.gridSrc;
        } else {
          if (img.dataset.exampleId) gridAtlas.example(img,path,img.dataset.exampleId);
          if (view.drag && !view.still && img.previousElementSibling?.classList.contains("scrub-tile")) continue;
          if (!wanted.has(path)) wanted.set(path,[]);
          wanted.get(path).push(img);
        }
      }
    }
    if (view.inline) include(view.inline);
    for (const row of view.live || []) {
      const top=row.top+view.paddingTop;
      if (!row.el || row.pending || top+row.size<y-pad || top>=y+view.height+pad) continue;
      include(row.el.querySelectorAll("img[data-grid-src]"));
    }
    // Never hold up in-memory tiles behind a previous full-resolution request.
    // Only the network batch needs to wait for the single in-flight slot.
    if (!wanted.size || view.request) return;
    const paths=[...wanted.keys()].slice(0,40);
    const request=view.request=new AbortController();
    view.requestY=y;
    try {
      const response=await fetch("/api/preview-batch",{method:"POST",signal:request.signal,
        headers:{"Content-Type":"application/json"},body:JSON.stringify({paths})});
      if (!response.ok) throw Error("Preview batch unavailable");
      const {images}=await response.json();
      if (view.closed || view.request!==request) return;
      if (!Array.isArray(images) || images.length!==paths.length) throw Error("Incomplete preview response");
      paths.forEach((path,i)=>{
        const src=images[i];
        if (src) remember(path,src);
        for (const img of wanted.get(path)) {
          if (!img.isConnected || img.dataset.gridSrc!==path) continue;
          delete img.dataset.gridSrc;
          img.loading="eager";
          img.src=src || path;
        }
      });
    } catch {
      // Existing individual endpoints remain usable during a server upgrade.
      if (!view.closed && !request.signal.aborted) view.legacyImages=true;
    } finally {
      if (view.request===request) {
        view.request=null;
        update(view);
      }
    }
  }
  function visible(view,y) {
    if (!enabled) return;
    if (!view.drag && view.y!==y) land(view,y);
    if (view.y!==y || !!view.drag!==view.draggingImages) {
      view.draggingImages=!!view.drag;
      view.preload=false;
      view.still=false;
      clearTimeout(view.ahead);
      // A pause with the button still down should refine the visible image.
      view.ahead=setTimeout(()=>{
        view.still=true;
        view.preload=!view.drag;
        update(view);
      },view.drag ? 65 : 120);
    }
    update(view);
  }
  return {source,card,update,visible,land,observe,dispose,clear(){cache.clear();bytes=0;gridAtlas.clear();}};
})();

// Keep the viewer's navigation independent from the mounted thumbnail rows.
const browsePreviews = new WeakMap();

// Both the library and global search scroll natively. Section shells keep real
// headings and a full-length scrollbar. Only nearby rows own cards and images.
function continuousGrid(grid) {
  const nav=grid.nextElementSibling;
  if (!grid.browseSizes) setGridZoom(grid,3);
  const select=nav.querySelector("select"), rail=nav.querySelector(".browse-rail");
  const ticks=nav.querySelector(".browse-ticks"), home=nav.querySelector("button");
  const tip=nav.querySelector(".browse-tip");
  const tipTitle=tip.querySelector("strong"), tipPercent=tip.querySelector("span");
  const frame = window.requestAnimationFrame?.bind(window) || (fn=>setTimeout(fn,0));
  let view, inlineView, queued=false, fitting=false;
  const clamp=(value,max)=>Math.max(0,Math.min(max,value));

  function clear() {
    browsePreviews.delete(grid);
    if (inlineView) { gridThumbnails.dispose(inlineView); inlineView=null; }
    if (view) {
      stopDrag();
      view.measure?.disconnect();
      view.read?.dispose?.();
      gridThumbnails.dispose(view);
      for (const row of view.live) {
        view.drop?.(row.el);
        row.el=null;
      }
      view=null;
    }
    nav.hidden=true;
    grid.classList.remove("flow-grid");
    grid.removeAttribute("aria-busy");
  }

  function schedule(fit=false) {
    if (!view) return;
    fitting ||= fit;
    if (queued) return;
    queued=true;
    frame(()=>{
      queued=false;
      if (!view) return;
      const resize=fitting;
      fitting=false;
      if (resize) layout();
      if (view) paint();
    });
  }
  grid.addEventListener("scroll",()=>schedule(),{passive:true});
  if (window.ResizeObserver) new window.ResizeObserver(()=>schedule(true)).observe(grid);
  else window.addEventListener("resize",()=>schedule(true));

  // Find the row at an offset without reading hundreds of DOM rectangles.
  function locate(value, field="top") {
    let lo=0,hi=view.rows.length;
    while (lo+1<hi) {
      const mid=(lo+hi)>>1;
      if (view.rows[mid][field]<=value) lo=mid;
      else hi=mid;
    }
    return lo;
  }
  // If the viewport begins in a row gap, the preceding card has already
  // disappeared. Use the next real item for anchoring, navigation and reloads.
  function readingRow(y) {
    const edge=y+view.head-view.paddingTop;
    const i=locate(edge);
    const row=view.rows[i];
    return row.top+row.size<=edge && i+1<view.rows.length ? i+1 : i;
  }
  function seek(y) {
    grid.scrollTop=clamp(y,view.max);
    schedule();
  }
  home.onclick=()=>{ if (view) { seek(0); grid.focus({preventScroll:true}); } };
  select.onchange=()=>{
    const group=view?.sections[Number(select.value)];
    if (group) seek(group.top);
  };
  // A section mark and the thumb centre share one coordinate system. When
  // sections are too close, keep the exact destinations in the list menu.
  function updateTrack() {
    const {max,height,sections}=view;
    nav.hidden=max<=1;
    if (nav.hidden) {
      stopDrag();
      view.track=null;
      return;
    }
    const h=rail.clientHeight || Math.max(60,height-(sections.length>1 ? 64 : 36));
    const size=Math.min(h*.85,sections.length>1 ? 32 : Math.max(28,h*height/(height+max)));
    const travel=h-size, marks=[];
    rail.style.setProperty("--thumb-size",size+"px");
    if (sections.length>1) {
      let last=-Infinity;
      for (const group of sections) {
        if (group.top>max && group!==sections.at(-1)) continue;
        const center=size/2+travel*clamp(group.top/max,1);
        if (center-last<16) continue;
        last=center;
        const tick=document.createElement("i");
        tick.style.top=center+"px";
        tick.dataset.index=String(group.index);
        marks.push({center,group,tick});
      }
    }
    ticks.replaceChildren(...marks.map(m=>m.tick));
    view.track={size,travel,marks};
    const drag=view.drag;
    if (drag) drag.target=clamp(grid.scrollTop,max);
    progress(drag?.target ?? grid.scrollTop);
    if (drag) {
      const mark=marks.find(m=>m.group===drag.snap);
      showTip(mark ? Math.min(max,mark.group.top) : drag.target,mark);
    } else if (!tip.hidden) hideTip();
  }

  function describe(y) {
    const end=y>=view.max-1;
    // A section label changes when its heading reaches the sticky position.
    // This can be later than its first row becoming visible below the heading.
    const row=view.rows[view.head ? locate(y+view.head+1) : readingRow(y)];
    const group=end ? view.sections.at(-1) : row.group;
    const label=group.title || "第 "+(row.first+1).toLocaleString()+" 项";
    const percent=end ? 100 : Math.min(99,Math.round(100*y/view.max));
    return {group,label,percent};
  }

  function progress(y) {
    const t=view.track;
    if (!t) return;
    y=clamp(y || 0,view.max);
    if (t.y===y) return;
    t.y=y;
    const {group,label,percent}=describe(y);
    if (t.group!==group) {
      t.group=group;
      if (group.title) select.value=String(group.index);
      for (const mark of t.marks) mark.tick.classList.toggle("active",mark.group===group);
    }
    home.disabled=y<1;
    rail.style.setProperty("--thumb-top",t.travel*y/view.max+"px");
    rail.setAttribute("aria-valuenow",String(percent));
    rail.setAttribute("aria-valuetext",label+"，"+percent+"%");
  }

  function hideTip() {
    view?.preview?.classList.remove("preview");
    if (view) view.preview=null;
    tip.hidden=true;
  }

  function showTip(y,mark) {
    const t=view.track;
    const {label,percent}=describe(y);
    if (view.preview!==mark?.tick) {
      view.preview?.classList.remove("preview");
      view.preview=mark?.tick;
      view.preview?.classList.add("preview");
    }
    tipTitle.textContent=label;
    tipPercent.textContent=percent+"%";
    tip.style.top=(t.size/2+t.travel*y/view.max)+"px";
    tip.classList.toggle("snapped",!!mark);
    tip.hidden=false;
  }

  // Hit testing belongs only to the side rail. Native scrolling, momentum
  // and keyboard navigation in the cards never snap to a section.
  function pointAt(e) {
    const {track:t,drag,max}=view;
    const top=drag?.top ?? rail.getBoundingClientRect().top;
    const local=e.clientY-top;
    const thumb=t.size/2+t.travel*t.y/max;
    const center=local-(drag?.offset || 0);
    // Grabbing either end of the thumb must preserve the grab offset, even
    // if a section dot is underneath it. A mark only snaps on release.
    const onThumb=!drag && Math.abs(local-thumb)<=t.size/2;
    const mark=t.marks.find(m=>Math.abs(m.center-center)<=7);
    const y=onThumb ? t.y : max*clamp((center-t.size/2)/t.travel,1);
    // Let a tiny movement leave the starting section, even when the thumb
    // was grabbed off-centre. Moving back later can still snap to it.
    if (drag && drag.origin!==mark?.group) drag.origin=null;
    const snap=mark && mark.group!==drag?.origin ? mark : null;
    showTip(snap ? Math.min(max,snap.group.top) : y,snap);
    return {y,top,offset:onThumb ? local-thumb : 0,snap:snap?.group,onThumb};
  }

  function scrub({y,snap}) {
    const drag=view.drag;
    drag.target=y;
    drag.snap=snap;
    progress(y);
    seek(y);
  }

  function finishRows() {
    if (!view) return;
    view.scrubTimer=null;
    const drag=view.drag;
    if (drag) drag.next=performance.now()+drag.interval;
    const y=grid.scrollTop-view.paddingTop;
    gridThumbnails.land(view,grid.scrollTop);
    for (const row of view.live) {
      if (!row.deferred) continue;
      row.deferred=false;
      if (row.top+row.size<y || row.top>y+view.height) {
        if (drag) { row.deferred=true; continue; }
      }
      populate(row);
    }
  }

  function stopDrag() {
    const drag=view.drag;
    view.drag=null;
    clearTimeout(view.scrubTimer);
    view.scrubTimer=null;
    rail.classList.remove("dragging");
    hideTip();
    if (drag && rail.hasPointerCapture?.(drag.id)) rail.releasePointerCapture(drag.id);
  }

  rail.onpointerdown=e=>{
    if (!view?.track || view.drag || e.button!==0) return;
    e.preventDefault();
    rail.focus({preventScroll:true});
    if (view.read?.retain) {
      const y=grid.scrollTop;
      view.read.retain(view.rows[locate(y)].first,view.rows[locate(y+view.height)].until);
    }
    const hit=pointAt(e);
    const t=view.track, center=t.size/2+t.travel*t.y/view.max;
    const origin=hit.onThumb ? t.marks.find(m=>Math.abs(m.center-center)<=7)?.group : null;
    view.drag={id:e.pointerId,offset:hit.offset,top:hit.top,origin,next:0,interval:33,last:performance.now()};
    rail.classList.add("dragging");
    if (e.isTrusted) rail.setPointerCapture(e.pointerId);
    scrub(hit);
  };
  rail.onpointerenter=rail.onpointermove=e=>{
    if (!view?.track) return;
    if (!view.drag) {
      if (e.pointerType!=="touch") pointAt(e);
    } else if (e.pointerId===view.drag.id) scrub(pointAt(e));
  };
  rail.onpointerleave=()=>{ if (!view?.drag) hideTip(); };
  rail.onpointerup=e=>{
    if (!view?.drag || e.pointerId!==view.drag.id) return;
    const {target,snap}=view.drag;
    stopDrag();
    const y=clamp(snap?.top ?? target,view.max);
    gridThumbnails.land(view,y);
    seek(y);
    // Mount the destination and start its I/O before the next frame.
    paint();
  };
  rail.onpointercancel=rail.onlostpointercapture=e=>{
    if (view?.drag?.id!==e.pointerId) return;
    stopDrag();
    schedule();
  };
  nav.addEventListener("wheel",e=>{
    if (!view?.track || view.drag || !e.deltaY || e.ctrlKey || e.metaKey) return;
    const unit=e.deltaMode===1 ? 16 : e.deltaMode===2 ? view.height : 1;
    const y=clamp(grid.scrollTop+e.deltaY*unit,view.max);
    if (y===grid.scrollTop) return;
    e.preventDefault();
    hideTip();
    seek(y);
  },{passive:false});
  rail.onkeydown=e=>{
    if (!view?.track || e.altKey || e.ctrlKey || e.metaKey) return;
    const forward=["ArrowRight","ArrowDown","PageDown"].includes(e.key);
    if (!forward && !["ArrowLeft","ArrowUp","PageUp","Home","End"].includes(e.key)) return;
    e.preventDefault();
    hideTip();
    const top=grid.scrollTop;
    if (e.key==="Home" || e.key==="End") seek(e.key==="Home" ? 0 : view.max);
    else if (e.key.startsWith("Page")) seek(top+(forward ? 1 : -1)*view.height*.9);
    else {
      const row=readingRow(top);
      const target=row+(forward ? 1 : -1);
      seek(target<0 ? 0 : target>=view.rows.length ? view.max : view.rows[target].top-view.head);
    }
  };

  function position(anchor,offset,end=false) {
    let y=0;
    for (const group of view.sections) {
      group.top=y;
      y+=view.head;
      for (let i=group.begin;i<group.end;i++) {
        const row=view.rows[i];
        row.top=y;
        y+=row.size+view.gap;
      }
      group.el.style.height=(y-group.top-(group===view.sections.at(-1) ? view.gap : 0))+"px";
    }
    for (const row of view.live) row.el.style.top=(row.top-row.group.top)+"px";
    view.max=Math.max(0,y-view.gap+view.inset-view.height);
    if (anchor) {
      const target=end ? view.max : clamp(anchor.top-offset,view.max);
      if (Math.abs(target-grid.scrollTop)>.75) grid.scrollTop=target;
    }
    updateTrack();
  }

  // Correct estimates when bilingual labels wrap, an image fails, or a user
  // expands a note. Compensate only for changes above the first visible row.
  function measure(entries) {
    if (!view || !grid.clientWidth) return;
    let changed=false;
    for (const {target,contentRect} of entries) {
      const row=target._flowRow;
      if (!view.live.has(row) || row.el!==target || row.pending || !contentRect.height) continue;
      if (Math.abs(row.size-contentRect.height)>.1) {
        row.size=contentRect.height;
        changed=true;
      }
    }
    if (!changed) return;
    const top=grid.scrollTop, row=view.rows[readingRow(top)];
    position(row,row.top-top,view.max>1 && top>=view.max-1);
    schedule();
  }

  function remove(row) {
    view.measure?.unobserve(row.el);
    view.drop?.(row.el);
    row.el.remove();
    row.el=null;
    row.deferred=false;
    view.live.delete(row);
  }

  function layout() {
    if (window.getComputedStyle && !grid.clientWidth) return;
    gridAtlas.prepare(view);
    const style=window.getComputedStyle?.(grid);
    const px=n=>parseFloat(n) || 0;
    const width=(grid.clientWidth || 1040)-px(style?.paddingLeft)-px(style?.paddingRight);
    const height=grid.clientHeight || 720;
    const tracks=style?.gridTemplateColumns?.trim().split(/\s+/);
    const cols=px(tracks?.[0]) ? tracks.length : 5;
    const cell=px(tracks?.[0]) || 192;
    const gap=view.words ? 8 : px(style?.rowGap) || 24;
    const small=window.matchMedia("(max-width: 960px)").matches;
    const pair=grid.classList.contains("compare");
    const sizes=grid.browseSizes;
    const sign=[width,cols,cell,gap,small,pair,sizes.word].join("/");
    view.height=height;
    view.gap=gap;
    view.paddingTop=px(style?.paddingTop);
    view.inset=view.paddingTop+px(style?.paddingBottom);
    if (view.sign===sign) {
      position();
      return;
    }
    view.sign=sign;
    const old=view.rows.length ? view.rows[readingRow(grid.scrollTop)] : null;
    const offset=old ? old.top-grid.scrollTop : view.head;
    for (const row of view.live) remove(row);
    view.rows=[];
    for (const group of view.sections) {
      const minimum=group.examples ? sizes.illustrated : sizes.word;
      const count=view.words ? Math.max(1,Math.floor((width+gap)/(minimum+gap))) : cols;
      group.el.style.setProperty("--flow-cols",String(count));
      group.begin=view.rows.length;
      for (let i=0;i<group.total;i+=count) {
        const first=group.start+i;
        const size=view.words ? (group.examples ? Math.max(sizes.exampleHeight,72) : 72) :
          view.estimate?.(first,cell,pair) || cell*(pair ? 412/640 : 1.5)+54;
        view.rows.push({group,first,until:Math.min(first+count,group.start+group.total),size});
      }
      group.end=view.rows.length;
    }
    position(view.rows[locate(old?.first ?? view.start,"first")],offset);
  }

  function populate(row) {
    const el=row.el;
    function fill(items) {
      if (row.el!==el || !view?.live.has(row)) return;
      const fragment=document.createDocumentFragment();
      const active=view.prepare?.();
      for (let i=0;i<items.length;i++) {
        const tile=gridThumbnails.card(view,items[i],active);
        tile.dataset.browseIndex=String(row.first+i);
        fragment.append(tile);
      }
      row.pending=false;
      el.classList.remove("row-loading","row-error");
      el.style.removeProperty("min-height");
      if (row.preview) gridAtlas.transfer(el,fragment);
      row.preview=false;
      el.replaceChildren(fragment);
      view.sync?.(el);
      view.measure?.observe(el);
      gridThumbnails.update(view);
      if (grid.hasAttribute("aria-busy") && ![...view.live].some(r=>r.pending)) grid.removeAttribute("aria-busy");
    }
    const group=row.group;
    const items=group.items ? group.items.slice(row.first-group.start,row.until-group.start) :
      view.read(row.first,row.until);
    if (!items.then) return fill(items);
    row.pending=true;
    el.style.minHeight=row.size+"px";
    el.classList.add("row-loading");
    items.then(fill).catch(()=>{
      if (row.el!==el || !view?.live.has(row)) return;
      row.pending=false;
      el.classList.remove("row-loading");
      el.classList.add("row-error");
      const retry=document.createElement("button");
      retry.type="button";
      retry.textContent="载入失败，重试";
      retry.onclick=()=>{
        for (const failed of view.live) if (failed.el.classList.contains("row-error")) {
          failed.el.replaceChildren();
          failed.el.classList.remove("row-error");
          populate(failed);
        }
      };
      el.replaceChildren(retry);
      grid.removeAttribute("aria-busy");
    });
  }

  function paint() {
    if (!view.rows.length || (window.getComputedStyle && !grid.clientWidth)) return;
    const {rows,height,max}=view;
    const y=clamp(grid.scrollTop || 0,max);
    const up=y>0 && y<view.y;
    gridThumbnails.visible(view,y);
    view.y=y;
    progress(y);
    // Mount extra rows in the direction of travel. Hysteresis on eviction
    // prevents a small wheel reversal from rebuilding the same row repeatedly.
    // Limit temporary thumbnail work during a drag. Release repaints with
    // the full buffer and resumes neighbouring-page prefetch.
    const dragging=!!view.drag;
    if (dragging && y!==view.drag.lastPaint) {
      const now=performance.now();
      view.drag.interval=now-view.drag.last<29 ? 50 : 33;
      view.drag.last=now;
      view.drag.lastPaint=y;
    }
    const top=y-view.paddingTop;
    const first=locate(top), last=locate(top+height);
    let start=dragging ? first : locate(y-height*(up ? 1.7 : 1));
    let stop=dragging ? last : locate(y+height*(up ? 2 : 2.7));
    // Keep only contiguous neighbours. A long jump can leave a few rows of
    // the old window inside the retention margin, separated by a gap.
    while (rows[start-1]?.el && rows[start].top>y-height*2) start--;
    while (rows[stop+1]?.el && rows[stop+1].top<y+height*3) stop++;
    for (const row of view.live) {
      if (row.first<rows[start].first || row.first>rows[stop].first) remove(row);
    }
    let next=null;
    for (let i=stop;i>=start;i--) {
      const row=rows[i];
      if (!row.el) {
        const el=row.el=document.createElement("div");
        el.className="flow-row"+(view.words ? " word-list" : "");
        el.style.top=(row.top-row.group.top)+"px";
        el._flowRow=row;
        view.live.add(row);
        const before=next?.group===row.group ? next.el :
          Array.from(row.group.el.children).find(child=>child._flowRow?.first>row.first);
        row.group.el.insertBefore(el,before || null);
        const visible=i>=first && i<=last;
        row.preview=visible && gridAtlas.preview(view,row);
        if (dragging && row.preview) {
          row.pending=row.deferred=true;
          el.style.minHeight=row.size+"px";
          el.classList.add("row-loading");
        } else populate(row);
      } else if (dragging && i>=first && i<=last) gridAtlas.reveal(view,row);
      next=row;
    }
    // Always paint the newest index this frame. Only full cards and
    // their high-res fetches share a deadline, never queue old targets.
    if ([...view.live].some(r=>r.deferred)) {
      const wait=dragging ? view.drag.next-performance.now() : 0;
      if (wait<=0) {
        clearTimeout(view.scrubTimer);
        finishRows();
      } else if (!view.scrubTimer) view.scrubTimer=setTimeout(finishRows,wait);
    }
    if (!dragging && view.warm && (start!==view.startRow || stop!==view.endRow)) {
      view.startRow=start;
      view.endRow=stop;
      const low=rows[locate(y-3*height)].first, high=rows[locate(y+4*height)].until;
      if (low<rows[start].first) view.warm(low,rows[start].first);
      if (high>rows[stop].until) view.warm(rows[stop].until,high);
    }
    if (![...view.live].some(row=>row.pending)) grid.removeAttribute("aria-busy");
  }

  function show(options) {
    clear();
    // Card ranges share the word browser's headings and navigation, while
    // keeping the normal card column sizes and a single paged data reader.
    const sections=options.sections || options.groups || [{total:options.total,items:options.items}];
    const stack=document.createElement("div");
    stack.className="browse-stack";
    let start=0;
    select.replaceChildren();
    ticks.replaceChildren();
    sections.forEach((group,index)=>{
      group.index=index;
      group.start=start;
      group.total=group.items?.length ?? group.total;
      start+=group.total;
      const el=group.el=document.createElement(group.title ? "section" : "div");
      el.className="flow-section";
      if (group.title) {
        el.classList.add(options.groups ? "word-group" : "material-group");
        const title=document.createElement("h3");
        title.textContent=group.title;
        el.append(title);
        const option=document.createElement("option");
        option.value=String(index);
        option.textContent=group.title;
        select.append(option);
      }
      stack.append(el);
    });
    select.parentElement.hidden=sections.length<2;
    if (options.previews) browsePreviews.set(grid,options.previews);
    grid.replaceChildren(stack);
    grid.classList.add("flow-grid");
    grid.setAttribute("aria-busy","true");
    grid.scrollTop=0;
    view={start:0,...options,sections,rows:[],words:!!options.groups,head:sections[0]?.title ? 36 : 0,
      live:new Set(),measure:window.ResizeObserver && new window.ResizeObserver(measure)};
    if (view.read) {
      const current=view;
      view.read.onPositions=()=>{ if (view===current) gridAtlas.prepare(view); };
    }
    layout();
    paint();
  }
  function index() {
    if (!view?.rows.length) return 0;
    return view.rows[readingRow(grid.scrollTop || 0)].first;
  }
  function observeExamples() {
    if (!view) inlineView=gridThumbnails.observe(grid);
  }
  return {show,clear,index,observeExamples,resize:()=>schedule(true)};
}
