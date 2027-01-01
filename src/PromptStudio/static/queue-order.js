"use strict";

// Move the existing two-line rows visually. Only a drop commits a change,
// using the two task IDs, never the displayed row numbers.
function bindQueueOrder(list, move, refresh) {
  let drag=null, frame=0, suppressClick=false;

  function position() {
    const d=drag;
    const offset=d.y-d.startY+list.scrollTop-d.startScroll;
    const last=d.rows.length-1;
    const y=Math.max(-d.from*d.height,Math.min((last-d.from)*d.height,offset));
    d.row.style.transform="translateY("+y+"px)";
    const to=d.from+Math.round(y/d.height);
    if (to===d.to) return;
    // Only the neighbours crossed since the last frame need to move.
    for (let i=Math.min(d.to,to);i<=Math.max(d.to,to);i++) {
      if (i===d.from) continue;
      const shift=i<d.from && i>=to ? 1 : i>d.from && i<=to ? -1 : 0;
      d.rows[i].style.transform=shift ? "translateY("+(shift*d.height)+"px)" : "";
    }
    d.to=to;
  }
  function update(time) {
    frame=0;
    const d=drag;
    if (!d?.active) return;
    const rect=list.getBoundingClientRect(), edge=Math.min(rect.height/4,38);
    const speed=Math.max(-1,Math.min(1,Math.max(0,d.y-rect.bottom+edge)/edge
      -Math.max(0,rect.top+edge-d.y)/edge));
    if (speed && (speed<0 ? list.scrollTop>0 : list.scrollTop+list.clientHeight<list.scrollHeight)) {
      const ms=d.last ? Math.min(32,time-d.last) : 16;
      list.scrollTop+=Math.sign(speed)*Math.ceil(Math.abs(speed)*ms*1.15);
      frame=window.requestAnimationFrame(update);
    }
    d.last=time;
    position();
  }
  function finish(drop) {
    const d=drag;
    if (!d) return;
    drag=null;
    if (frame) window.cancelAnimationFrame(frame);
    frame=0;
    if (d.capture.hasPointerCapture?.(d.pointer)) d.capture.releasePointerCapture(d.pointer);
    if (d.active) {
      list.classList.remove("queue-dragging");
      d.row.classList.remove("queue-moving");
      for (const row of d.rows) row.style.transform="";
      if (drop && d.to!==d.from) {
        move(d.row.dataset.queueId,d.rows[d.to].dataset.queueId,d.to<d.from ? "before" : "after");
      }
    }
    refresh();
  }
  list.addEventListener("pointerdown",event=>{
    if (drag || event.button!==0 || event.isPrimary===false) return;
    suppressClick=false;
    if (event.shiftKey || event.ctrlKey || event.metaKey) return;
    const row=event.target.closest("li[data-queue-id]");
    if (!row?.querySelector('.queue-index[role="slider"]') || list.getAttribute("aria-busy")==="true" || event.target.closest(".queue-remove, .queue-pick")) return;
    const handle=event.target.closest(".queue-index");
    if (event.pointerType==="touch" && !handle) return; // keep normal swipe scrolling
    const capture=handle || event.target.closest(".queue-view") || row;
    const rows=Array.from(list.children), from=rows.indexOf(row);
    drag={row,rows,from,to:from,capture,pointer:event.pointerId,startY:event.clientY,
      startScroll:list.scrollTop,height:row.getBoundingClientRect().height};
    if (event.isTrusted) capture.setPointerCapture?.(event.pointerId);
  });
  list.addEventListener("pointermove",event=>{
    if (!drag || event.pointerId!==drag.pointer) return;
    drag.y=event.clientY;
    if (!drag.active) {
      if (Math.abs(drag.y-drag.startY)<5 || !drag.height) return;
      suppressClick=drag.active=true;
      list.classList.add("queue-dragging");
      drag.row.classList.add("queue-moving");
    }
    if (!frame) frame=window.requestAnimationFrame(update);
  });
  list.addEventListener("pointerup",event=>{
    if (!drag || event.pointerId!==drag.pointer) return;
    if (drag.active) {
      drag.y=event.clientY;
      position();
    }
    finish(true);
  });
  list.addEventListener("click",event=>{
    if (!suppressClick || !event.detail) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  },true);
  for (const name of ["pointercancel","lostpointercapture"]) list.addEventListener(name,event=>{
    if (drag && event.pointerId===drag.pointer) finish(false);
  });
  window.addEventListener("blur",()=>finish(false));
  document.addEventListener("keydown",event=>{
    if (drag && event.key==="Escape") {
      event.preventDefault();
      finish(false);
    }
  });
  list.addEventListener("keydown",event=>{
    if (drag || !event.target.matches(".queue-index[role=slider]")) return;
    const row=event.target.parentElement;
    const target={ArrowUp:row.previousElementSibling,ArrowDown:row.nextElementSibling,
      Home:list.firstElementChild,End:list.lastElementChild}[event.key];
    if (target===undefined) return;
    event.preventDefault();
    if (target && target!==row) move(row.dataset.queueId,target.dataset.queueId,
      event.key==="ArrowUp" || event.key==="Home" ? "before" : "after",true);
  });
  return {active:()=>!!drag,cancel:()=>finish(false)};
}

