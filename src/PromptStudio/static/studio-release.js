(() => {
  "use strict";
  const get=id=>document.getElementById(id);
  const panel=get("releasePanel"), version=get("studioVersion"), check=get("releaseCheck");
  const title=get("releaseStatus"), detail=get("releaseDetail"), glyph=get("releaseGlyph");
  const install=get("releaseInstall"), page=get("releasePage"), close=get("releaseClose");
  const fallback=page.href, pendingKey="studio.install.pending";
  const current=version.textContent.trim();
  const channel=current.includes("-beta.") ? "Beta" : current.includes("-alpha.") ? "Alpha" : "正式版";
  let info=null, busy=false, installing=false, checkedAt=0;
  version.dataset.short=channel;
  version.title=current+" · 检查更新";

  function message(phase,heading,description) {
    panel.dataset.phase=phase;
    title.textContent=heading;
    detail.textContent=description;
    const icon={current:"check",available:"top",error:"alert"}[phase] || "refresh";
    glyph.setAttribute("href","#i-"+icon);
  }
  function working(on,deploy=false) {
    busy=on;
    installing=deploy;
    close.hidden=deploy;
    check.disabled=install.disabled=on;
    panel.setAttribute("aria-busy",String(on));
  }
  function post(path,body={},timeout=45000) {
    return api("/api/studio/release"+path,{method:"POST",headers:{"X-Anima-Studio":"updates"},
      redirect:"error",cache:"no-store",body:JSON.stringify(body),signal:AbortSignal.timeout(timeout)});
  }
  function remember(job) {
    try {
      if (job) sessionStorage.setItem(pendingKey,JSON.stringify(job));
      else sessionStorage.removeItem(pendingKey);
    } catch {}
  }
  function position() {
    const anchor=version.getBoundingClientRect();
    const x=Math.min(anchor.left,window.innerWidth-panel.offsetWidth-12);
    // In the two-row header the search field and GitHub link sit below the version.
    const y=window.innerWidth<=740 ? version.closest(".mast").getBoundingClientRect().bottom+6 : anchor.bottom+10;
    panel.style.setProperty("--release-x",Math.round(Math.max(12,x))+"px");
    panel.style.setProperty("--release-y",Math.round(y)+"px");
  }
  function open() {
    if (panel.open) return;
    version.setAttribute("aria-expanded","true");
    panel.show();
    position();
  }
  function dismiss(restoreFocus=false) {
    if (installing || !panel.open) return;
    panel.close();
    version.setAttribute("aria-expanded","false");
    if (restoreFocus) version.focus({preventScroll:true});
  }
  async function refresh() {
    if (busy) return;
    working(true);
    install.hidden=true;
    checkedAt=0;
    info=null;
    page.href=fallback;
    message("checking","正在检查更新",current);
    try {
      info=await post("");
      if (info.current!==current) {
        return message("error","页面需要刷新","本机已切换到 "+info.current+"，请刷新页面。");
      }
      page.href=info.page;
      version.classList.toggle("has-update",info.update);
      if (info.update && !info.sha) return message("error","安装包尚未就绪","请稍后重新检查。");
      checkedAt=Date.now();
      if (!info.update) {
        const time=new Date(checkedAt).toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit",hour12:false});
        const label=window.innerWidth<=470 ? current : channel==="正式版" ? channel : channel+" 版";
        return message("current",info.current===info.latest ? "已是最新版本" : "当前版本领先于发布版",label+" · "+time+" 已检查");
      }
      const size=info.size>=1048576 ? (info.size/1048576).toFixed(1)+" MB" : Math.ceil(info.size/1024)+" KB";
      message("available","发现新版本",info.latest+" · "+size);
      install.hidden=false;
    } catch(e) {
      message("error","检查更新失败",e.name==="TimeoutError" ? "连接 GitHub 超时，请重试。" : e.message);
    } finally { working(false); }
  }
  async function reconnect(job) {
    working(true,true);
    install.hidden=true;
    message("installing","正在安装并重启","已完成备份，正在切换到 "+job.latest);
    const end=Date.now()+240000;
    while (Date.now()<end) {
      await new Promise(resolve=>setTimeout(resolve,1000));
      let report;
      try { report=await post("/status",{},3000); }
      catch { continue; }
      if (report.result?.run!==job.run) continue;
      const state=report.result.state;
      if (state==="done" && report.current===job.latest) {
        remember(null);
        message("current","更新完成",report.current);
        if (current!==report.current) location.reload();
        else working(false);
        return;
      }
      if (state==="restoring") message("installing","正在恢复旧版","新版未通过启动检查。");
      if (state==="restored" || state==="cancelled") {
        remember(null);
        working(false);
        message("error",state==="restored" ? "已恢复旧版" : "安装已取消",
          state==="restored" ? "新版启动失败，已恢复 "+report.current : "服务未能停止，请稍后重试。");
        return;
      }
    }
    remember(null);
    working(false);
    message("error","重启超时","请检查 Backups 下最新 Studio 备份目录中的 install.log。");
  }
  version.onclick=()=>{
    if (panel.open) return dismiss(true);
    open();
    if (Date.now()-checkedAt>=120000 || !checkedAt) refresh();
  };
  close.onclick=()=>dismiss(true);
  panel.addEventListener("cancel",e=>{ e.preventDefault(); dismiss(true); });
  document.addEventListener("keydown",e=>{
    if (panel.open && e.key==="Escape" && !e.isComposing && !document.querySelector("dialog:modal")) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) dismiss(true);
    }
  },true);
  function outside(e) {
    if (panel.open && !panel.contains(e.target) && !version.contains(e.target)) dismiss();
  }
  document.addEventListener("pointerdown",outside,true);
  document.addEventListener("focusin",outside);
  window.addEventListener("resize",()=>{ if (panel.open) position(); });
  check.onclick=refresh;
  install.onclick=async ()=>{
    if (busy || install.hidden || !info?.update || !info.sha) return;
    checkedAt=0;
    working(true,true);
    install.hidden=true;
    message("installing","正在下载并校验",info.latest+" · 将自动备份并重启");
    try {
      const job=await post("/install",{tag:info.latest,sha:info.sha},240000);
      remember(job);
      await reconnect(job);
    } catch(e) {
      working(false);
      install.hidden=false;
      message("error","暂未更新",e.message);
    }
  };
  try {
    const job=JSON.parse(sessionStorage.getItem(pendingKey));
    if (job?.run && job.latest) { open(); reconnect(job); }
  } catch {}
})();
