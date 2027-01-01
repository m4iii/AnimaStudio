"use strict";

// Tracked requests are idempotent by ID. Never resend a POST after a lost
// acknowledgement: read that same ID, even when the connection was interrupted.
const taskIO={
  async submit(id,kind,payload) {
    const body=JSON.stringify({...payload,kind});
    const response=await studioRequest("/api/tasks/"+id,{
      method:"POST",body,headers:window.studioResults?.headers(),keepalive:body.length<15000,signal:window.AbortSignal?.timeout?.(12000)
    }).catch(()=>null);
    if (response && !response.ok && response.status<500) {
      throw Error((await response.json()).error || "提交失败");
    }
    return Boolean(response?.ok);
  },
  cancel(id,mode) {
    return api("/api/tasks/"+id+"/cancel",{
      method:"POST",body:JSON.stringify({mode}),keepalive:true,signal:window.AbortSignal?.timeout?.(10000)
    });
  },
  phase(job,mode=job.cancel_mode) {
    if (mode==="all") return "取消中";
    if (mode==="remaining") return "等待本张完成";
    if (job.saving_only) return "保存中";
    return ({pending:"准备中",preparing:"准备中",submitting:"提交中",queued:"排队中",
      running:"生成中",waiting:"等待返回"})[job.phase] || "接收中";
  },
  done(kind,job,count) {
    if (job.saving_only) return "已保存 "+count+" 份工作流";
    if (kind==="random" || job.total>1) return (kind==="random" ? "随机生成完成，共 " : "生成完成，共 ")+count+" 张";
    return "生成完成"+timingLabel(job.results.at(-1)?.comfyui?.timing);
  }
};

