// Keep a snapshot of the filtered set so a new generation cannot shift the
// image being inspected. The gallery and the result list stay independent.
const previewFrames=new WeakMap();

// Read the same frame snapshot used by copy, save and reuse. No editor
// defaults or active LoRA stack belong to an earlier generation.
const previewDetails=(()=>{
  const panel=byId("previewDetails"), toggle=byId("previewDetailsToggle");
  const compact=window.matchMedia("(max-width: 959px)");
  const metrics=byId("previewMetrics"), facts=byId("previewFacts");
  const tags=byId("previewTags"), text=byId("previewText");
  const tagsTab=byId("previewTagsTab"), textTab=byId("previewTextTab");
  const loras=byId("previewLoras"), list=loras.querySelector("ul");
  const settings=byId("previewSettings"), rows=settings.querySelector("dl");
  let expanded, preferText=false, sizeField=null;

  function layout() {
    const open=!toggle.hidden && (expanded ?? !compact.matches);
    panel.hidden=!open;
    toggle.setAttribute("aria-expanded",String(open));
    toggle.title=(open ? "收起" : "展开")+"生成详情 (I)";
  }
  function switchMode() {
    const raw=tagsTab.hidden || (preferText && !textTab.hidden);
    tags.hidden=raw;
    text.hidden=!raw;
    tagsTab.setAttribute("aria-pressed",String(!raw));
    textTab.setAttribute("aria-pressed",String(raw));
  }
  tagsTab.onclick=()=>{ preferText=false; switchMode(); };
  textTab.onclick=()=>{ preferText=true; switchMode(); };

  function element(type,value) {
    const el=document.createElement(type);
    el.textContent=value;
    return el;
  }
  function field(parent,label,value) {
    if (!Number.isFinite(value) && !(typeof value==="string" && value.trim())) return;
    const pair=document.createElement("div");
    pair.append(element("dt",label),element("dd",value));
    parent.append(pair);
    return pair;
  }
  function clear() {
    sizeField=null;
    for (const node of [metrics,facts,tags,text,list,rows,byId("previewDate"),byId("previewTagCount")])
      node.replaceChildren();
    panel.scrollTop=0;
    toggle.hidden=panel.hidden=true;
    toggle.setAttribute("aria-expanded","false");
  }
  function render(source,notify) {
    clear();
    if (source.wordExample) return;
    const run=workRecord(source);
    const {workflow:wf,sampling,image_size:size}=run;
    const parts=wf.components || {};
    byId("previewDate").textContent=formatDateTime(run.created_at || run.metadata.created_at);
    if (size.width && size.height) sizeField=field(metrics,"生成尺寸",size.width+" × "+size.height);
    field(metrics,"步数",sampling.steps);
    field(metrics,"CFG",sampling.cfg);
    if (generationRules.validSeed(wf.seed)) field(facts,"Seed",wf.seed);

    const positive=savedWorkPrompt(run), negative=wf.negative_prompt;
    const count=appendWorkTags(tags,run,null,{fallback:positive,notify});
    byId("previewTagCount").textContent=String(count);
    if (positive) text.append(element("h4","正向提示词"),element("p",positive));
    if (typeof negative==="string" && negative.trim())
      text.append(element("h4","负向提示词"),element("p",negative));
    tagsTab.hidden=!count;
    textTab.hidden=!text.childElementCount;
    byId("previewWords").hidden=tagsTab.hidden && textTab.hidden;
    switchMode();

    for (const adapter of Array.isArray(wf.loras) ? wf.loras : []) {
      if (typeof adapter?.name!=="string" || !adapter.name) continue;
      const item=document.createElement("li"), off=adapter.enabled===false;
      const name=adapter.name.split(/[\\/]/).at(-1).replace(/\.safetensors$/i,"");
      item.title=adapter.name;
      item.classList.toggle("inactive",off);
      const weight=adapter.strength_model;
      const label=[off && "已停用",weight!=null && "× "+weight].filter(Boolean).join(" · ");
      item.append(element("span",name),element("span",label));
      list.append(item);
    }
    loras.hidden=!list.childElementCount;
    field(rows,"工作流",wf.label || wf.id);
    field(rows,"模型",parts.unet_name);
    field(rows,"采样器",parts.sampler_name ?? wf.sampler);
    field(rows,"调度器",parts.scheduler ?? wf.scheduler);
    field(rows,"降噪",parts.denoise);
    field(rows,"文本编码器",parts.clip_name);
    field(rows,"VAE",parts.vae_name);
    for (const [label,value] of workTimings(run.comfyui.timing)) field(rows,label,value);
    settings.hidden=!rows.childElementCount;
    toggle.hidden=false;
    layout();
  }
  function loaded(img) {
    if (toggle.hidden || sizeField || !img.naturalWidth || !img.naturalHeight) return;
    sizeField=field(metrics,"图片尺寸",img.naturalWidth+" × "+img.naturalHeight);
    metrics.prepend(sizeField);
  }
  return {render,loaded,toggle,layout,
    close(){ clear(); preferText=false; },
    flip(){ expanded=panel.hidden; layout(); }};
})();

