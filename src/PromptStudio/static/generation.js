function configureGeneration(data) {
  window.studioResults?.start(data.result_feed);
  generationRules.configure(data.generation_limits);
  state.taskTracking = Boolean(data.task_tracking);
  state.taskCancellation = Boolean(data.task_cancellation);
  state.taskQueue = Boolean(data.task_queue && state.taskTracking);
  state.taskQueueEvents = Boolean(data.task_queue_events && state.taskQueue);
  state.taskQueuePrompts = Boolean(data.task_queue_prompts);
  state.taskQueuePreviewEdit = Boolean(data.task_queue_preview_edit);
  state.taskQueueMove = Boolean(data.task_queue_move);
  state.taskQueueCancelMany = Boolean(data.task_queue_cancel_many);
  state.manualLimit = state.taskTracking ? Number(data.manual_count_limit || 1) : 1;
  els.manualCount.max = String(state.manualLimit);
  updateActionLabels();
  state.workflows = data.workflows || (data.workflow ? [data.workflow] : []);
  state.negativeDefaults = data.negative_defaults || {};
  state.activeWorkflowId = data.workflow?.id || state.workflows[0]?.id || "";
  state.imageSize = data.image_size || state.imageSize;
  state.sampling = data.sampling || state.sampling;
  state.defaultPrefix = data.default_prefix;
  els.rawPrefixInput.value = state.defaultPrefix;
  renderWorkflowOptions();
  applyWorkflowDefaults(workflowById(state.activeWorkflowId), true);
  const comfy = data.comfyui || {};
  els.comfyStatus.textContent = comfy.ok ? "ComfyUI 在线" : "ComfyUI 离线";
  els.comfyStatus.className = `status-pill ${comfy.ok ? "ok" : "bad"}`;
}

function currentWorkflowId(){
  const choice=els.workflowSelect.value || state.activeWorkflowId;
  return choice || state.workflows.at(0)?.id || "";
}

function workflowById(id){
  const list=state.workflows;
  for (const option of list) {
    if (option.id===id) return option;
  }
  return list.at(0) ?? null;
}

function renderWorkflowOptions(){
  const select=els.workflowSelect;
  const choices=state.workflows.map(({id,label})=>{
    const option=document.createElement("option");
    option.value=id;
    option.textContent=label || id;
    return option;
  });
  select.replaceChildren(...choices);
  select.disabled=choices.length<2;
  if (state.activeWorkflowId) select.value=state.activeWorkflowId;
}

function applyWorkflowDefaults(workflow,updateInputs=true){
  const config=workflow?.defaults ?? {};
  const width=Number(config.width || state.imageSize.width || 1024);
  const height=Number(config.height || state.imageSize.height || 1536);
  const steps=Number(config.steps || state.sampling.steps || 10);
  const cfg=Number(config.cfg ?? state.sampling.cfg ?? 1);
  Object.assign(state,{imageSize:{width,height},sampling:{steps,cfg}});
  if (!updateInputs) return;
  for (const [control,value] of [[els.imageWidthInput,width || 1024],[els.imageHeightInput,height || 1536],
      [els.stepsInput,steps || 10],[els.cfgInput,cfg]]) control.value=String(value);
  localControls.setMode(workflow?.id);
  refreshNegativeDefault();
}

function currentImageSize() {
  const width = Number(els.imageWidthInput.value || state.imageSize.width || 1024);
  const height = Number(els.imageHeightInput.value || state.imageSize.height || 1536);
  return {
    image_width: clampDimension(width),
    image_height: clampDimension(height,"image_height"),
  };
}

function clampDimension(value,key="image_width") {
  return generationRules.clamp(key,value,1024);
}

function currentSampling() {
  const steps = Number(els.stepsInput.value || state.sampling.steps || 10);
  const cfg = Number(els.cfgInput.value || (state.sampling.cfg ?? 1));
  return {
    steps: clampSteps(steps),
    cfg: clampCfg(cfg),
  };
}

function clampSteps(value) { return generationRules.clamp("steps",value,10); }
function clampCfg(value) { return generationRules.clamp("cfg",value,1); }

