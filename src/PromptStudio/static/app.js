setNegative(null);

const narrowScreen = window.matchMedia("(max-width: 960px)");
function setPanel(open) {
  els.workspace.classList.toggle("browse-only",!open);
  const toggle = byId("focusGallery");
  toggle.setAttribute("aria-pressed",String(!open));
  toggle.title = open ? "收起创作面板" : "展开创作面板";
  toggle.setAttribute("aria-label",toggle.title);
  const overlay = narrowScreen.matches && open;
  byId("scrim").hidden = !overlay;
  document.querySelector(".collection").inert = overlay;
  byId("searchPage").inert = overlay;
  document.querySelector(".mast").inert = overlay;
  if (overlay) {
    byId("mobileClose").focus();
  }
}
function announce(message) {
  const box = byId("libraryNotice");
  box.textContent = message;
  box.hidden = false;
  clearTimeout(box._timer);
  box._timer = setTimeout(() => { box.hidden = true; },3000);
}

byId("homeBtn").onclick = () => setGalleryMode(false);
byId("mobileEdit").onclick = () => setPanel(true);
byId("mobileClose").onclick = byId("scrim").onclick = () => {
  setPanel(false);
  byId("mobileEdit").focus();
};
narrowScreen.addEventListener?.("change",event => setPanel(!event.matches));
setPanel(!narrowScreen.matches);
for (const section of document.querySelectorAll(".prompt-section, #prefixEdit")) {
  const key = "anima.editor.section."+section.id;
  try {
    const stored = localStorage.getItem(key);
    if (stored !== null) section.open = stored === "1";
  } catch {}
  section.addEventListener("toggle",()=>{
    try { localStorage.setItem(key,section.open ? "1" : "0"); } catch {}
  });
}
initSelectedResize();
browseZoom.bind(byId("zoom"),els.tagGrid,catalogFlow);
document.addEventListener("keydown",event => {
  if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]")) return;
  const gallery = els.workspace.classList.contains("gallery-mode");
  const closed = els.workspace.classList.contains("browse-only");
  if (gallery && picking && !event.target.closest?.("input:not(#pickPage),textarea,select,[contenteditable],[role=textbox]")) {
    if (event.key==="Escape") {
      if (!event.repeat) clearGallerySelection();
    } else if (isDeleteKey(event) && picked.size) confirmWorkRemoval([...picked.values()]);
    else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==="a") pickCurrentPeriod(true);
    else return;
    event.preventDefault();
    return;
  }
  if (event.key === "Escape" && narrowScreen.matches && !closed) {
    byId("mobileClose").click();
  } else if (event.key === "/" && !event.ctrlKey && !event.altKey && !event.metaKey &&
             !event.target.closest("input, textarea, select, [contenteditable]") && (!narrowScreen.matches || closed)) {
    event.preventDefault();
    const search=gallery ? els.gallerySearchInput : byId("globalSearchInput");
    search.focus();
    search.select?.();
  }
});
// Keep keyboard actions local to the open dialog or its current confirmation.
(() => {
  const activeLayer=dialog=>dialog.querySelector(".studio-confirm:not([hidden])") || dialog;
  function shortcut(event) {
    const dialog=event.currentTarget;
    if (!dialog.open || event.defaultPrevented) return;
    const enter=event.key==="Enter", escape=event.key==="Escape";
    const save=event.ctrlKey && event.key?.toLowerCase()==="s";
    if (!enter && !escape && !save) return;
    const target=event.target;
    const editing=target.closest("input,textarea,select,[contenteditable],[role=textbox]");
    if (event.isComposing || event.keyCode===229) {
      if (!editing) event.preventDefault();
      return;
    }
    if (event.altKey || event.shiftKey || event.metaKey || (escape && event.ctrlKey)) {
      if (!editing && (enter || escape)) event.preventDefault();
      return;
    }
    if (event.repeat && (escape || (enter && !editing?.matches("textarea,[contenteditable]")))) {
      event.preventDefault();
      return;
    }
    const layer=activeLayer(dialog);
    let action;
    if (escape) {
      action=layer.querySelector(".dialog-close:not([hidden])");
    } else if (event.ctrlKey) {
      const key=save ? "Control+S" : "Control+Enter";
      action=layer.querySelector('button[aria-keyshortcuts="'+key+'"]');
      // A modified Enter must not activate the focused confirmation by default.
      if (!action && enter && !editing) event.preventDefault();
    } else {
      // Native form submission, dropdowns, multiline editing and links own Enter.
      if (editing || target.closest("a,summary")) return;
      action=target.closest("button");
      if (!action) {
        action=Array.from(layer.querySelectorAll('button[aria-keyshortcuts="Enter"]')).find(button=>{
          const form=button.closest("form");
          return !button.closest("[hidden],[inert]") && (!form || form.matches('[method="dialog"]') || form.contains(target));
        });
      }
    }
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat && !action.disabled && !action.closest("[hidden],[inert]") &&
        action.getAttribute("aria-disabled")!=="true") action.click();
  }
  for (const dialog of document.querySelectorAll("dialog")) {
    dialog.addEventListener("click",event=>{
      if (event.target!==dialog || !dialog.open) return;
      const rect=dialog.getBoundingClientRect();
      if (event.clientX>=rect.left && event.clientY>=rect.top &&
          event.clientX<=rect.right && event.clientY<=rect.bottom) return;
      activeLayer(dialog).querySelector(".dialog-close:not([hidden])")?.click();
    });
    // Preview, gallery deletion and the non-modal updater have dedicated key handlers.
    if (!["imagePreview","deleteDialog","releasePanel"].includes(dialog.id)) {
      dialog.addEventListener("keydown",shortcut);
    }
  }
})();

