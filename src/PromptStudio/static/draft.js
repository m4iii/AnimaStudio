"use strict";
// Reloads use the tab's own draft. A newly opened tab starts with the most recent edit.
// Keep only the editor's text and selection, never catalog records, previews or job history.
const studioDraft = (() => {
  const key = "anima.editor.draft.v1";
  const settingsKey = "anima.editor.settings.v1";
  let ready = false, previous = "", previousSettings = "", timer;

  function readStore(name, storageKey=key) {
    try { return window[name].getItem(storageKey); } catch { return null; }
  }

  function writeStore(name, text, storageKey=key) {
    try {
      if (!text && name === "localStorage") window[name].removeItem(storageKey);
      else window[name].setItem(storageKey,text);
      return true;
    } catch { return false; }
  }

  function encode() {
    const draft = captureDraft();
    draft.randomExtra = els.randomExtraInput.value;
    if (!draft.tags.length && !draft.extra && !draft.randomExtra && !draft.edited &&
        draft.prefix === state.defaultPrefix && draft.negative === undefined && !draft.r18.negative.length && !draft.outfit) return "";
    draft.tags = draft.tags.map(({id,type,name,name_zh,raw,source,source_id,source_group})=>({
      id,type:type || "tag",name:name || raw,name_zh,raw:raw || name,source,source_id,source_group
    }));
    draft.r18.negative = draft.r18.negative.map(([word,{en,zh,stage}])=>[word,{en,zh,stage}]);
    if (!draft.edited) delete draft.final;
    return JSON.stringify(draft);
  }

  function restore(text) {
    const draft = JSON.parse(text);
    const string = value=>typeof value==="string";
    if (!Array.isArray(draft?.tags) || !draft.tags.every(t=>t && string(t.id) && string(t.raw) && string(t.name)) ||
        !string(draft.prefix) || !string(draft.extra) || (draft.edited && !string(draft.final)) ||
        !Array.isArray(draft.fixed) || !Array.isArray(draft.r18?.negative)) throw Error("Invalid draft");
    const ids = new Set(draft.tags.map(tag=>tag.id));
    draft.fixed = draft.fixed.filter(id=>ids.has(id));
    els.randomExtraInput.value = draft.randomExtra || "";
    // Older browser tabs could save more words in the final text than chips.
    restoreDraft(draft,true);
  }

  let lastWarning = "";
  function warn(message) {
    if (lastWarning !== message) announce(message);
    lastWarning = message;
  }

  function save() {
    clearTimeout(timer);
    if (!ready) return;
    const settings = encodeSettings();
    if (settings!==previousSettings) {
      const tab=writeStore("sessionStorage",settings,settingsKey);
      const local=writeStore("localStorage",settings,settingsKey);
      if (tab || local) previousSettings=settings;
      if (!local) warn("未能保存生成设置，请检查浏览器存储");
    }
    const text = encode();
    // Closing a stale but unedited tab must not overwrite another tab's newer work.
    if (text === previous) return;
    const tab = writeStore("sessionStorage",text);
    const local = writeStore("localStorage",text);
    if (tab || local) previous = text;
    if (!local) warn(tab ? "仅此标签页已保存" : "草稿未保存，请检查浏览器存储");
    else lastWarning = "";
  }

  let onChange;
  function schedule() {
    if (!ready) return;
    onChange?.();
    clearTimeout(timer);
    timer = setTimeout(save,150);
  }

  function encodeSettings() {
    const settings=generationSettings();
    // Never persist a list of installed models or assume it is still current.
    const {seed,locked,stack}=settings.local;
    settings.local={seed,locked,stack};
    return JSON.stringify(settings);
  }

  function start() {
    if (ready) return;
    const settings=readStore("sessionStorage",settingsKey) ?? readStore("localStorage",settingsKey);
    if (settings) {
      try { applyGenerationSettings(JSON.parse(settings)); }
      catch { announce("上次生成设置无法恢复，已保留当前设置"); }
    }
    previousSettings=encodeSettings();
    writeStore("sessionStorage",previousSettings,settingsKey);
    const saved = readStore("sessionStorage") ?? readStore("localStorage");
    if (saved) {
      const initial = captureDraft();
      try {
        restore(saved);
      } catch {
        els.randomExtraInput.value = "";
        restoreDraft(initial);
        warn("上次草稿格式异常，未能恢复");
      }
    }
    previous = encode();
    writeStore("sessionStorage",previous);
    ready = true;
    for (const event of ["input","change","click"]) byId("generator").addEventListener(event,schedule,true);
    byId("settings").addEventListener("toggle",schedule);
    document.addEventListener("visibilitychange",()=>{ if (document.hidden) save(); });
    window.addEventListener("pagehide",save);
  }

  return {start,schedule,onChange(fn){onChange=fn;}};
})();