function generationSettings() {
  return {mix:randomMixer.settings(),workflow:currentWorkflowId(), local:localControls.snapshot(),
    width:els.imageWidthInput.value, height:els.imageHeightInput.value,
    steps:els.stepsInput.value, cfg:els.cfgInput.value,
    count:els.manualCount.value, randomCount:els.batchCountInput.value, randomSubmit:els.randomSubmitComfyInput.checked,
    open:byId("settings").open!==false};
}

function applyGenerationSettings(settings) {
  const option=state.workflows.find(item=>item.id===settings?.workflow);
  if (!option || !Array.isArray(settings.local?.stack)) throw Error("工作流不存在或设置记录不完整");
  checkedLoras(settings.local.stack);
  state.activeWorkflowId=els.workflowSelect.value=option.id;
  applyWorkflowDefaults(option,false);
  els.imageWidthInput.value=String(clampDimension(Number(settings.width) || state.imageSize.width));
  els.imageHeightInput.value=String(clampDimension(Number(settings.height) || state.imageSize.height,"image_height"));
  els.stepsInput.value=String(clampSteps(Number(settings.steps) || state.sampling.steps));
  els.cfgInput.value=String(clampCfg(settings.cfg==="" ? state.sampling.cfg : Number(settings.cfg)));
  els.manualCount.value=String(Math.min(state.manualLimit,Math.max(1,Math.trunc(settings.count) || 1)));
  els.batchCountInput.value=String(Math.max(1,Math.trunc(settings.randomCount) || 1));
  if (typeof settings.randomSubmit==="boolean") els.randomSubmitComfyInput.checked=settings.randomSubmit;
  randomMixer.restore(settings.mix);
  byId("settings").open=settings.open!==false;
  localControls.restore({...settings.local,mode:option.id});
  refreshNegativeDefault();
  updateActionLabels();
}

// The preview, manual editor and random planner all use the same workflow
// and negative override. Omitting the override preserves the workflow default.
function promptOptions() {
  const negative = outfitPanel.active
    ? outfitPanel.negative(byId("randomActions").hidden ? state.promptSource : randomMixer.sourceText())
    : negativeInput.value;
  return {
    ...(negativeInput.dataset.custom==="true" || negative!==negativeInput.value ? {negative_prompt:negative} : {}),
    workflow_id:currentWorkflowId(),
  };
}

function generationInputs() {
  return {...currentImageSize(),...currentSampling()};
}

async function manualRequest(count,settings) {
  const selectedTags = promptOrder([...state.selected.values()]);
  const {checked:useLlm}=els.useLlmInput;
  const {checked:submitToComfy}=els.submitComfyInput;
  const {value:rawPrefix}=els.rawPrefixInput, {value:extraDirection}=els.extraDirectionInput;
  const requestSignature=promptInputSignature(selectedTags,rawPrefix,extraDirection);
  let finalPrompt = els.finalPromptInput.value;
  let promptMode = useLlm ? "llm" : "raw";

  if (useLlm) {
    const prepared = await api("/api/prepare-prompt", {
      method: "POST",
      body: JSON.stringify({
        tags: selectedTags,
        extra_direction: extraDirection,
        use_llm: true,
        raw_prefix: rawPrefix,
        ...settings,
      }),
    });
    finalPrompt = prepared.final_prompt;
    promptMode = prepared.mode || "llm";
    state.promptSource=finalPrompt;
    displayEffectivePrompt();
    finalPrompt=els.finalPromptInput.value;
    markFinalPromptCurrent(selectedTags,true,rawPrefix,extraDirection);
    syncTooltipWords();
    // The editor may have moved on while the preparation request was pending.
    const stillCurrent=promptInputSignature()===requestSignature;
    if (!stillCurrent) updatePromptFromState();
    if (!state.taskQueue) setBusy("generate", true, submitToComfy ? "生成中" : "保存中");
  }

  const payload = {
    count,
    tags: selectedTags,
    extra_direction: extraDirection,
    use_llm: false,
    raw_prefix: rawPrefix,
    final_prompt: finalPrompt,
    ...(state.promptSource!==finalPrompt ? {positive_source:state.promptSource} : {}),
    prompt_prepared: useLlm,
    prompt_mode: promptMode,
    submit_to_comfyui: submitToComfy,
    ...settings,
  };
  const accept = result => {
    if (requestSignature===promptInputSignature() && state.promptSource===finalPrompt && els.finalPromptInput.value===finalPrompt &&
        typeof result.final_prompt==="string") {
      state.promptSource=result.final_prompt;
      displayEffectivePrompt();
      markFinalPromptCurrent(selectedTags, true, rawPrefix, extraDirection);
      syncTooltipWords();
    }
  };
  return {payload,accept};
}