// Queue state arrives on the workspace stream. A single head request handles
// result delivery and fallback. Session storage contains references, never prompts.
const studioQueue=(()=>{
  const key="anima.editor.queue.v1", refs=new Map(), stopping=new Map();
  const box=byId("runQueue"), panel=byId("queueDetails"), toggle=byId("queueToggle");
  const stop=document.createElement("button"), remaining=byId("queueRemaining"), list=byId("queueWaiting");
  const rowStop=byId("queueCurrentStop");
  stop.id="queueStop";
  stop.type="button";
  stop.className="stop-task";
  stop.innerHTML=studioIcon("stop");
  stop.title="停止全部任务，清空排队，保留已生成的图片";
  stop.setAttribute("aria-label",stop.title);
  const clock=byId("queueClock"), progress=byId("queueProgress");
  let live=[], timer, clockTimer, started, waitingKey="", polling=false, refresh=false, failures=0;
  const sorter=bindQueueOrder(list,move,renderWaiting);
  const selection=bindQueueSelection(list,ids=>cancelMany(ids,null));
  let moving=false, revision=0, cancellingMany=false;
  const modeOf=job=>stopping.get(job.id) || job.cancel_mode;
  let image=null;
  let pushed=false, streamVersion=-1, buffered=null, queueMode="running", suspended=false;

  function persist() {
    try {
      if (refs.size) window.sessionStorage.setItem(key,JSON.stringify(
        [...refs.values()].map(({id,kind,start,number})=>({id,kind,start,number}))));
      else window.sessionStorage.removeItem(key);
    } catch { /* Active IDs are also available from the server on reload. */ }
  }
  function remember(job) {
    if (!/^[a-f0-9]{32}$/.test(job.id) || !["generate","random"].includes(job.kind)) return;
    let ref=refs.get(job.id);
    if (!ref) {
      ref={id:job.id,kind:job.kind,start:job.start || Date.now(),delivered:0};
      refs.set(job.id,ref);
    }
    if (job.edit_id && ref.editId!==job.edit_id) {
      if (ref.editId) {
        delete ref.accept;
        delete ref.payload;
        delete ref.preview;
      }
      ref.editId=job.edit_id;
    }
    if (job.number) ref.number=job.number;
    return ref;
  }
  function syncQueue(items,force=false) {
    // Missing references may have just finished. Keep them at the front for
    // replay, followed by the server's dispatch order, not submission numbers.
    const changed=force || items.length!==live.length || items.some((job,i)=>
      live[i].id!==job.id || refs.get(job.id)?.number!==job.number || live[i].edit_id!==job.edit_id);
    live=items;
    if (!changed) return;
    for (const item of live) {
      const ref=remember(item);
      if (!ref) continue;
      refs.delete(item.id);
      refs.set(item.id,ref);
    }
    persist();
  }
  function offline(hide=false) {
    revision++;
    pushed=false;
    streamVersion=-1;
    buffered=null;
    suspended=hide;
    clearTimeout(timer);
    if (!hide && refs.size) timer=setTimeout(poll,850);
  }
  function applySnapshot(frame) {
    // Drop removed waiting items in bulk. Keep the former head for its
    // terminal receipt, even if it finished before we saw it start.
    const ids=new Set(frame.items.map(row=>row.id));
    const current=currentJob();
    const external=new Set(live.filter(row=>row.external).map(row=>row.id));
    let removed=false;
    for (const [id,ref] of refs) {
      if (ref.sending || !ref.number || ids.has(id)) continue;
      if (!external.has(id) && (id===current?.id || id===frame.last_finished || ref.collecting)) continue;
      refs.delete(id);
      removed=true;
    }
    queueMode=frame.mode;
    syncQueue(frame.items,removed);
    failures=0;
    render();
  }
  function event(frame,progressOnly=false) {
    if (!Number.isSafeInteger(frame.revision)) throw Error("无效的队列版本");
    if (frame.revision<streamVersion) return;
    suspended=false;
    if (progressOnly) {
      if (!pushed || frame.revision!==streamVersion) throw Error("需要刷新队列");
      const job=frame.item, rows=buffered?.items || live;
      if (!job || rows[0]?.id!==job.id) return;
      const previous=rows[0];
      rows[0]=job;
      if (buffered) return;
      if ((previous.phase==="pending")!==(job.phase==="pending") || modeOf(previous)!==modeOf(job)) render();
      else renderProgress(job);
      if (!job.external && job.completed>(refs.get(job.id)?.delivered ?? 0)) poll();
      return;
    }
    if (frame.revision===streamVersion) return;
    if (!Array.isArray(frame.items)) throw Error("无效的队列快照");
    pushed=true;
    streamVersion=frame.revision;
    buffered=frame;
    poll();
  }
  function head() {
    let unacknowledged;
    for (const ref of refs.values()) {
      if (ref.sending) continue;
      if (ref.number!=null) return ref;
      unacknowledged ??=ref;
    }
    return unacknowledged;
  }
  const promptOf=id=>refs.get(id)?.payload ?? refs.get(id)?.preview;
  let reading=false, retryAt=0, retryPrompts;
  async function readMissing() {
    if (panel.hidden || !state.taskQueuePrompts || reading || Date.now()<retryAt) return;
    let since=Infinity;
    for (const job of live) if (!promptOf(job.id)) since=Math.min(since,job.number);
    if (!Number.isFinite(since)) return;
    clearTimeout(retryPrompts);
    reading=true;
    const versions=new Map(live.map(t=>[t.id,t.edit_id]));
    try {
      const {items}=await api("/api/tasks/prompts?since="+since,{
        headers:{"X-Anima-Studio":"queue"},cache:"no-store",signal:window.AbortSignal?.timeout?.(6000)
      });
      for (const [id,info] of Object.entries(items)) {
        const ref=refs.get(id);
        if (ref && !ref.payload && versions.get(id)===ref.editId) ref.preview=info;
      }
      waitingKey=null;
      renderWaiting();
    } catch {
      // Optional details must not interfere with job progress or cancellation.
      retryAt=Date.now()+5000;
      if (pushed) retryPrompts=setTimeout(readMissing,5010);
    } finally {
      reading=false;
      // An edit or admission can overtake the one in-flight preview read.
      if (pushed && live.some(t=>versions.get(t.id)!==t.edit_id)) void readMissing();
    }
  }
  function tick() {
    clock.textContent=clockLabel(Math.max(0,(performance.now()-started)/1000));
  }
  function currentJob() {
    return live[0]?.phase==="pending" ? null : live[0];
  }
  function renderWaiting() {
    if (sorter.active()) return;
    const offset=currentJob() ? 1 : 0;
    if (panel.hidden && pushed) {
      // Collapsed queues only need a count. Build prompts and rows on demand.
      if (waitingKey!==null) {
        waitingKey=null;
        list.replaceChildren();
        byId("queueCurrent").replaceChildren();
        selection.clear();
      }
      selection.renderCount(live.length-offset);
      return;
    }
    readMissing();
    const single=!!offset && modeOf(live[0])==="remaining";
    const ids=offset+":"+single+":"+cancellingMany+":"+live.map(t=>t.edit_id || t.id).join(",");
    if (ids===waitingKey) return;
    waitingKey=ids;
    const views=queuePrompts.rows(live,promptOf,single), waiting=live.slice(offset);
    const current=byId("queueCurrent");
    current.parentElement.hidden=!offset;
    current.replaceChildren(...views.splice(0,offset));
    const rows=waiting.map((job,i)=>{
      const row=document.createElement("li"), index=document.createElement("span");
      index.className="queue-index";
      index.textContent=String(i+1);
      const view=views[i];
      if (state.taskQueueMove && waiting.length>1 && job.phase==="pending") {
        index.title="拖动调整顺序，或用上下键移动，Home 置顶，End 置底";
        index.tabIndex=0;
        index.setAttribute("role","slider");
        index.setAttribute("aria-label","调整任务 #"+job.number+" 的顺序，"+view.firstElementChild.textContent);
        index.setAttribute("aria-orientation","vertical");
        index.setAttribute("aria-valuemin","1");
        index.setAttribute("aria-valuemax",String(waiting.length));
        index.setAttribute("aria-valuenow",String(i+1));
      }
      const remove=document.createElement("button");
      remove.className="queue-remove";
      remove.type="button";
      remove.dataset.hint="移除这项排队任务";
      remove.setAttribute("aria-label","移除第 "+(i+1)+" 批，"+view.firstElementChild.textContent);
      remove.innerHTML=studioIcon("close");
      remove.disabled=cancellingMany || stopping.has(job.id);
      remove.onclick=event=>{
        if (!remove.hidden && event.detail<=1) cancel(job,"pending",remove);
      };
      row.append(index,view,remove);
      selection.bind(row,view,job.id);
      return row;
    });
    const top=list.scrollTop;
    list.replaceChildren(...rows);
    selection.sync();
    list.scrollTop=top;
  }
  async function move(id,targetId,position,keyboard=false) {
    if (moving || cancellingMany || stopping.size) return;
    const source=live.find(t=>t.id===id);
    const next=live.filter(t=>t.id!==id);
    const at=next.findIndex(t=>t.id===targetId);
    if (source?.phase!=="pending" || next[at]?.phase!=="pending") {
      announce("队列已变化，请重新拖动");
      return;
    }
    // Preview the drop immediately. The server owns the order saved for a
    // reload. Don't let an older progress poll undo a newer move.
    const previous=live;
    next.splice(at+Number(position==="after"),0,source);
    moving=true;
    revision++;
    list.setAttribute("aria-busy","true");
    live=next;
    render();
    try {
      const data=await api("/api/tasks/queue",{
        method:"POST",headers:{"X-Anima-Studio":"queue"},
        body:JSON.stringify({action:"move",task_id:id,target_id:targetId,position}),
        signal:window.AbortSignal?.timeout?.(6000)
      });
      if (!buffered) syncQueue(data.items,true);
    } catch (err) {
      live=previous;
      announce(err.message || "未确认排序，正在重新核对队列");
    } finally {
      moving=false;
      list.removeAttribute("aria-busy");
      if (!buffered) render();
      poll();
      const handle=list.querySelector('[data-queue-id="'+id+'"] .queue-index');
      if (keyboard) handle?.focus({preventScroll:true});
      handle?.parentElement.scrollIntoView?.({block:"nearest"});
    }
  }
  // Keep a single stop button beside the visible action, independent of queue expansion.
  function placeStop() {
    if (!live.length) return stop.remove();
    const action=byId("manualActions").hidden ? els.runRandomBtn : els.generateBtn;
    if (action.nextElementSibling!==stop) action.after(stop);
  }
  function render() {
    const job=live[0];
    queueEditor.sync(live);
    box.hidden=!job;
    placeStop();
    updateActionLabels();
    if (!job) {
      image=null;
      sorter.cancel();
      clearInterval(clockTimer);
      clockTimer=null;
      panel.hidden=true;
      toggle.setAttribute("aria-expanded","false");
      renderWaiting();
      return;
    }
    const mode=modeOf(job);
    const waiting=live.length-Number(!!currentJob());
    const busy=cancellingMany || moving || !!stopping.size || job.phase==="unconfirmed";
    stop.disabled=busy || (!waiting && mode==="all");
    byId("queueRemoveSelected").disabled=busy;
    rowStop.disabled=busy || mode==="all";
    remaining.disabled=busy;
    renderProgress(job);
    renderWaiting();
  }
  function renderProgress(job) {
    const mode=modeOf(job), single=mode==="remaining";
    const count=!single && job.total>1 ? " "+Math.min(job.total,job.current || job.completed+1)+"/"+job.total : "";
    const paused=queueMode==="paused" || queueMode==="restart";
    const phase=queueMode==="storage_error" ? "队列存储异常" : job.phase==="unconfirmed" ? "待确认" :
      paused && job.phase==="pending" ? "队列已暂停" :
      taskIO.phase(job,mode)+count+(paused ? " · 完成后暂停" : "");
    byId("queuePhase").textContent=failures ? "重连中" : phase;
    remaining.hidden=job.saving_only || !!mode || job.completed>=job.total-1 || job.phase==="unconfirmed";
    // Keep the original batch for result delivery. "Stop after this image" follows
    // only this sampler, even during the POST and when reattaching mid-decode.
    const completed=job.completed || 0;
    const sample=single ? job.image_progress : null;
    // A final receipt may increment completed before the head leaves the queue.
    if (!image || image.id!==job.id || (image.completed!==completed && (!single || job.steps || sample?.steps))) {
      image={id:job.id,completed,offset:completed ? job.elapsed : 0,fraction:0};
    }
    const sampling=job.phase==="running" && job.steps>0;
    // Older servers also used step/steps for pre-submission, before a frame starts.
    const submitting=job.kind==="generate" && job.steps===job.total && (job.current ?? 0)<=completed;
    if (sample) {
      if (sample.steps>0) image.fraction=sample.step/sample.steps;
    } else if (sampling || (single && job.phase==="cancelling" && !submitting && job.steps>0)) {
      image.fraction=job.step/job.steps;
    }
    progress.hidden=!single && !sampling && job.total===1;
    const label=single ? "当前图片进度" : "当前批次进度";
    if (progress.getAttribute("aria-label")!==label) progress.setAttribute("aria-label",label);
    const fraction=Math.min(1,image.fraction);
    progress.value=single ? fraction : Math.min(1,(completed+(sampling ? fraction : 0))/job.total);
    const elapsed=single ? (sample?.elapsed ?? job.elapsed-image.offset) : job.elapsed;
    started=performance.now()-1000*elapsed;
    tick();
    if (job.phase==="pending" || job.phase==="unconfirmed") {
      clearInterval(clockTimer);
      clockTimer=null;
    } else clockTimer ??= setInterval(tick,250);
  }
  toggle.onclick=()=>{
    sorter.cancel();
    panel.hidden=!panel.hidden;
    if (panel.hidden) selection.clear();
    toggle.setAttribute("aria-expanded",String(!panel.hidden));
    renderWaiting();
  };
  // The bottom stop targets the visible queue. Row controls only affect their own batch.
  for (const button of [stop,rowStop,remaining]) {
    let pressed;
    button.onpointerdown=()=>{ pressed=live[0]?.id; };
    button.onclick=event=>{
      const job=currentJob();
      if (button.disabled || event?.detail>1 || (event?.detail && pressed && pressed!==live[0]?.id)) return;
      if (button===stop) {
        const ids=live.filter(t=>t.phase==="pending").map(t=>t.id);
        if (ids.length) return cancelMany(ids,job?.id || null);
      }
      if (job) return cancel(job,button===remaining ? "remaining" : "all",button);
    };
  }
  async function cancelMany(ids,stopId) {
    if (!ids.length || cancellingMany || moving || stopping.size) return;
    sorter.cancel();
    const removed=new Set();
    let items;
    cancellingMany=true;
    revision++;
    render();
    try {
      if (state.taskQueueCancelMany) {
        const data=await api("/api/tasks/queue",{
          method:"POST",headers:{"X-Anima-Studio":"queue"},
          body:JSON.stringify({action:"cancel",pending_ids:ids,current_id:stopId}),
          signal:window.AbortSignal?.timeout?.(10000)
        });
        items=data.items;
        for (const id of ids) removed.add(id);
      } else {
        // Older servers can finish their running queue without a restart.
        // Guard every waiting ID against promotion before stopping the head.
        let next=0;
        async function removePending() {
          while (next<ids.length) {
            const id=ids[next++];
            try {
              if ((await taskIO.cancel(id,"pending")).phase==="cancelled") removed.add(id);
            } catch { /* Keep unconfirmed IDs for the next status poll. */ }
          }
        }
        await Promise.all(Array.from({length:Math.min(4,ids.length)},removePending));
        if (stopId) {
          const reply=await taskIO.cancel(stopId,"all");
          const target=live.find(t=>t.id===stopId);
          if (target) target.cancel_mode=reply.cancel_mode;
        }
      }
      const message="已取消 "+removed.size+" 个排队任务";
      announce(removed.size!==ids.length ? message+"，其余任务正在核对" :
        stopId ? message+"，正在停止当前任务" : message);
    } catch (err) {
      announce(err.message || "未确认取消，正在核对队列");
    } finally {
      // Keep the current reference to collect any just-completed images.
      for (const id of removed) refs.delete(id);
      if (!buffered) syncQueue(items || live.filter(t=>!removed.has(t.id)),true);
      cancellingMany=false;
      if (!buffered) render();
      poll();
    }
  }

  async function cancel(job,mode,button) {
    if (!job || cancellingMany || stopping.has(job.id) || (mode==="pending" && moving)) return;
    stopping.set(job.id,mode);
    button.disabled=true;
    render();
    try {
      const reply=await taskIO.cancel(job.id,mode);
      revision++;
      if (mode==="pending" && reply.phase==="cancelled") {
        refs.delete(job.id);
        live=live.filter(t=>t.id!==job.id);
        persist();
        announce("已移出队列");
      } else {
        const target=live.find(t=>t.id===job.id);
        if (target) target.cancel_mode=reply.cancel_mode;
      }
    } catch (err) {
      announce(err.message || "未确认取消，请重试");
    } finally {
      stopping.delete(job.id);
      button.disabled=false;
      if (!buffered) render();
      poll();
    }
  }
  function finish(ref,job) {
    refs.delete(ref.id);
    persist();
    const kind=byId("manualActions").hidden ? "random" : "generate";
    if (job.phase==="error" || job.phase==="expired") {
      reportGenerationIssue(kind,job.error,{number:job.number ?? ref.number,expired:job.phase==="expired"});
      return;
    }
    const unit=job.saving_only ? " 份工作流" : " 张";
    let message, tone="";
    if (job.phase==="cancelled") {
      // A waiting item removed in another tab never ran. Replaying its
      // receipt should not report that the active task was interrupted.
      if (job.elapsed===0 && !job.completed && refs.size) return;
      message=job.cancel_mode==="remaining" ? "已取消本批剩余图片" : job.total>1 ? "已停止当前批次" : "当前任务已停止";
      if (ref.delivered) message+=" · 已保留 "+ref.delivered+unit;
      tone="cancelled";
    } else {
      tone="done";
      message=taskIO.done(ref.kind,job,ref.delivered);
    }
    if (refs.size) {
      if (tone!=="done") announce(message);
      return;
    }
    if (tone==="done" && job.elapsed && !message.includes("秒")) message+=" · 总用时 "+Number(job.elapsed).toFixed(2)+" 秒";
    setBusy(kind,false,message,tone);
  }
  async function poll() {
    clearTimeout(timer);
    if (suspended || moving || cancellingMany || stopping.size) return;
    if (buffered) {
      const frame=buffered;
      buffered=null;
      applySnapshot(frame);
    }
    if (polling) { refresh=true; return; }
    const version=revision;
    const ref=head();
    if (!ref) return;
    // A healthy stream already carries all progress. Only fetch new output
    // or the receipt of a task that has left the queue.
    if (pushed && !failures && ref.number && live[0]?.id===ref.id &&
        (live[0].external || live[0].completed<=ref.delivered)) return;
    polling=true;
    ref.collecting=true;
    let delay=850;
    try {
      const response=await studioRequest("/api/tasks/"+ref.id+"?after="+ref.delivered+(pushed ? "&watch=1" : "&queue=1"),{
        headers:window.studioResults?.headers(),cache:"no-store",signal:window.AbortSignal?.timeout?.(8000)
      });
      if (version!==revision || refs.get(ref.id)!==ref) return;
      if (response.status===404 && (Date.now()-ref.start>6000 || failures>=5)) {
        live=live.filter(t=>t.id!==ref.id);
        finish(ref,{phase:"expired"});
        failures=0;
        delay=0;
        return;
      }
      if (!response.ok) throw Error("连接中断");
      const job=await response.json();
      if (version!==revision || refs.get(ref.id)!==ref) return;
      failures=0;
      const terminal=["done","error","cancelled"].includes(job.phase);
      if (!pushed && job.queue) syncQueue(job.queue);
      else if (!pushed && !state.taskQueueEvents) syncQueue(terminal ? [] : [{...job,id:ref.id,kind:ref.kind}]);
      for (const result of job.results) {
        receiveGeneration(ref.kind,result,ref.payload,job.total,ref.delivered+1,ref.accept);
        ref.delivered++;
      }
      if (job.external) ref.delivered=job.completed;
      if (terminal) {
        finish(ref,job);
        delay=0;
      } else if (head()!==ref) delay=0;
      else if (job.cancel_mode==="all") delay=180;
    } catch (err) {
      if (version!==revision || !refs.has(ref.id)) return;
      delay=Math.min(4000,1000*++failures);
      if (!live.length && failures===1) announce("连接中断，正在核对提交状态");
    } finally {
      polling=false;
      ref.collecting=false;
      render();
      if (!suspended && refs.size && (refresh || !pushed || failures || !delay || !ref.number))
        timer=setTimeout(poll,refresh ? 0 : delay);
      refresh=false;
    }
  }
  async function add(kind,payload,accept,requestId) {
    const id=requestId || crypto.randomUUID().replaceAll("-","");
    if (refs.has(id)) throw Error("任务编号已存在，请先核对队列");
    const ref=remember({kind,id});
    Object.assign(ref,{payload,accept,sending:true});
    persist();
    clearGenerationNotice();
    for (const status of [els.generationStatus,els.randomStatus]) {
      status.replaceChildren();
      status.className="generation-status hidden";
    }
    let confirmed;
    try {
      confirmed=await taskIO.submit(id,kind,payload);
    } catch (err) {
      refs.delete(id);
      persist();
      throw err;
    }
    ref.sending=false;
    // The acknowledgement and queue event travel over different connections.
    // Give the stream a chance to catch up before checking this ID once.
    if (pushed && confirmed && !ref.number) {
      clearTimeout(timer);
      timer=setTimeout(poll,400);
    } else if (!requestId) return poll();
    else poll();
    if (requestId) return {task_id:id,kind,count:payload.count,submit:payload.submit_to_comfyui,confirmed};
  }
  function resume(running,previous) {
    try {
      const restored=JSON.parse(window.sessionStorage.getItem(key));
      if (Array.isArray(restored)) for (const item of restored) remember(item);
    } catch {}
    for (const item of previous) remember(item);
    syncQueue(running,true);
    if (!refs.size) return;
    render();
    poll();
  }
  function watch(kind,id,elapsed) {
    remember({kind,id,start:Date.now()-elapsed*1000});
    persist();
    poll();
  }
  function edited({parameters,...job}) {
    // A save updates the same queue slot. Never replay submission callbacks
    // that might otherwise replace the prompt in the main creation panel.
    const ref=refs.get(job.id), target=live.find(t=>t.id===job.id);
    if (ref && target) {
      revision++;
      delete ref.accept;
      delete ref.preview;
      ref.payload=parameters;
      ref.editId=job.edit_id;
      if (target.phase==="pending") Object.assign(target,job);
      else target.edit_id=job.edit_id;
      render();
    }
    poll();
  }
  return {add,resume,watch,placeStop,edited,event,offline,busy:()=>refs.size>0};
})();