const imageViewer = (() => {
  const dialog=byId("imagePreview"), surface=byId("previewSurface");
  const previous=byId("previewPrevious"), next=byId("previewNext");
  const minus=byId("previewZoomOut"), plus=byId("previewZoomIn");
  const scale=byId("previewScale"), fit=byId("previewFit");
  const pane=byId("previewPane"), fullscreen=byId("previewFullscreen");
  const left=byId("previewLeft"), right=byId("previewRight");
  const mirror=byId("previewMirror"), original=byId("previewReset");
  const use=byId("previewUse"), copy=byId("previewCopy"), seed=byId("previewSeed");
  const copyImage=byId("previewCopyImage");
  const save=byId("previewSave"), folder=byId("previewFolder"), feedback=byId("previewFeedback");
  // The button's accessible shortcut is also the key we show and dispatch.
  const shortcuts=new Map();
  for (const action of dialog.querySelectorAll(".preview-actions [aria-keyshortcuts]")) {
    const key=action.getAttribute("aria-keyshortcuts");
    shortcuts.set(key.toLowerCase(),action);
    const hint=document.createElement("span"), cap=document.createElement("kbd");
    hint.className="preview-shortcut";
    hint.setAttribute("aria-hidden","true");
    cap.textContent=key;
    hint.append(action.getAttribute("aria-description") || action.getAttribute("aria-label"),cap);
    action.append(hint);
  }
  const reducedMotion=window.matchMedia("(prefers-reduced-motion: reduce)");
  const maxZoom=8;
  let frames=[], index=0, opener=null, drag=null, view=null, feedbackTimer, motion=null;
  let sequence=null, requested=0, navigation=0;
  let suppressClick=false, lastWheel=-Infinity, lastTurn=-Infinity, wheelSum=0;

  function tell(message) {
    clearTimeout(feedbackTimer);
    feedback.textContent=message;
    feedback.hidden=!message;
    if (message) feedbackTimer=setTimeout(()=>{feedback.hidden=true;},2400);
  }

  // Pan and zoom always operate on the displayed bounding box, even for portrait rotations.
  function bounds(v) {
    const {naturalWidth:w,naturalHeight:h}=v.img;
    return v.turn%2 ? [h,w] : [w,h];
  }

  // Each axis is independent. A portrait can scroll vertically while its
  // entire width still fits, and the reverse holds after a quarter turn.
  function boundedOffset(offset,space) {
    return space>=0 ? space/2 : Math.max(space,Math.min(0,offset));
  }
  function draw() {
    const v=view;
    const [width,height]=bounds(v);
    const dx=v.width-width*v.zoom, dy=v.height-height*v.zoom;
    v.x=boundedOffset(v.x,dx);
    v.y=boundedOffset(v.y,dy);
    // Translate from the source center to the center of the oriented image.
    const orientation=v.turn || v.flip ? " translate("+(width/2)+"px,"+(height/2)+"px)"+
      (v.flip ? " scaleX(-1)" : "")+" rotate("+(90*v.turn)+"deg) translate(-50%,-50%)" : "";
    v.img.style.transform="translate3d("+v.x+"px, "+v.y+"px, 0) scale("+v.zoom+")"+orientation;
    if (v.lastZoom===v.zoom) return;
    v.lastZoom=v.zoom;
    v.pannable=dx<-.01 || dy<-.01;
    v.img.classList.toggle("zoomed",v.zoom>v.minimum);
    v.img.classList.toggle("pannable",v.pannable);
    fit.textContent=Math.round(v.zoom*100)+"%";
    scale.setAttribute("aria-pressed",String(v.zoom===1));
    scale.title=v.zoom===1 ? "适应窗口" : "查看原始尺寸";
    minus.disabled=v.zoom<=v.minimum;
    plus.disabled=v.zoom>=maxZoom;
  }

  function stopZoom() {
    if (motion) window.cancelAnimationFrame(motion.frame);
    motion=null;
  }

  // Measure only on layout changes. During a drag the only DOM write is
  // the transform. Preserve the point at the centre when the pane resizes.
  function sizeView(preserve) {
    stopZoom();
    endDrag();
    if (!view) return;
    const [width,height]=bounds(view);
    const {width:w,height:h}=surface.getBoundingClientRect();
    if (!w || !h) return;
    const minimum=Math.min(1,w/width,h/height);
    if (preserve && view.zoom>view.minimum && view.zoom>minimum) {
      view.x+=(w-view.width)/2;
      view.y+=(h-view.height)/2;
    } else {
      view.zoom=minimum;
      view.x=view.y=0;
    }
    view.width=w;
    view.height=h;
    view.minimum=minimum;
    view.lastZoom=null;
    mirror.setAttribute("aria-pressed",String(view.flip));
    draw();
  }

  function reset() { sizeView(false); }

  function turn(direction) {
    if (!view) return;
    // A horizontal reflection reverses the visual direction of a source rotation.
    view.turn=(view.turn+(view.flip ? -direction : direction)+4)%4;
    reset();
  }
  function restoreImage() {
    if (!view) return;
    view.turn=0;
    view.flip=false;
    reset();
  }
  const full=()=>document.fullscreenElement===pane;
  function syncFullscreen() {
    const active=full();
    const label=active ? "退出全屏" : "全屏";
    fullscreen.setAttribute("aria-pressed",String(active));
    fullscreen.setAttribute("aria-label",label);
    fullscreen.title=label+" (F)";
    fullscreen.querySelector("use").setAttribute("href",active ? "#i-compress" : "#i-expand");
    if (dialog.open) sizeView(true);
  }
  async function toggleFullscreen() {
    try {
      if (full()) await document.exitFullscreen();
      else if (dialog.open && !fullscreen.hidden) await pane.requestFullscreen();
      if (!dialog.open && full()) await document.exitFullscreen();
    } catch {
      if (dialog.open) tell("浏览器未允许切换全屏，可按 F11 切换浏览器全屏。");
    }
  }
  fullscreen.hidden=!document.fullscreenEnabled || !pane.requestFullscreen;
  fullscreen.onclick=toggleFullscreen;
  document.addEventListener("fullscreenchange",syncFullscreen);
  dialog.addEventListener("cancel",event=>{
    if (full()) { event.preventDefault(); toggleFullscreen(); }
  });

  function zoomAt(value, event, duration=0) {
    stopZoom();
    if (!view) return;
    const {x,y,zoom,minimum}=view;
    const target=value<=minimum+1e-8 ? minimum : Math.abs(value-1)<1e-8 ? 1 : Math.min(maxZoom,value);
    if (target===zoom) return;
    // Zoom belongs to this visit to the image. Keep the wheel in zoom mode
    // through fit, reset and layout changes, including during the first animation.
    if (target>minimum && !view.wheelZoom) {
      view.wheelZoom=true;
      lastWheel=lastTurn=-Infinity;
      wheelSum=0;
      if (frames.length>1) {
        surface.setAttribute("aria-label","滚轮缩放，拖动查看细节。点击翻图按钮或按左右方向键切换图片后，滚轮恢复翻图。");
        fit.title="适应窗口并居中，滚轮仍用于缩放";
      }
    }
    let cx=view.width/2, cy=view.height/2;
    if (event) {
      const rect=surface.getBoundingClientRect();
      const px=event.clientX-rect.left, py=event.clientY-rect.top;
      const [w,h]=bounds(view);
      // The empty margins have no image pixel to pin to the cursor.
      if (px>=x && px<=x+w*zoom) cx=px;
      if (py>=y && py<=y+h*zoom) cy=py;
    }
    function apply(z) {
      view.x=cx+(x-cx)*(z/zoom);
      view.y=cy+(y-cy)*(z/zoom);
      view.zoom=z;
      draw();
    }
    if (!duration || reducedMotion.matches || drag || !window.requestAnimationFrame) return apply(target);
    const start=performance.now();
    function tick(now) {
      const t=Math.max(0,(now-start)/duration);
      if (t>=1) {
        motion=null;
        return apply(target);
      }
      apply(zoom+(target-zoom)*(1-(1-t)**3));
      motion.frame=window.requestAnimationFrame(tick);
    }
    motion={target,frame:window.requestAnimationFrame(tick)};
  }

  previewDetails.toggle.onclick=()=>{
    previewDetails.flip();
    sizeView(true);
  };

  function endDrag() {
    drag=null;
    surface.classList.remove("dragging");
  }

  function position(at,loading=false) {
    requested=at;
    byId("previewPosition").textContent=(at+1)+" / "+frames.length+(loading ? " …" : "");
    previous.hidden=next.hidden=frames.length===1;
    const active=document.activeElement;
    previous.disabled=at===0;
    next.disabled=at===frames.length-1;
    if (active===previous && previous.disabled || active===next && next.disabled)
      byId("previewClose").focus({preventScroll:true});
  }
  function move(direction) {
    const at=requested+direction;
    if (at<0 || at>=frames.length) return;
    // Reversing an in-flight page request leaves the same image on screen.
    if (at===index) {
      navigation++;
      return position(index);
    }
    if (frames[at].run) return show(at);
    const ticket=++navigation;
    position(at,true);
    sequence.resolve(frames[at],direction).then(result=>{
      if (ticket!==navigation || !dialog.open) return;
      const current=frames[index];
      frames=result.frames;
      if (result.at>=0) return show(result.at);
      index=frames.indexOf(current);
      position(index);
    },()=>{
      if (ticket!==navigation || !dialog.open) return;
      position(index);
      tell("无法读取这组图片，请重试。");
    });
  }
  function show(at) {
    if (at<0 || at>=frames.length) return;
    navigation++;
    stopZoom();
    endDrag();
    suppressClick=false;
    view=null;
    tell("");
    index=at;
    const {src,name,run,file}=frames[index];
    previewDetails.render(run,tell);
    workFavorites.bind(byId("previewFavorite"),file && !file.trash ? run : null,tell);
    folder.hidden=!file;
    use.hidden=copy.hidden=seed.hidden=byId("previewReuse").hidden=!!run.wordExample;
    position(index);
    surface.setAttribute("aria-label",frames.length>1 ?
      "滚轮切换图片，单击放大或还原。放大后滚轮只缩放，手动切换图片后恢复翻图。Ctrl 加滚轮可直接缩放。" :
      "单击放大或还原，滚轮缩放，拖动查看细节。");
    fit.title="适应窗口并居中";
    sequence?.warm(frames[index-3]);
    sequence?.warm(frames[index+3]);
    byId("previewFilename").textContent=name;
    byId("previewDimensions").textContent="";
    fit.textContent="–";
    scale.setAttribute("aria-pressed","false");
    mirror.setAttribute("aria-pressed","false");
    left.disabled=right.disabled=mirror.disabled=original.disabled=true;
    minus.disabled=plus.disabled=fit.disabled=scale.disabled=true;
    use.disabled=!hasWorkPrompt(run);
    byId("previewReuse").disabled=use.disabled;
    copy.disabled=!savedWorkPrompt(run);
    copyImage.disabled=true;
    const value=run.workflow?.seed ?? run.metadata?.workflow?.seed;
    seed.disabled=!generationRules.validSeed(value);
    const seedHint=seed.disabled ? "未记录 Seed" : "复用 Seed · "+value;
    seed.setAttribute("aria-description",seedHint);
    seed.querySelector(".preview-shortcut").firstChild.textContent=seedHint;
    save.setAttribute("href",src);
    save.setAttribute("download",name);
    save.removeAttribute("aria-disabled");
    const img=document.createElement("img");
    img.alt=name;
    img.draggable=false;
    img.hidden=true;
    img.onload=()=>{
      if (surface.firstElementChild!==img) return;
      byId("previewDimensions").textContent=img.naturalWidth+" × "+img.naturalHeight;
      previewDetails.loaded(img);
      view={img,turn:0,flip:false,wheelZoom:false};
      reset();
      img.hidden=false;
      copyImage.disabled=false;
      fit.disabled=scale.disabled=false;
      left.disabled=right.disabled=mirror.disabled=original.disabled=false;
    };
    img.onerror=()=>{
      if (surface.firstElementChild!==img) return;
      save.removeAttribute("href");
      save.setAttribute("aria-disabled","true");
      const error=document.createElement("span");
      error.setAttribute("role","status");
      error.textContent="无法读取这张图片";
      surface.replaceChildren(error);
    };
    surface.replaceChildren(img);
    img.src=src;
  }

  function open(button,scope) {
    if (dialog.open || (scope===els.galleryGrid && picking)) return;
    const {run}=previewFrames.get(button);
    let at;
    sequence=scope===els.galleryGrid ? galleryPreviewFrames(button) : null;
    if (sequence) {
      ({frames,at}=sequence);
    } else if (run.exampleId && browsePreviews.has(scope)) {
      const rows=browsePreviews.get(scope)();
      at=rows.findIndex(row=>row.id===run.exampleId);
      if (at<0) return;
      frames=rows.map(row=>({src:row.preview,run:{wordExample:true},
        name:row.credit ? row.name_zh+" · "+row.credit+".jpg" : row.name}));
    } else {
      const buttons=[...scope.querySelectorAll(".preview-trigger")].filter(other=>
        scope!==byId("globalGrid") || !!previewFrames.get(other)?.run?.wordExample===!!run.wordExample);
      at=buttons.indexOf(button);
      if (at<0) return;
      frames=buttons.map(b=>{
        const {img,run,file}=previewFrames.get(b);
        return {src:img.previewPath || img.getAttribute("src"),name:img.alt,run,file};
      });
    }
    opener=button;
    closeWorkMenu();
    dialog.showModal();
    show(at);
  }

  byId("previewReuse").onclick=()=>{
    const frame=frames[index];
    reuseWork(frame.run,()=>{
      if (frame!==frames[index] || !dialog.open) return false;
      opener=null;
      dialog.close();
      return true;
    },tell);
  };
  use.onclick=()=>{
    const {run}=frames[index];
    opener=null; // useWorkPrompt places focus in the editor.
    dialog.close();
    useWorkPrompt(run);
  };
  copy.onclick=()=>{
    const frame=frames[index];
    return copyWorkPrompt(frame.run, message=>{
      if (frames[index]===frame) tell(message);
    });
  };
  folder.onclick=()=>{
    const frame=frames[index];
    if (frame?.file) return openGalleryLocation(folder,frame.file,message=>{
      if (frames[index]===frame) tell(message);
    });
  };
  copyImage.onclick=()=>{
    const current=view;
    if (current) return copyWorkImage(copyImage,current.img,tell,()=>view===current);
  };
  seed.onclick=()=>{
    const {run}=frames[index];
    const value=run.workflow?.seed ?? run.metadata?.workflow?.seed;
    localControls.setSeed(String(value));
    tell("已固定 Seed · "+value);
  };

  byId("previewClose").onclick=()=>dialog.close();
  previous.onclick=()=>move(-1);
  next.onclick=()=>move(1);
  minus.onclick=()=>view && zoomAt(view.zoom/1.25);
  plus.onclick=()=>view && zoomAt(view.zoom*1.25);
  fit.onclick=reset;
  scale.onclick=()=>{if (view) view.zoom===1 ? reset() : zoomAt(1);};
  left.onclick=()=>turn(-1);
  right.onclick=()=>turn(1);
  mirror.onclick=()=>{
    if (!view) return;
    view.flip=!view.flip;
    mirror.setAttribute("aria-pressed",String(view.flip));
    draw();
  };
  original.onclick=restoreImage;
  dialog.addEventListener("keydown",e=>{
    if (!dialog.open || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.isComposing ||
        deleteDialog.open || e.target.closest("input, textarea, select, [contenteditable], [role=textbox]")) return;
    const action=shortcuts.get((e.shiftKey ? "shift+" : "")+e.key.toLowerCase());
    if (action) {
      if (e.repeat || drag || requested!==index || action.hidden || action.disabled ||
          action.getAttribute("aria-disabled")==="true") return;
      action.click();
    }
    else if (isDeleteKey(e)) {
      const frame=frames[index], ticket=navigation;
      if (!frame?.file || frame.run.wordExample || requested!==index || drag) return;
      const current=()=>dialog.open && ticket===navigation && frames[index]===frame && requested===index;
      requestImageRemoval(frame,current,()=>{
        if (!current()) return;
        opener=null;
        dialog.close();
      },tell);
    }
    else if (e.key==="Escape") {
      if (!e.repeat) full() ? toggleFullscreen() : dialog.close();
    }
    else if (e.key==="ArrowLeft") move(-1);
    else if (e.key==="ArrowRight") move(1);
    else if (e.key==="0") restoreImage();
    else if (e.key==="1") {if (view) zoomAt(1);}
    else if (e.key==="r" || e.key==="R") turn(e.shiftKey ? -1 : 1);
    else if (e.key==="h" || e.key==="H") mirror.click();
    else if (e.key==="f" || e.key==="F") toggleFullscreen();
    else if ((e.key==="i" || e.key==="I") && !previewDetails.toggle.hidden) previewDetails.toggle.click();
    else if (e.key==="+" || e.key==="=") plus.click();
    else if (e.key==="-") minus.click();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  dialog.addEventListener("click",e=>{
    if (e.target===surface || e.target===dialog || e.target===pane) dialog.close();
  });
  function wheelPreview(e) {
    if (!e.deltaY || Math.abs(e.deltaX || 0)>Math.abs(e.deltaY)) return;
    e.preventDefault();
    if (drag) return;
    if (frames.length>1 && !view?.wheelZoom && !e.ctrlKey && !e.metaKey) {
      const now=performance.now();
      // A mouse notch advances once. Accumulate small precision-pad deltas
      // without turning an inertial tail into several accidental advances.
      const discrete=e.deltaMode!==0 && e.deltaMode!==undefined || Math.abs(e.deltaY)>=80;
      if (now-lastWheel>160 || Math.sign(wheelSum)!==Math.sign(e.deltaY)) wheelSum=0;
      lastWheel=now;
      wheelSum+=e.deltaY;
      if (!discrete && (now-lastTurn<160 || Math.abs(wheelSum)<60)) return;
      lastTurn=now;
      wheelSum=0;
      move(Math.sign(e.deltaY));
      return;
    }
    if (!view) return;
    // About five mouse detents per doubling. Accumulate rapid wheel input
    // against the destination. Precision touchpad deltas follow the hand.
    const unit=e.deltaMode===1 ? 3 : e.deltaMode===2 ? 1 : 100;
    const steps=Math.max(-2,Math.min(2,e.deltaY/unit));
    const base=motion?.target ?? view.zoom;
    zoomAt(base*2**(-steps/5),e,Math.abs(steps)>=.5 && !e.ctrlKey ? 85 : 0);
  }
  for (const node of [surface,previous,next]) node.addEventListener("wheel",wheelPreview,{passive:false});
  surface.addEventListener("click",e=>{
    if (e.target!==view?.img || e.button!==0 || e.detail>1 || suppressClick) return;
    e.preventDefault();
    const detail=view.minimum<1 ? 1 : 2;
    zoomAt((motion?.target ?? view.zoom)>view.minimum ? view.minimum : detail,e,120);
  });
  surface.addEventListener("pointerdown",e=>{
    if (!view || e.target!==view.img || e.button!==0 || e.isPrimary===false) return;
    suppressClick=false;
    if (e.isTrusted) view.img.setPointerCapture?.(e.pointerId);
    drag={id:e.pointerId,x:e.clientX,y:e.clientY};
  });
  surface.addEventListener("pointermove",e=>{
    if (!drag || drag.id!==e.pointerId) return;
    if (!(e.buttons & 1)) return endDrag();
    const dx=e.clientX-drag.x, dy=e.clientY-drag.y;
    if (!drag.moved) {
      if (dx*dx+dy*dy<9) return;
      suppressClick=true;
      if (!view.pannable) return;
      stopZoom();
      drag.moved=true;
      surface.classList.add("dragging");
    }
    view.x+=dx;
    view.y+=dy;
    drag.x=e.clientX;
    drag.y=e.clientY;
    draw();
  });
  for (const event of ["pointerup","pointercancel","lostpointercapture"]) {
    surface.addEventListener(event,e=>{if (e.pointerId===drag?.id) endDrag();});
  }
  window.addEventListener("resize",()=>{if (dialog.open) { previewDetails.layout(); sizeView(true); }});
  dialog.addEventListener("close",()=>{
    if (dialog.open) return;
    navigation++;
    const located=sequence?.close(opener && frames[index]);
    sequence=null;
    lastWheel=lastTurn=-Infinity;
    wheelSum=0;
    stopZoom();
    if (full()) toggleFullscreen();
    frames=[];
    view=null;
    endDrag();
    tell("");
    save.removeAttribute("href");
    surface.replaceChildren();
    previewDetails.close();
    if (!located && opener?.isConnected) opener.focus({preventScroll:true});
    opener=null;
  });
  function openRecord(run,at,trash) {
    if (dialog.open || !run.images[at]?.asset_path) throw Error("无法打开该预览");
    sequence=null;
    frames=run.images.map(file=>workImageFrame(run,file,trash));
    opener=null;
    closeWorkMenu();
    dialog.showModal();
    show(at);
  }
  return {open,openRecord};
})();

function previewTrigger(img,scope,run,file=null) {
  const button=document.createElement("button");
  previewFrames.set(button,{img,run,file});
  button.type="button";
  button.className="preview-trigger";
  button.setAttribute("aria-haspopup","dialog");
  button.setAttribute("aria-controls","imagePreview");
  button.setAttribute("aria-label","预览 "+img.alt);
  button.onclick=()=>imageViewer.open(button,scope);
  return button;
}

function previewButton(src,filename,scope,run,file=null,thumb=null) {
  const img=document.createElement("img");
  if (scope===els.galleryGrid || scope===byId("globalGrid") || run?.wordExample) img.loading="lazy";
  if (run?.wordExample) img.decoding="async";
  img.alt=filename || "生成图片";
  const button=previewTrigger(img,scope,run,file);
  button.append(img);
  if (thumb) {
    img.previewPath=src;
    img.decoding="async";
    gridThumbnails.source(img,thumb);
  } else if (run?.wordExample) {
    img.previewPath=src;
    gridThumbnails.source(img,src,run.assetId);
  } else img.src=src;
  return button;
}