function receiveGeneration(kind,result,request,total,position,accept) {
  const random=kind==="random";
  const label=random ? "随机生成" : "手动生成";
  const run=workRecord(result,request || {});
  if (!random) accept?.(run);
  if (run.saved?.reused) {
    // A cached work may be new to this tab. appendResult deduplicates by gallery ID.
    if (run.studio_seq) appendResult(run,label);
    window.studioResults?.received(run);
    announce("已复用图库中的相同图片");
    return run;
  }
  appendResult(run,random || total>1 ? label+" · "+(result.index || position) : label);
  window.studioResults?.received(run);
  if (!result.error) workChanges.emit("saved");
  return run;
}

function releaseGeneration(button) {
  button.disabled=false;
  button.classList.remove("loading");
  updateActionLabels();
}

function runGenerate() { return runGeneration("generate"); }
function runRandom() { return runGeneration("random"); }

async function runGeneration(kind,requestId) {
  const random=kind==="random";
  const button=random ? els.runRandomBtn : els.generateBtn;
  if (button.disabled || state.submitting) {
    if (requestId) throw Error("当前操作尚未完成，请稍后再提交");
    return;
  }
  const field=random ? els.batchCountInput : els.manualCount;
  const count=random ? Number(field.value) : manualRunCount();
  if (!Number.isSafeInteger(count) || count<1 || (!random && count>state.manualLimit)) {
    if (requestId) throw Error("生成张数无效");
    announce(random ? "生成张数请填写正整数" : "生成张数请填写 1 到 "+state.manualLimit+" 的整数");
    field.focus();
    return;
  }
  const submit=random ? els.randomSubmitComfyInput.checked : els.submitComfyInput.checked;
  const action=submit ? "生成中" : "保存中";
  const queue=state.taskTracking && state.taskQueue;
  let tracking=false;
  try {
    if (!random) updatePromptFromState();
    // Validate and detach the stack before consuming an edited random preview
    // or yielding to another UI event.
    const settings={...generationInputs(),...localControls.payload()};
    const options=promptOptions();
    if (queue) {
      state.submitting=kind;
      updateActionLabels();
    } else setBusy(kind,true,!random && els.useLlmInput.checked ? "准备中" : action);
    const {payload,accept}=random
      ? {payload:{count,use_llm:els.randomUseLlmInput.checked,submit_to_comfyui:submit,
          ...settings,...randomMixer.take(options)}}
      : await manualRequest(count,{...settings,...options});

    if (queue) return await studioQueue.add(kind,payload,accept,requestId);
    if (state.taskTracking && (submit || (random && state.taskCancellation))) {
      const task=studioTasks.run(kind,payload,accept);
      tracking=true;
      return await task;
    }
    // Compatibility with servers that predate resumable generation tasks.
    const post={method:"POST",body:JSON.stringify(payload)};
    let received=0, last;
    const receive=result=>{
      last=receiveGeneration(kind,result,payload,count,++received,accept);
      if (random && count>1) setBusy(kind,true,action,"",undefined,"已完成 "+received+" / "+count+" 张");
    };
    if (random) {
      await streamApi("/api/random-batch-stream",post,event=>{
        if (event.type==="result") receive(event.result);
      });
    } else receive(await api("/api/generate",post));
    const done=random ? (submit ? "随机生成完成，共 "+received+" 张" : "已保存 "+received+" 份工作流") :
      last.comfyui.submitted ? "生成完成"+timingLabel(last.comfyui.timing) : "已保存工作流，未提交到 ComfyUI";
    setBusy(kind,false,done,"done");
  } catch (error) {
    reportGenerationIssue(kind,error.message);
    if (requestId) throw error;
  } finally {
    if (queue) state.submitting=null;
    if (!tracking) releaseGeneration(button);
  }
}

