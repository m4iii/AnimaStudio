"use strict";
// The server proposes a change. The live editor owns the draft and confirms what it applied.
const studioWorkspace = (() => {
  const history = [];
  const inputs = {image_width:"imageWidthInput", image_height:"imageHeightInput", steps:"stepsInput", cfg:"cfgInput"};
  const controlsById=Object.fromEntries([...Object.values(inputs),"seedValue","lockSeed","manualActions",
    "excludeMale","agentUndo","settings"].map(id=>[id,byId(id)]));
  const {seedValue,lockSeed,manualActions,excludeMale,agentUndo}=controlsById;

  function settings() {
    return {...generationInputs(),
      seed:lockSeed.checked ? seedValue.value.trim() : null};
  }

  function read() {
    const {negative_prompt, workflow_id} = promptOptions();
    const tags = [...state.selected.values()].map(tag => ({
      id:tag.id, type:tag.type || "tag", name:tag.name, name_zh:tag.name_zh || "",
      raw:tag.raw || tag.name, source_group:tag.source_group || ""
    }));
    return {
      ...(typeof studioOperations==="undefined" ? {} : studioOperations.describe()),
      tags, fixed:[...state.fixed], prefix:els.rawPrefixInput.value, extra:els.extraDirectionInput.value,
      prompt:els.finalPromptInput.value, edited:state.finalEdited, negative:negative_prompt ?? negativeInput.value,
      negative_custom:negative_prompt!==undefined, workflow:workflow_id,
      exclude_male:excludeMale.getAttribute("aria-pressed") === "true",
      mode:manualActions.hidden ? "random" : "selected",
      mix:randomMixer.describe(), batch_count:Number(els.batchCountInput.value) || null,
      submit_to_comfyui:Boolean(els.randomSubmitComfyInput.checked), random_extra:els.randomExtraInput.value,
      settings:settings(), loras:localControls.workspaceLoras(), can_watch_task:!!state.taskTracking,
    };
  }

  // Preserve the input strings too, including a temporarily empty numeric control.
  function controls() {
    const values = {seed:seedValue.value, locked:lockSeed.checked};
    for (const [key,id] of Object.entries(inputs)) values[key] = controlsById[id].value;
    return values;
  }

  // Compare the source fields, not the derived prompts or library DOM. In particular
  // moving between pages does not invalidate undo or recompute the random plan.
  function fingerprint() {
    return JSON.stringify([controls(),localControls.snapshot(),randomMixer.snapshot(),randomMixer.previewPrompt,
      els.batchCountInput.value,els.manualCount.value,els.randomExtraInput.value,els.randomSubmitComfyInput.checked,
      els.submitComfyInput.checked,els.rawPrefixInput.value,els.extraDirectionInput.value,els.finalPromptInput.value,
      state.promptSource,state.finalEdited,negativeInput.value,negativeInput.dataset.custom,
      excludeMale.getAttribute("aria-pressed"),manualActions.hidden,currentWorkflowId(),outfitPanel.snapshot(),
      [...state.fixed],Array.from(state.selected.values(),t=>[t.id,t.raw,t.name,t.name_zh])]);
  }

  function writeControls(values) {
    if ("exclude_male" in values) {
      const button = byId("excludeMale");
      if (button.disabled) throw Error("未读取到负向提示词，已保留原草稿");
      if ((button.getAttribute("aria-pressed") === "true") !== values.exclude_male) {
        r18Library.toggleMale();
      }
      byId("negativeEdit").open = true;
    }
    for (const [key,id] of Object.entries(inputs)) {
      if (key in values) controlsById[id].value = String(values[key]);
    }
    if ("seed" in values) {
      localControls.restoreSeed(values.seed ?? byId("seedValue").value, values.locked ?? values.seed !== null);
    }
  }

  function updateHistory(key) {
    // A later hand edit must never be lost by restoring an older Agent snapshot.
    if (history.length && history.at(-1).after !== key) history.length = 0;
    agentUndo.hidden = !history.length;
  }

  function writePanel(patch, mix, alreadyRendered=false) {
    if ("fixed" in patch) state.fixed=new Set(patch.fixed);
    if ("random_extra" in patch) {
      els.randomExtraInput.value=patch.random_extra;
      byId("randomExtraEdit").open=patch.extraOpen ?? Boolean(patch.random_extra);
    }
    if ("batch_count" in patch) els.batchCountInput.value=String(patch.batch_count);
    if ("submit_to_comfyui" in patch) els.randomSubmitComfyInput.checked=patch.submit_to_comfyui;
    randomMixer.restore(mix);
    if (!alreadyRendered) renderFixedTags();
    if ((patch.mode || "random")!==(manualActions.hidden ? "random" : "selected")) setMode(patch.mode || "random");
    updateActionLabels();
    studioDraft.schedule();
  }

  function restore(before) {
    if (before.editor) return studioOperations.restore(before.editor);
    if (!before.panelOnly) {
      restoreDraft(before.draft);
      writeControls(before.values);
    }
    if (before.panel) writePanel(before.panel,before.panel.mix);
    byId("settings").open = before.open;
  }

  function undo() {
    updateHistory(fingerprint());
    if (!history.length) throw Error("草稿已变化，没有可撤销的 Agent 操作");
    restore(history.pop().before);
    updateHistory(fingerprint());
    announce("已撤销上一步 Agent 操作");
  }

  function mergedDraft(before, command) {
    const drop = new Set(command.remove);
    const retained = before.tags.filter(t => !drop.has(t.id));
    const next = new Map(retained.map(t => [t.id,t]));
    const protectedWords = promptTokens([before.prefix,...tagPromptValues(retained),before.extra].join(","));
    let final = before.final;
    if (before.edited) {
      // Remove only complete, unweighted tokens that no retained chip or field needs.
      const removed = promptTokens(tagPromptValues(before.tags.filter(t => drop.has(t.id))).join(","));
      if (removed.size) {
        final = filterPrompt(final,key => {
          return !removed.has(key) || protectedWords.has(key);
        });
      }
    }
    const words = before.edited ? promptTokens(final) : new Set(protectedWords);
    const independent = selectedPromptWords(retained, before.edited ? final : "");
    for (const key of promptTokens([before.prefix,before.extra].join(","))) independent.add(key);
    for (const item of command.add) {
      if (next.has(item.id)) continue;
      const tag = materialSelection(item);
      if (tag.type === "tag") {
        const key = promptWordKey(tag.raw);
        if (independent.has(key)) continue;
        independent.add(key);
      }
      next.set(tag.id,tag);
      for (const part of promptParts(tag.raw)) {
        const key = promptWordKey(part);
        if (before.edited && key && !words.has(key)) final = changePromptText(final,part.trim(),true);
        words.add(key);
      }
    }
    return {...before, tags:[...next.values()], final:before.edited ? final : null, mode:"selected"};
  }

  function apply(command) {
    if (command.action === "undo") return undo();
    if (command.action === "watch_task") {
      studioTasks.watch(command.kind,command.task_id,command.elapsed);
      if (!picking && !changingWorks && !document.querySelector("dialog[open]")) {
        if (document.body.classList.contains("gallery-active")) setGalleryMode(false);
        if (els.workspace.classList.contains("browse-only")) setPanel(true);
      }
      return;
    }
    const start = fingerprint();
    updateHistory(start);
    const configure=command.action==="configure";
    const next=configure ? randomMixer.prepare(command.patch) : null;
    const before = {draft:captureDraft(), values:controls(), open:byId("settings").open};
    if (configure) {
      before.panelOnly=!Object.keys(command.settings).length;
      before.panel={fixed:before.draft.fixed, mode:before.draft.mode, mix:randomMixer.snapshot(),
        batch_count:els.batchCountInput.value,submit_to_comfyui:els.randomSubmitComfyInput.checked,
        random_extra:els.randomExtraInput.value,extraOpen:byId("randomExtraEdit").open};
    }
    const targetsNegative = "exclude_male" in command.settings;
    const hasSettings = Object.keys(command.settings).some(key=>key!=="exclude_male");
    try {
      if (!configure && command.action !== "settings") restoreDraft(mergedDraft(before.draft,command));
      writeControls(command.settings);
      if (configure) writePanel(command.patch,next);
      if (hasSettings) byId("settings").open = true;
      const after = fingerprint();
      if (after !== start) {
        history.push({before,after});
        if (history.length > 12) history.shift();
      }
      updateHistory(after);
      const overlay = picking || changingWorks || document.querySelector("dialog[open]");
      if (!overlay) {
        if (document.body.classList.contains("gallery-active")) setGalleryMode(false);
        if (els.workspace.classList.contains("browse-only")) setPanel(true);
        if (command.action === "settings") byId(targetsNegative ? "negativeEdit" : "settings").scrollIntoView?.({block:"nearest"});
        else if (configure && command.patch.mode!=="selected") {
          const section=command.patch.mix ? "mixSwitches" : "random_extra" in command.patch ? "randomExtraEdit" : "fixedTagsList";
          byId(section).scrollIntoView?.({block:"nearest"});
        } else els.selectedChips.scrollTop = 0;
      }
      const changes = [configure ? "搭配设置" : command.action !== "settings" && "标签",targetsNegative && "负向提示词",hasSettings && "生成设置"]
        .filter(Boolean).join("、");
      announce(after === start ? "工作区已有这些内容" : "Agent 已更新" + changes + (overlay ? "，回到工作区即可查看" : ""));
    } catch (error) {
      restore(before);
      updateHistory(fingerprint());
      throw error;
    }
  }

  const base = "/api/agent/";
  let client, stream, revision, lastSent, lastState, lastMeta, ack, lastAck;
  let sending = false, focused = false, paused = false, dirty = false;
  let timer, retry, watch, failures = 0;

  function schedule(delay = 100) {
    if (paused || retry) return;
    clearTimeout(timer);
    timer = setTimeout(sync,delay);
  }

  function reconnect() {
    stream?.close();
    stream = null;
    if (state.taskQueueEvents) studioQueue.offline();
    if (paused || retry) return;
    retry = setTimeout(() => {
      retry = null;
      focused = document.hasFocus?.() || false;
      sync();
    },Math.min(1000 * 2 ** failures++, 15000));
  }

  let inFlight=false, waitingEvent=null;
  async function receive(event) {
    const command = JSON.parse(event.data);
    if (paused || inFlight) return;
    // The next SSE event may arrive before the HTTP response carrying our new revision.
    if (sending) { waitingEvent=event;return; }
    if (command.id === lastAck?.ack) {
      ack = lastAck;
    } else {
      let error = "", result;
      function current() {
        if (paused) throw Error("工作区已关闭");
        if (Date.now() >= command.expires * 1000) throw Error("操作已过期，请重新发送");
        if (revision !== command.revision || lastSent !== fingerprint()) {
          throw Error("工作区刚刚被修改，已保留手动编辑");
        }
      }
      inFlight=true;
      try {
        current();
        if (command.action==="operation") {
          const commit = change=>{
            // Synchronous commit after any slow lookups. A failed change has no undo entry.
            current();
            const before={editor:studioOperations.capture()};
            try {
              const value=randomMixer.transaction(()=>change({mergedDraft,writeControls,writePanel}));
              const after=fingerprint();
              if (after!==lastSent) {
                history.push({before,after});
                if (history.length>12) history.shift();
              }
              updateHistory(after);
              return value;
            } catch(error) {
              randomMixer.transaction(()=>restore(before));
              throw error;
            }
          };
          result=await studioOperations.run(command.operation,command.arguments,{current,commit});
        } else apply(command);
      } catch (err) {
        error = err.message;
        announce(error);
      } finally {
        inFlight=false;
      }
      ack = lastAck = {ack:command.id,error,result};
    }
    return sync();
  }

  function listen() {
    const push=state.taskQueueEvents && window.EventSource.prototype.addEventListener &&
      typeof studioQueue!=="undefined" && studioQueue.event;
    const events = stream = new window.EventSource(base + "events?client_id=" + client + (push ? "&queue=1" : ""));
    events.onopen = () => {
      if (stream!==events) return;
      failures = 0;
      window.studioResults?.pull();
    };
    if (push) for (const type of ["queue","queue-progress"]) {
      events.addEventListener(type,e=>{
        if (stream!==events) return;
        try {
          push(JSON.parse(e.data),type==="queue-progress");
        } catch {
          // An unreadable or out-of-sequence delta needs a new snapshot.
          reconnect();
        }
      });
    }
    events.addEventListener?.("results",e=>{
      if (stream===events) window.studioResults?.notice(Number(e.data));
    });
    events.addEventListener?.("queued",e=>{
      if (stream===events && /^[a-f0-9]{32}$/.test(e.data)) studioTasks.watch("generate",e.data,0);
    });
    events.onmessage = receive;
    events.onerror = () => {
      if (stream === events) reconnect();
    };
  }

  async function sync() {
    if (paused || retry || inFlight || !client) return;
    if (sending) { dirty = true; return; }
    const key = fingerprint();
    const meta=JSON.stringify([state.activeGroup,els.workspace.classList.contains("gallery-mode"),state.galleryTrash,state.galleryFavorites,state.taskTracking]);
    updateHistory(key);
    if (stream && key === lastSent && lastMeta===meta && !ack && !focused) return;
    const pending = ack, focus = focused;
    const snapshot={...read(),undo_depth:history.length};
    const payload={client_id:client,focused:focus,...pending};
    if (window.studioResults?.scope) payload.result_scope=window.studioResults.scope;
    if (stream && lastState) {
      payload.base_revision=revision;
      payload.delta={};
      for (const [name,value] of Object.entries(snapshot)) {
        const old=lastState[name];
        if (value!==old && (typeof value!=="object" || JSON.stringify(value)!==JSON.stringify(old))) {
          payload.delta[name]=value;
        }
      }
    } else payload.state=snapshot;
    sending = true;
    focused = false;
    try {
      const response = await studioRequest(base + "sync", {
        method:"POST", headers:{"Content-Type":"application/json"},
        signal:window.AbortSignal?.timeout?.(8000),
        body:JSON.stringify(payload)
      });
      if (!response.ok) throw Error("工作区同步失败 (" + response.status + ")");
      const responseData=await response.json();
      revision = responseData.revision;
      lastState=responseData.delta ? snapshot : null;
      lastSent = key;
      lastMeta = meta;
      if (ack === pending) ack = null;
      if (!paused && !stream) listen();
    } catch {
      reconnect();
    } finally {
      sending = false;
      if (waitingEvent) {
        const next=waitingEvent;
        waitingEvent=null;
        if (!retry && !paused) void receive(next);
      }
      if (dirty) { dirty = false; schedule(0); }
    }
  }

  function start() {
    if (client || !window.EventSource) return;
    client = crypto.randomUUID().replaceAll("-","");
    focused = document.hasFocus?.() ?? true;
    byId("agentUndo").onclick = () => {
      try { undo(); } catch (err) { announce(err.message); }
      sync();
    };
    for (const name of ["input","change","click"]) document.addEventListener(name,() => schedule(),true);
    localControls.subscribe?.(()=>schedule());
    studioDraft.onChange?.(()=>schedule());
    window.addEventListener("focus",() => { focused = true; schedule(0); });
    window.addEventListener("pagehide",() => {
      paused = true;
      clearTimeout(timer);
      clearTimeout(retry);
      retry = null;
      clearInterval(watch);
      stream?.close();
      stream = null;
      if (state.taskQueueEvents) studioQueue.offline(true);
      studioRequest(base + "close",{method:"POST", keepalive:true, headers:{"Content-Type":"application/json"},
        body:JSON.stringify({client_id:client})}).catch(()=>{});
    });
    window.addEventListener("pageshow",() => {
      if (!paused) return;
      paused = false;
      focused = document.hasFocus?.() ?? true;
      watch = setInterval(sync,30000);
      sync();
    });
    // Events cover normal changes. Rare fallback only for silent programmatic updates.
    watch = setInterval(sync,30000);
    sync();
  }

  return {start,schedule};
})();

