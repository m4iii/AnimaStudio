"use strict";
// The server proposes a change. The live editor owns the draft and confirms what it applied.
const studioWorkspace = (() => {
  const history = [];
  const inputs = {image_width:"imageWidthInput", image_height:"imageHeightInput", steps:"stepsInput", cfg:"cfgInput"};

  function settings() {
    return {...generationInputs(),
      seed:byId("lockSeed").checked ? byId("seedValue").value.trim() : null};
  }

  function read() {
    const tags = [...state.selected.values()].map(tag => ({
      id:tag.id, type:tag.type || "tag", name:tag.name, name_zh:tag.name_zh || "",
      raw:tag.raw || tag.name, source_group:tag.source_group || ""
    }));
    return {
      tags, fixed:[...state.fixed], prefix:els.rawPrefixInput.value, extra:els.extraDirectionInput.value,
      prompt:els.finalPromptInput.value, edited:state.finalEdited, negative:negativeInput.value,
      negative_custom:negativeInput.dataset.custom === "true", workflow:currentWorkflowId(),
      exclude_male:byId("excludeMale").getAttribute("aria-pressed") === "true",
      mode:byId("manualActions").hidden ? "random" : "selected",
      mix:randomMixer.describe(), batch_count:Number(els.batchCountInput.value) || null,
      submit_to_comfyui:Boolean(els.randomSubmitComfyInput.checked), random_extra:els.randomExtraInput.value,
      settings:settings(), loras:localControls.workspaceLoras(), can_watch_task:!!state.taskTracking,
    };
  }

  // Preserve the input strings too, including a temporarily empty numeric control.
  function controls() {
    const values = {seed:byId("seedValue").value, locked:byId("lockSeed").checked};
    for (const [key,id] of Object.entries(inputs)) values[key] = byId(id).value;
    return values;
  }

  function fingerprint(snapshot) {
    return JSON.stringify([snapshot, controls(),randomMixer.snapshot(),els.batchCountInput.value]);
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
      if (key in values) byId(id).value = String(values[key]);
    }
    if ("seed" in values) {
      localControls.restoreSeed(values.seed ?? byId("seedValue").value, values.locked ?? values.seed !== null);
    }
  }

  function updateHistory(key) {
    // A later hand edit must never be lost by restoring an older Agent snapshot.
    if (history.length && history.at(-1).after !== key) history.length = 0;
    byId("agentUndo").hidden = !history.length;
  }

  function writePanel(patch, mix) {
    if ("fixed" in patch) state.fixed=new Set(patch.fixed);
    if ("random_extra" in patch) {
      els.randomExtraInput.value=patch.random_extra;
      byId("randomExtraEdit").open=patch.extraOpen ?? Boolean(patch.random_extra);
    }
    if ("batch_count" in patch) els.batchCountInput.value=String(patch.batch_count);
    if ("submit_to_comfyui" in patch) els.randomSubmitComfyInput.checked=patch.submit_to_comfyui;
    randomMixer.restore(mix);
    renderFixedTags();
    setMode(patch.mode || "random");
    updateActionLabels();
    studioDraft.schedule();
  }

  function restore(before) {
    if (!before.panelOnly) {
      restoreDraft(before.draft);
      writeControls(before.values);
    }
    if (before.panel) writePanel(before.panel,before.panel.mix);
    byId("settings").open = before.open;
  }

  function undo() {
    updateHistory(fingerprint(read()));
    if (!history.length) throw Error("草稿已变化，没有可撤销的 Agent 操作");
    restore(history.pop().before);
    updateHistory(fingerprint(read()));
    announce("已撤销上一步 Agent 操作");
  }

  function mergeTags(before, command) {
    const drop = new Set(command.remove);
    const retained = before.tags.filter(t => !drop.has(t.id));
    const next = new Map(retained.map(t => [t.id,t]));
    const protectedWords = promptTokens([before.prefix,...tagPromptValues(retained),before.extra].join(","));
    let final = before.final;
    if (before.edited) {
      // Remove only complete, unweighted tokens that no retained chip or field needs.
      const removed = promptTokens(tagPromptValues(before.tags.filter(t => drop.has(t.id))).join(","));
      if (removed.size) {
        final = final.split(",").filter(part => {
          const key = promptWordKey(part);
          return !removed.has(key) || protectedWords.has(key);
        }).join(",").trimStart();
      }
    }
    const words = before.edited ? promptTokens(final) : new Set(protectedWords);
    const independent = selectedPromptWords(retained, before.edited ? final : "");
    for (const key of promptTokens([before.prefix,before.extra].join(","))) independent.add(key);
    for (const tag of command.add) {
      if (next.has(tag.id)) continue;
      if (tag.type === "tag") {
        const key = promptWordKey(tag.raw);
        if (independent.has(key)) continue;
        independent.add(key);
      }
      next.set(tag.id,tag);
      for (const part of tag.raw.split(",")) {
        const key = promptWordKey(part);
        if (before.edited && key && !words.has(key)) final = changePromptText(final,part.trim(),true);
        words.add(key);
      }
    }
    restoreDraft({...before, tags:[...next.values()], final:before.edited ? final : null, mode:"selected"});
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
    const start = fingerprint(read());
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
      if (!configure && command.action !== "settings") mergeTags(before.draft,command);
      writeControls(command.settings);
      if (configure) writePanel(command.patch,next);
      if (hasSettings) byId("settings").open = true;
      const after = fingerprint(read());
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
      updateHistory(fingerprint(read()));
      throw error;
    }
  }

  const base = "/api/agent/";
  let client, stream, revision, lastSent, ack, lastAck;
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
    if (paused || retry) return;
    retry = setTimeout(() => {
      retry = null;
      focused = document.hasFocus?.() || false;
      sync();
    },Math.min(1000 * 2 ** failures++, 15000));
  }

  function receive(event) {
    const command = JSON.parse(event.data);
    if (paused) return;
    if (command.id === lastAck?.ack) {
      ack = lastAck;
    } else {
      let error = "";
      try {
        if (Date.now() >= command.expires * 1000) throw Error("操作已过期，请重新发送");
        if (revision !== command.revision || lastSent !== fingerprint(read())) {
          throw Error("工作区刚刚被修改，已保留手动编辑");
        }
        apply(command);
      } catch (err) {
        error = err.message;
        announce(error);
      }
      ack = lastAck = {ack:command.id,error};
    }
    sync();
  }

  function listen() {
    const events = stream = new window.EventSource(base + "events?client_id=" + client);
    events.onopen = () => { failures = 0; };
    events.onmessage = receive;
    events.onerror = () => {
      if (stream === events) reconnect();
    };
  }

  async function sync() {
    if (paused || retry) return;
    if (sending) { dirty = true; return; }
    const snapshot = read();
    const key = fingerprint(snapshot);
    updateHistory(key);
    if (stream && key === lastSent && !ack && !focused) return;
    const pending = ack, focus = focused;
    sending = true;
    focused = false;
    try {
      const response = await studioRequest(base + "sync", {
        method:"POST", headers:{"Content-Type":"application/json"},
        signal:window.AbortSignal?.timeout?.(8000),
        body:JSON.stringify({client_id:client, focused:focus, ...pending,
          state:{...snapshot,undo_depth:history.length}})
      });
      if (!response.ok) throw Error("工作区同步失败 (" + response.status + ")");
      revision = (await response.json()).revision;
      lastSent = key;
      if (ack === pending) ack = null;
      if (!paused && !stream) listen();
    } catch {
      reconnect();
    } finally {
      sending = false;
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
    window.addEventListener("focus",() => { focused = true; schedule(0); });
    window.addEventListener("pagehide",() => {
      paused = true;
      clearTimeout(timer);
      clearTimeout(retry);
      retry = null;
      clearInterval(watch);
      stream?.close();
      stream = null;
      studioRequest(base + "close",{method:"POST", keepalive:true, headers:{"Content-Type":"application/json"},
        body:JSON.stringify({client_id:client})}).catch(()=>{});
    });
    window.addEventListener("pageshow",() => {
      if (!paused) return;
      paused = false;
      focused = document.hasFocus?.() ?? true;
      watch = setInterval(sync,2500);
      sync();
    });
    // Also notice asynchronous changes (e.g. loading a LoRA). Unchanged drafts send no traffic.
    watch = setInterval(sync,2500);
    sync();
  }

  return {start};
})();

