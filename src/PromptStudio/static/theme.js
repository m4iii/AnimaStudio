// Store the preference, but resolve a concrete palette before styles load.
(() => {
  "use strict";
  const key = "anima.studio.theme";
  const root = document.documentElement;
  const media = window.matchMedia?.("(prefers-color-scheme: dark)");
  const next = {system:"light", light:"dark", dark:"system"};
  const names = {system:"跟随系统", light:"浅色", dark:"深色"};
  let mode = "system", control;
  function apply() {
    const dark = mode === "system" ? Boolean(media?.matches) : mode === "dark";
    root.dataset.theme = dark ? "dark" : "light";
    if (!control) return;
    const current = mode === "system" ? "跟随系统（当前" + names[root.dataset.theme] + "）" : names[mode];
    control.title = "主题 · " + current + "，点击切换到" + names[next[mode]];
    control.setAttribute("aria-label","当前主题为" + current + "，切换到" + names[next[mode]]);
    control.querySelector("use").setAttribute("href","#i-theme-" + mode);
  }
  function restore() {
    try {
      const saved = localStorage.getItem(key);
      mode = saved === "light" || saved === "dark" ? saved : "system";
    } catch { /* Keep the session choice if storage is unavailable. */ }
    apply();
  }
  function choose(value) {
    if (!Object.hasOwn(next,value)) throw Error("未知主题");
    mode=value;
    apply();
    try { localStorage.setItem(key,mode); }
    catch { if (control) control.title+="（仅本页生效）"; }
  }
  window.studioTheme={choose};
  function bind() {
    control = document.getElementById("themeToggle");
    apply();
    control?.addEventListener("click",()=>choose(next[mode]));
  }
  restore();
  function systemChanged() {
    if (mode === "system") apply();
  }
  if (media?.addEventListener) media.addEventListener("change",systemChanged);
  else media?.addListener?.(systemChanged);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded",bind,{once:true});
  else bind();
  window.addEventListener("storage",event => {
    if (event.key === key || event.key === null) restore();
  });
  window.addEventListener("pageshow",event => { if (event.persisted) restore(); });
})();