// Keep selection by task ID across moves, prompt refreshes and promotions.
// The running task never participates, even if it was selected while waiting.
function bindQueueSelection(list,removeTasks) {
  const selected=new Set(), bar=byId("queueSelection");
  const indicator=byId("queueIndicator"), summary=byId("queueSummary"), status=byId("queueStatusText");
  const selectedCount=byId("queueSelectedCount"), count=byId("queueCount");
  const remove=byId("queueRemoveSelected"), clearButton=byId("queueClearSelection");
  let anchor=null;
  const ids=()=>Array.from(list.children,row=>row.dataset.queueId);
  // The collapsed queue has a count but no rows. Both views count waiting jobs only.
  function renderCount(size,amount=0) {
    const label=amount ? "已选 "+amount+" 项，共 "+size+" 项排队任务" :
      size ? size+" 项任务等待中" : "当前任务详情";
    if (indicator.dataset.hint===label) return;
    indicator.dataset.hint=label;
    status.textContent=label;
    summary.hidden=!size;
    count.textContent=size || "";
    selectedCount.hidden=!amount;
    selectedCount.textContent=amount || "";
  }
  function sync() {
    const waiting=new Set(ids());
    for (const id of selected) if (!waiting.has(id)) selected.delete(id);
    if (!waiting.has(anchor)) anchor=null;
    bar.hidden=!selected.size;
    renderCount(waiting.size,selected.size);
    for (const row of list.children) {
      const on=selected.has(row.dataset.queueId);
      row.classList.toggle("queue-selected",on);
      // Never show a per-row removal action alongside the bulk controls.
      row.querySelector(".queue-remove").hidden=!!selected.size;
      const pick=row.querySelector(".queue-pick");
      pick.hidden=!selected.size;
      pick.control.checked=on;
      row.querySelector("button.queue-view")?.setAttribute("aria-pressed",String(on));
    }
  }
  function clear() {
    selected.clear();
    anchor=null;
    sync();
  }
  function bind(row,view,id) {
    row.dataset.queueId=id;
    const pick=document.createElement("label"), check=document.createElement("input");
    pick.className="queue-pick";
    pick.hidden=true;
    check.type="checkbox";
    check.setAttribute("aria-label","选择第 "+row.querySelector(".queue-index").textContent+" 项排队任务");
    pick.append(check);
    row.append(pick);
    const open=view.onclick;
    view.onclick=null;
    view.title="单击查看，Ctrl 多选，Shift 连选\n"+view.title;
    row.onclick=event=>{
      if (event.defaultPrevented || event.target.closest(".queue-remove")) return;
      // The label forwards clicks to its checkbox. Only handle the input's click.
      if (event.target===pick) return;
      const ticking=event.target===check;
      const toggle=ticking || event.ctrlKey || event.metaKey;
      if (!toggle && !event.shiftKey) {
        if (!selected.size) anchor=id;
        if (event.target.closest(".queue-view")) open?.();
        return;
      }
      const order=ids(), from=order.indexOf(anchor), to=order.indexOf(id);
      if (to<0 || list.getAttribute("aria-busy")==="true") {
        event.preventDefault();
        return;
      }
      if (!ticking) event.preventDefault();
      if (!toggle) selected.clear();
      if (event.shiftKey && from>=0) {
        for (let i=Math.min(from,to);i<=Math.max(from,to);i++) selected.add(order[i]);
      } else {
        if (selected.has(id)) selected.delete(id);
        else selected.add(id);
        anchor=id;
      }
      sync();
      if (!ticking || !selected.size) (open ? view : list).focus({preventScroll:true});
    };
  }
  remove.onclick=()=>{
    if (!remove.disabled && selected.size) removeTasks(ids().filter(id=>selected.has(id)));
  };
  clearButton.onclick=()=>{ clear(); list.focus({preventScroll:true}); };
  byId("runQueue").addEventListener("keydown",event=>{
    if (event.defaultPrevented || event.isComposing || event.altKey || byId("queueDetails").hidden ||
        list.classList.contains("queue-dragging")) return;
    const mod=event.ctrlKey || event.metaKey;
    if (mod && event.key.toLowerCase()==="a" && list.children.length) {
      for (const id of ids()) selected.add(id);
      anchor=list.firstElementChild.dataset.queueId;
      sync();
    } else if (selected.size && event.key==="Escape") clearButton.click();
    else if (selected.size && event.key==="Delete" && !mod && !event.repeat) remove.click();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  return {sync,clear,bind,renderCount};
}