// Shortcut hints stay outside scrolling panels and inside the current top layer.
(() => {
  const hint=document.createElement("div"), label=document.createElement("span"), key=document.createElement("kbd");
  hint.className="dialog-shortcut";
  hint.setAttribute("aria-hidden","true");
  hint.append(label,key);
  const names={Escape:"Esc",ArrowLeft:"←",ArrowRight:"→","-":"−"};
  let anchor=null, timer;
  function hide() {
    if (!anchor) return;
    clearTimeout(timer);
    hint.remove();
    anchor=null;
  }
  function show(button) {
    if (button!==anchor || !button.isConnected || !button.getClientRects().length ||
        button.disabled || button.getAttribute("aria-disabled")==="true") return hide();
    const shortcut=button.getAttribute("aria-keyshortcuts");
    key.hidden=!shortcut;
    key.textContent=names[shortcut] || shortcut?.replace("Control+","Ctrl+") || "";
    label.textContent=button.dataset.hint || button.getAttribute("aria-description") || button.getAttribute("aria-label") || button.textContent.trim();
    const full=document.fullscreenElement;
    (full?.contains(button) ? full : button.closest("dialog") || document.body).append(hint);
    const rect=button.getBoundingClientRect(), width=hint.offsetWidth, height=hint.offsetHeight;
    const x=rect.left+(rect.width-width)/2;
    const row=button.closest(".preview-bar")?.getBoundingClientRect() || rect;
    const above=button.closest("#runQueue") && row.top>=height+16;
    const y=!above && row.bottom+height+16<=innerHeight ? row.bottom+8 : row.top-height-8;
    hint.style.left=Math.max(8,Math.min(innerWidth-width-8,x))+"px";
    hint.style.top=Math.max(8,y)+"px";
  }
  document.addEventListener("pointerover",event=>{
    if (event.pointerType==="touch") return;
    const button=event.target.closest("button[aria-keyshortcuts],a[aria-keyshortcuts],[data-hint]");
    if (!button || anchor===button) return;
    hide();
    anchor=button;
    timer=setTimeout(()=>show(button),250);
  });
  document.addEventListener("pointerout",event=>{
    if (anchor && !anchor.contains(event.relatedTarget)) hide();
  });
  for (const type of ["keydown","pointerdown","focusout","close","scroll","fullscreenchange"]) {
    document.addEventListener(type,hide,true);
  }
  new MutationObserver(()=>{
    if (anchor && (!anchor.isConnected || anchor.closest("[hidden]") || anchor.disabled ||
        (anchor.dataset.hint && anchor.dataset.hint!==label.textContent))) hide();
  }).observe(byId("runQueue"),{attributeFilter:["hidden","disabled","data-hint"],subtree:true});
  window.addEventListener("resize",hide);
})();

artistView.init();
void loadCatalog()
  .then(activeTasks => {
    renderSelected();
    studioDraft.start();
    if (state.taskTracking) studioTasks.resume(activeTasks);
    studioWorkspace.start();
    return Promise.all([loadFacets(), loadTags()]);
  })
  .catch(failure=>{
    const notice=document.createElement("p");
    notice.className="error-text";
    notice.textContent=failure.message;
    els.catalogSummary.textContent=notice.textContent;
    els.tagGrid.replaceChildren(notice);
  });