function clockLabel(seconds) {
  const pad=n=>String(Math.floor(n)).padStart(2,"0");
  return (seconds>=3600 ? pad(seconds/3600)+":" : "")+pad(seconds/60%60)+":"+pad(seconds%60);
}
const runClocks = new Map();
// One transient status for both modes. A missing replay is not a failed render.
let latestIssue=null, noticeStatus, noticeTimer;
function reportGenerationIssue(kind,detail,{number,expired=false}={}) {
  const title=expired ? "任务记录已过期，请查看图库" : (number ? "任务 #"+number+" " : "")+"生成失败";
  latestIssue={time:new Date().toISOString(),level:expired ? "info" : "error",message:title,
    details:{error:expired ? "无法再查询原任务，请在生成图库核对结果。未重复提交。" : detail || "生成失败"}};
  setBusy(kind,false,title,expired ? "expired" : "error");
}
function clearGenerationNotice(replacing=null) {
  clearTimeout(noticeTimer);
  if (noticeStatus && noticeStatus!==replacing) {
    noticeStatus.replaceChildren();
    noticeStatus.className="generation-status hidden";
  }
  noticeStatus=null;
}
function setBusy(kind, busy, message, tone = "", elapsed, detail = "") {
  const status = kind === "random" ? els.randomStatus : els.generationStatus;
  // Keep identical replay notices stable, including for screen readers.
  clearGenerationNotice(status);
  const button = kind === "random" ? els.runRandomBtn : els.generateBtn;
  const transient=!busy && ["error","expired","cancelled"].includes(tone);
  const clock=runClocks.get(kind);
  if (clock && Number.isFinite(elapsed)) clock.started=performance.now()-elapsed*1000;
  if (!busy && clock) {
    clearInterval(clock.timer);
    runClocks.delete(kind);
    if (!transient && (kind==="random" || !message.includes("秒"))) {
      message+=" · 总用时 "+((performance.now()-clock.started)/1000).toFixed(2)+" 秒";
    }
  }
  const line = busy ? detail : message;
  if (status.textContent!==line || status.firstElementChild) status.textContent=line;
  status.className = `generation-status ${line ? tone : "hidden"}`.trim();
  if (transient) {
    noticeStatus=status;
    noticeTimer=setTimeout(clearGenerationNotice,5000);
  } else if (!busy && els.resultsArea.firstElementChild) {
    const jump=document.createElement("button");
    jump.type="button";
    jump.className="result-jump";
    jump.textContent="查看结果 ↓";
    jump.onclick=()=>{
      byId("recent").open=true;
      els.resultsArea.firstElementChild.scrollIntoView({block:"nearest"});
    };
    status.append(jump);
  }
  if (busy) {
    button.disabled = true;
    updateActionLabels();
    button.classList.add("loading");
    const entry=clock || {started:performance.now()-(elapsed || 0)*1000};
    entry.action=message;
    if (!clock) {
      const label=button.querySelector("span");
      entry.tick=()=>{label.textContent=entry.action+" "+clockLabel((performance.now()-entry.started)/1000);};
      entry.timer=setInterval(entry.tick,250);
      runClocks.set(kind,entry);
    }
    entry.tick();
  }
}

function manualRunCount() {
  return els.submitComfyInput.checked && state.manualLimit>1 ? Number(els.manualCount.value) : 1;
}

function generationButtonText(count) {
  return Number.isSafeInteger(count) && count>1 ? "生成 "+count+" 张" : "生成图片";
}

