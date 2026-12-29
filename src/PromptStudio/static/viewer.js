// Keep a snapshot of the visible set so a new generation cannot shift the
// image being inspected. The gallery and the result list stay independent.
const previewFrames=new WeakMap();
const imageViewer = (() => {
  const dialog=byId("imagePreview"), surface=byId("previewSurface");
  const previous=byId("previewPrevious"), next=byId("previewNext");
  const minus=byId("previewZoomOut"), plus=byId("previewZoomIn");
  const scale=byId("previewScale"), fit=byId("previewFit");
  const pane=byId("previewPane"), fullscreen=byId("previewFullscreen");
  const left=byId("previewLeft"), right=byId("previewRight");
  const mirror=byId("previewMirror"), original=byId("previewReset");
  const use=byId("previewUse"), copy=byId("previewCopy"), seed=byId("previewSeed");
  const save=byId("previewSave"), feedback=byId("previewFeedback");
  let frames=[], index=0, opener=null, drag=null, view=null, feedbackTimer;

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

  function draw() {
    const v=view;
    // Let the user freely move even a small image, leaving a sliver reachable.
    const [width,height]=bounds(v);
    const w=width*v.zoom, h=height*v.zoom;
    const edgeX=Math.min(16,w/2), edgeY=Math.min(16,h/2);
    v.x=Math.max(edgeX-w,Math.min(surface.clientWidth-edgeX,v.x));
    v.y=Math.max(edgeY-h,Math.min(surface.clientHeight-edgeY,v.y));
    // Translate from the source center to the center of the oriented image.
    const orientation=v.turn || v.flip ? " translate("+(width/2)+"px,"+(height/2)+"px)"+
      (v.flip ? " scaleX(-1)" : "")+" rotate("+(90*v.turn)+"deg) translate(-50%,-50%)" : "";
    v.img.style.transform="translate3d("+v.x+"px, "+v.y+"px, 0) scale("+v.zoom+")"+orientation;
    mirror.setAttribute("aria-pressed",String(v.flip));
    fit.textContent=Math.round(v.zoom*100)+"%";
    scale.setAttribute("aria-pressed",String(v.zoom===1));
    scale.title=v.zoom===1 ? "适应窗口" : "查看原始尺寸";
    minus.disabled=v.zoom<=v.minimum;
    plus.disabled=v.zoom>=8;
  }

  function reset() {
    if (!view) return;
    const [width,height]=bounds(view);
    const w=surface.clientWidth, h=surface.clientHeight;
    if (!w || !h) return;
    const initial=Math.min(1,w/width,h/height);
    view.minimum=initial*.2;
    view.zoom=initial;
    view.x=(w-width*initial)/2;
    view.y=(h-height*initial)/2;
    draw();
  }

  function turn(direction) {
    if (!view) return;
    endDrag();
    // A horizontal reflection reverses the visual direction of a source rotation.
    view.turn=(view.turn+(view.flip ? -direction : direction)+4)%4;
    reset();
  }
  function restoreImage() {
    if (!view) return;
    endDrag();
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
    if (dialog.open) reset();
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

  function zoomAt(value, x=surface.clientWidth/2, y=surface.clientHeight/2) {
    if (!view) return;
    const zoom=Math.min(8,Math.max(view.minimum,value));
    // The image pixel under the pointer must keep its screen coordinates.
    const ratio=zoom/view.zoom;
    view.x=x-(x-view.x)*ratio;
    view.y=y-(y-view.y)*ratio;
    view.zoom=zoom;
    draw();
  }

  function endDrag() {
    drag=null;
    surface.classList.remove("dragging");
  }

  function show(at) {
    if (at<0 || at>=frames.length) return;
    endDrag();
    view=null;
    tell("");
    index=at;
    const {src,name,run}=frames[index];
    use.hidden=copy.hidden=seed.hidden=byId("previewReuse").hidden=!!run.wordExample;
    byId("previewPosition").textContent=(index+1)+" / "+frames.length;
    byId("previewFilename").textContent=name;
    byId("previewDimensions").textContent="";
    previous.hidden=next.hidden=frames.length===1;
    const active=document.activeElement;
    previous.disabled=index===0;
    next.disabled=index===frames.length-1;
    if (active===previous && previous.disabled || active===next && next.disabled)
      byId("previewClose").focus({preventScroll:true});
    fit.textContent="–";
    scale.setAttribute("aria-pressed","false");
    mirror.setAttribute("aria-pressed","false");
    left.disabled=right.disabled=mirror.disabled=original.disabled=true;
    minus.disabled=plus.disabled=fit.disabled=scale.disabled=true;
    use.disabled=!hasWorkPrompt(run);
    byId("previewReuse").disabled=use.disabled;
    copy.disabled=!savedWorkPrompt(run);
    const value=run.workflow?.seed ?? run.metadata?.workflow?.seed;
    seed.disabled=!generationRules.validSeed(value);
    seed.title=seed.disabled ? "未记录 Seed" : "复用 Seed · "+value;
    save.href=src;
    save.download=name;
    save.removeAttribute("aria-disabled");
    const img=document.createElement("img");
    img.alt=name;
    img.draggable=false;
    img.hidden=true;
    img.onload=()=>{
      if (surface.firstElementChild!==img) return;
      byId("previewDimensions").textContent=img.naturalWidth+" × "+img.naturalHeight;
      view={img,turn:0,flip:false};
      reset();
      img.hidden=false;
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
    if (run.exampleId && browsePreviews.has(scope)) {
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
        const {img,run}=previewFrames.get(b);
        return {src:img.previewPath || img.getAttribute("src"),name:img.alt,run};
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
  seed.onclick=()=>{
    const {run}=frames[index];
    const value=run.workflow?.seed ?? run.metadata?.workflow?.seed;
    localControls.setSeed(String(value));
    tell("已固定 Seed · "+value);
  };

  byId("previewClose").onclick=()=>dialog.close();
  previous.onclick=()=>show(index-1);
  next.onclick=()=>show(index+1);
  minus.onclick=()=>view && zoomAt(view.zoom/1.25);
  plus.onclick=()=>view && zoomAt(view.zoom*1.25);
  fit.onclick=reset;
  scale.onclick=()=>{if (view) view.zoom===1 ? reset() : zoomAt(1);};
  left.onclick=()=>turn(-1);
  right.onclick=()=>turn(1);
  mirror.onclick=()=>{if (view) {view.flip=!view.flip;draw();}};
  original.onclick=restoreImage;
  dialog.addEventListener("keydown",e=>{
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    if (e.key==="Escape") full() ? toggleFullscreen() : dialog.close();
    else if (e.key==="ArrowLeft") show(index-1);
    else if (e.key==="ArrowRight") show(index+1);
    else if (e.key==="0") restoreImage();
    else if (e.key==="1") {if (view) zoomAt(1);}
    else if (e.key==="r" || e.key==="R") turn(e.shiftKey ? -1 : 1);
    else if (e.key==="h" || e.key==="H") mirror.click();
    else if (e.key==="f" || e.key==="F") toggleFullscreen();
    else if (e.key==="+" || e.key==="=") plus.click();
    else if (e.key==="-") minus.click();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  dialog.addEventListener("click",e=>{
    if (e.target===surface || e.target===dialog || e.target===pane) dialog.close();
  });
  surface.addEventListener("wheel",e=>{
    e.preventDefault();
    if (!view || !e.deltaY) return;
    const unit=e.deltaMode===1 ? 16 : e.deltaMode===2 ? surface.clientHeight : 1;
    const delta=Math.max(-220,Math.min(220,e.deltaY*unit));
    const rect=surface.getBoundingClientRect();
    zoomAt(view.zoom*Math.exp(-delta*.002),e.clientX-rect.left,e.clientY-rect.top);
  },{passive:false});
  surface.addEventListener("dblclick",e=>{
    if (e.button===0 && e.target===view?.img) {
      e.preventDefault();
      restoreImage();
    }
  });
  surface.addEventListener("pointerdown",e=>{
    if (!view || e.target!==view.img || e.button!==0 || e.isPrimary===false) return;
    drag={id:e.pointerId,x:e.clientX,y:e.clientY};
    surface.classList.add("dragging");
    view.img.setPointerCapture?.(e.pointerId);
  });
  surface.addEventListener("pointermove",e=>{
    if (!drag || drag.id!==e.pointerId) return;
    if (!(e.buttons & 1)) return endDrag();
    view.x+=e.clientX-drag.x;
    view.y+=e.clientY-drag.y;
    drag.x=e.clientX;
    drag.y=e.clientY;
    draw();
  });
  for (const event of ["pointerup","pointercancel","lostpointercapture"]) {
    surface.addEventListener(event,e=>{if (e.pointerId===drag?.id) endDrag();});
  }
  window.addEventListener("resize",()=>{if (dialog.open) reset();});
  dialog.addEventListener("close",()=>{
    if (dialog.open) return;
    if (full()) toggleFullscreen();
    frames=[];
    view=null;
    endDrag();
    tell("");
    save.removeAttribute("href");
    surface.replaceChildren();
    if (opener?.isConnected) opener.focus({preventScroll:true});
    opener=null;
  });
  return {open};
})();

function previewTrigger(img,scope,run) {
  const button=document.createElement("button");
  previewFrames.set(button,{img,run});
  button.type="button";
  button.className="preview-trigger";
  button.setAttribute("aria-haspopup","dialog");
  button.setAttribute("aria-controls","imagePreview");
  button.setAttribute("aria-label","预览 "+img.alt);
  button.onclick=()=>imageViewer.open(button,scope);
  return button;
}

function previewButton(src,filename,scope,run) {
  const img=document.createElement("img");
  if (scope===els.galleryGrid || scope===byId("globalGrid") || run?.wordExample) img.loading="lazy";
  if (run?.wordExample) img.decoding="async";
  img.alt=filename || "生成图片";
  const button=previewTrigger(img,scope,run);
  button.append(img);
  if (run?.wordExample) {
    img.previewPath=src;
    gridThumbnails.source(img,src,run.assetId);
  } else img.src=src;
  return button;
}