function updateActionLabels() {
  const busy=state.taskQueue && studioQueue.busy();
  if (state.taskQueue && state.taskTracking) {
    els.generateBtn.disabled=els.runRandomBtn.disabled=!!state.submitting;
    for (const [kind,button] of [["generate",els.generateBtn],["random",els.runRandomBtn]]) {
      if (state.submitting===kind) button.querySelector("span").textContent="提交中";
    }
  }
  const count = manualRunCount();
  byId("manualCount").hidden = !els.submitComfyInput.checked || !(state.manualLimit>1);
  els.manualCount.disabled = els.generateBtn.disabled;
  byId("lessRuns").disabled = els.generateBtn.disabled || count<=1;
  byId("moreRuns").disabled = els.generateBtn.disabled || count>=state.manualLimit;
  const images=Number(els.batchCountInput.value);
  els.batchCountInput.disabled=els.runRandomBtn.disabled;
  byId("lessImages").disabled=els.runRandomBtn.disabled || images<=1;
  byId("moreImages").disabled=els.runRandomBtn.disabled || images>=Number.MAX_SAFE_INTEGER;
  byId("fixedRepeatHint").hidden = !(count>1);
  if (!els.generateBtn.disabled) els.generateBtn.querySelector("span").textContent =
    busy ? (els.submitComfyInput.checked ? "加入队列" : "排队保存") :
      els.submitComfyInput.checked ? generationButtonText(count) : "保存工作流";
  if (!els.runRandomBtn.disabled) els.runRandomBtn.querySelector("span").textContent =
    busy ? (els.randomSubmitComfyInput.checked ? "加入队列" : "排队保存") :
      els.randomSubmitComfyInput.checked ? generationButtonText(images) : "批量保存工作流";
}
for (const field of [els.manualCount,els.batchCountInput]) bindCountStepper(field,updateActionLabels);
els.submitComfyInput.onchange = els.randomSubmitComfyInput.onchange = updateActionLabels;
updateActionLabels();

// A reload keeps only a per-tab pointer, never the prompt, workflow or image.
// GET can replay results from the beginning without re-submitting work.
const studioTasks = (() => {
  const key = kind => "anima.editor.task.v1."+kind;
  const path = id => "/api/tasks/"+id;
  const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
  const active = new Set();

  function read(kind) {
    try {
      const ref = JSON.parse(window.sessionStorage.getItem(key(kind)));
      if (ref && /^[a-f0-9]{32}$/.test(ref.id) && Number.isFinite(ref.start)) return ref;
    } catch {}
  }

  // Controls belong to this one ID, including when the tab is reattached.
  function stopControls(kind, id, job) {
    const random=kind==="random", batch=job.total>1;
    const trigger=random ? els.runRandomBtn : els.generateBtn;
    const status=random ? els.randomStatus : els.generationStatus;
    const stop=document.createElement("button"), remaining=document.createElement("button");
    stop.type=remaining.type="button";
    stop.className="stop-task";
    stop.innerHTML=studioIcon("stop");
    const stopLabel=job.saving_only ? "停止保存后续工作流" : batch ? "取消整批" : "取消任务";
    stop.setAttribute("aria-label",stopLabel);
    stop.title=batch && !job.saving_only ? "取消整批，保留已完成的图片" : stopLabel;
    remaining.className="stop-remaining";
    remaining.innerHTML=studioIcon("stop");
    remaining.title="本张后停止，取消本批剩余图片";
    remaining.setAttribute("aria-label",remaining.title);
    trigger.after(stop);
    if (batch && !job.saving_only) status.after(remaining);
    let mode=null, requesting=false, closed=false;
    function update(current) {
      // A poll already in flight when the button was clicked may be stale.
      if (current.cancel_mode && mode!=="all") mode=current.cancel_mode;
      stop.disabled=requesting || mode==="all";
      remaining.disabled=requesting;
      remaining.hidden=!!mode || job.completed>=job.total-1;
      return mode;
    }
    async function cancel(scope) {
      if (closed || requesting || mode==="all" || scope===mode) return;
      requesting=true;
      update(job);
      try {
        const result=await taskIO.cancel(id,scope);
        if (closed) return;
        update(result);
        if (mode) setBusy(kind,true,mode==="all" ? "取消中" : "等待本张完成","",undefined,status.textContent);
      } catch (err) {
        if (!closed) announce("未确认取消，请重试 · "+err.message);
      } finally {
        requesting=false;
        if (!closed) update(job);
      }
    }
    stop.onclick=()=>cancel("all");
    remaining.onclick=()=>cancel("remaining");
    return {
      sync(current) { job=current; return update(current); },
      close() { closed=true; stop.remove(); remaining.remove(); }
    };
  }

  async function follow(kind, ref, payload, onManual) {
    if (active.has(kind)) return;
    active.add(kind);
    const random = kind==="random";
    const button = random ? els.runRandomBtn : els.generateBtn;
    let delivered = 0, failures = 0, finished = false, controls;
    const age = () => Math.max(0,(Date.now()-ref.start)/1000);
    setBusy(kind,true,payload ? "提交中" : "恢复中","",age());
    try {
      try { window.sessionStorage.setItem(key(kind),JSON.stringify(ref)); }
      catch { announce("浏览器存储不可用，刷新后将从 Studio 查询运行中的任务"); }
      if (payload) {
        try { await taskIO.submit(ref.id,kind,payload); }
        catch (err) { finished=true; throw err; }
      }
      for (;;) {
        let job;
        try {
          const response=await studioRequest(path(ref.id)+"?after="+delivered,{
            cache:"no-store",signal:window.AbortSignal?.timeout?.(8000)
          });
          if (response.status===404 && (age()>6 || failures>=5)) {
            finished=true;
            reportGenerationIssue(kind,null,{expired:true,number:ref.number});
            return;
          }
          if (!response.ok) throw Error("连接中断");
          job=await response.json();
          failures=0;
        } catch(err) {
          setBusy(kind,true,"重连中");
          await wait(Math.min(4000,1000*++failures));
          continue;
        }
        const terminal=["done","error","cancelled"].includes(job.phase);
        if (!terminal && !controls && "cancel_mode" in job) controls=stopControls(kind,ref.id,job);
        const mode=controls?.sync(job);
        const phase=taskIO.phase(job,mode);
        const amount=random ? els.batchCountInput : els.manualCount;
        if (!payload && !ref.watching && job.total>0 && amount.value!==String(job.total)) {
          amount.value=String(job.total);
          updateActionLabels();
        }
        // Node progress can stay at its maximum until the workflow returns.
        // Only accepted queue entries and completed outputs count towards a batch.
        const unit=job.saving_only ? " 份工作流" : " 张";
        const detail = job.total>1
          ? (job.phase==="submitting" ? "已入队 "+job.step : "已完成 "+job.completed)+" / "+job.total+unit
          : "";
        setBusy(kind,true,phase || "接收中","",job.elapsed,detail);
        for (const result of job.results) {
          receiveGeneration(kind,result,payload,job.total,++delivered,onManual);
        }
        if (terminal) {
          finished=true;
          if (job.phase==="error") {
            reportGenerationIssue(kind,job.error,{number:job.number});
            return;
          }
          if (job.phase==="cancelled") {
            const label=job.cancel_mode==="remaining" ? "已停止后续任务" : job.total>1 ? "已取消整批" : "任务已取消";
            setBusy(kind,false,label+(job.total>1 ? " · 已保留 "+delivered+" / "+job.total+unit : ""),"cancelled");
            return;
          }
          const done=taskIO.done(kind,job,delivered);
          setBusy(kind,false,done,"done");
          return;
        }
        await wait(mode==="all" ? 200 : 1000);
      }
    } catch(err) {
      reportGenerationIssue(kind,err.message);
    } finally {
      controls?.close();
      if (finished && read(kind)?.id===ref.id) {
        try { window.sessionStorage.removeItem(key(kind)); } catch {}
      }
      active.delete(kind);
      releaseGeneration(button);
    }
  }

  function run(kind,payload,onManual) {
    const old=read(kind);
    if (old) return follow(kind,old);
    return follow(kind,{id:crypto.randomUUID().replaceAll("-",""),start:Date.now()},payload,onManual);
  }

  function resume(running=[]) {
    if (state.taskQueue) {
      const previous=["generate","random"].flatMap(kind=>{
        const ref=read(kind);
        return ref ? [{...ref,kind}] : [];
      });
      studioQueue.resume(running,previous);
      for (const ref of previous) {
        try { window.sessionStorage.removeItem(key(ref.kind)); } catch {}
      }
      return;
    }
    // Prefer this tab's ID. If it never got one (legacy page or missing
    // storage), follow the newest in-flight Studio job of the same kind.
    const entries=["generate","random"].map(kind=>{
      const own=read(kind);
      const candidates=running.filter(task=>task.kind===kind);
      const item=candidates.find(task=>task.id===own?.id) || candidates.at(-1);
      return [kind,item ? {id:item.id,start:Date.now()-item.elapsed*1000,watching:own?.id===item.id && own.watching} : own];
    }).filter(([,ref])=>ref);
    if (!entries.length) return;
    if (entries.length===1) setMode(entries[0][0]==="random" ? "random" : "selected");
    for (const [kind,ref] of entries) follow(kind,ref);
  }

  // Attach the existing progress UI to a server-verified ID. No payload is
  // passed to follow(), so this route can never submit or resubmit a task.
  function watch(kind,id,elapsed) {
    if (!state.taskTracking || !["generate","random"].includes(kind) || !/^[a-f0-9]{32}$/.test(id)) {
      throw Error("无法跟踪此任务");
    }
    if (state.taskQueue) return studioQueue.watch(kind,id,elapsed);
    const own = read(kind);
    if (own && own.id!==id || active.has(kind) && !own) throw Error("此页面正在跟踪其他任务");
    setMode(kind==="random" ? "random" : "selected");
    if (!active.has(kind)) follow(kind,{id,start:Date.now()-elapsed*1000,watching:true});
  }

  return {run,resume,watch};
})();

async function openLogs(){
  const data=await api("/api/logs",{method:"GET"});
  // Client-side errors and expired references may have no server log entry.
  if (latestIssue && !data.items.some(item=>item.details?.error===latestIssue.details.error)) {
    data.items.unshift(latestIssue);
  }
  els.logItems.innerHTML = "";
  if (window.studioResults?.scope) window.studioResults.monitor(els.logItems);
  for (const item of data.items) {
    const div=Object.assign(document.createElement("div"),{className:"log-item "+item.level});
    div.innerHTML=`
      <strong>${escapeHtml((item.message==="ComfyUI generation finished." ? "生成完成" : item.message)+timingLabel(item.details?.timing))}</strong>
      <pre>${escapeHtml(formatDateTime(item.time) + "\n" + JSON.stringify(item.details || {}, null, 2))}</pre>
    `;
    els.logItems.appendChild(div);
  }
  if (!els.logDialog.open) els.logDialog.showModal();
}

els.workflowSelect.addEventListener("change",({target})=>{
  const workflow=workflowById(target.value);
  state.activeWorkflowId=target.value;
  applyWorkflowDefaults(workflow);
  r18Library.sync();
});

for (const [button,run] of [[els.generateBtn,runGenerate],[els.runRandomBtn,runRandom]]) {
  button.addEventListener("click",run);
}

els.closeLogBtn.addEventListener("click",()=>els.logDialog.close());
els.runLogBtn.addEventListener("click",()=>openLogs());

async function useLocalLora(name) {
  if (!state.workflows.some(w => w.id === "custom")) throw Error("未找到多 LoRA 工作流");
  // Preserve the current seed, size, sampling and hand-edited prompt.
  await localControls.enable(name);
  state.activeWorkflowId = "custom";
  els.workflowSelect.value = "custom";
  refreshNegativeDefault();
  byId("settings").open = true;
  if (!narrowScreen.matches) setPanel(true);
  byId("loraPanel").scrollIntoView({block:"nearest"});
}

// Keep search keystrokes separate from the generation shortcut.
document.addEventListener("keydown",event=>{
  if (event.key!=="Enter" || !event.ctrlKey || event.altKey || event.metaKey ||
      event.isComposing || event.defaultPrevented || !state.workflows.length ||
      event.target.closest?.(".searchBox") ||
      els.workspace.matches(".gallery-mode, .browse-only") || document.querySelector("dialog[open]")) return;
  event.preventDefault();
  event.stopPropagation();
  const button=byId("manualActions").hidden ? els.runRandomBtn : els.generateBtn;
  if (!event.repeat && !button.disabled) button.click();
},true);
