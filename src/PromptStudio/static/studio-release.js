(() => {
  "use strict";
  const get=id=>document.getElementById(id);
  const panel=get("releasePanel"), version=get("studioVersion"), check=get("releaseCheck");
  const status=get("releaseStatus"), install=get("releaseInstall"), page=get("releasePage");
  const close=get("releaseClose"), fallback=page.href, pendingKey="studio.install.pending";
  let info=null, busy=false, installing=false;
  function message(text,error=false) {
    status.textContent=text;
    status.classList.toggle("is-error",error);
  }
  function working(on,deploy=false) {
    busy=on;
    installing=deploy;
    close.disabled=deploy;
    check.disabled=install.disabled=on;
    panel.setAttribute("aria-busy",String(on));
  }
  function post(path,body={},timeout=30000) {
    return api("/api/studio/release"+path,{method:"POST",headers:{"X-Anima-Studio":"updates"},
      redirect:"error",cache:"no-store",body:JSON.stringify(body),signal:AbortSignal.timeout(timeout)});
  }
  function remember(job) {
    try {
      if (job) sessionStorage.setItem(pendingKey,JSON.stringify(job));
      else sessionStorage.removeItem(pendingKey);
    } catch {}
  }
  async function refresh() {
    if (busy) return;
    working(true);
    install.hidden=true;
    info=null;
    page.href=fallback;
    get("releaseLatest").textContent="—";
    message("正在直连 GitHub 检查最新版…");
    try {
      info=await post("");
      get("releaseLatest").textContent=info.latest;
      page.href=info.page;
      version.classList.toggle("has-update",info.update);
      if (info.current!==version.textContent.trim()) return message("本机版本已变化，请刷新 Studio。");
      if (!info.update) return message(info.current===info.latest ? "已是最新版。" : "当前版本比已发布的版本更新。");
      if (!info.sha) return message("发布包尚未就绪，请稍后重新检查。",true);
      const size=info.size>=1048576 ? (info.size/1048576).toFixed(1)+" MB" : Math.ceil(info.size/1024)+" KB";
      message("更新包 "+size+"。将自动备份、安装并重启 Studio。保留配置、模型和图库。");
      install.hidden=false;
    } catch(e) { message(e.message,true); }
    finally { working(false); }
  }
  async function reconnect(job) {
    working(true,true);
    install.hidden=true;
    get("releaseLatest").textContent=job.latest;
    message("备份完成，正在安装并重启 Studio…");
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
        message("已更新至 "+report.current+"，正在刷新…");
        if (version.textContent.trim()!==report.current) location.reload();
        else working(false);
        return;
      }
      if (state==="restoring") message("新版启动检查失败，正在恢复原版本…");
      if (state==="restored" || state==="cancelled") {
        remember(null);
        working(false);
        message(state==="restored" ? "新版启动检查失败，已自动恢复 "+report.current+"。" : "服务未能停止，安装已取消。",true);
        return;
      }
    }
    remember(null);
    working(false);
    message("暂时无法确认重启结果。请检查 Backups 下最新的 Studio 备份目录中的 install.log。",true);
  }
  function open() {
    if (!panel.open) panel.showModal();
    get("releaseCurrent").textContent=version.textContent;
  }
  version.onclick=()=>{ open(); refresh(); };
  close.onclick=()=>{ if (!installing) panel.close(); };
  panel.addEventListener("cancel",e=>{ if (installing) e.preventDefault(); });
  check.onclick=refresh;
  install.onclick=async ()=>{
    if (busy || install.hidden || !info?.update || !info.sha) return;
    working(true,true);
    message("正在直连下载并校验更新，随后将自动备份和安装…");
    try {
      const job=await post("/install",{tag:info.latest,sha:info.sha},240000);
      remember(job);
      await reconnect(job);
    } catch(e) { working(false); message(e.message,true); }
  };
  try {
    const job=JSON.parse(sessionStorage.getItem(pendingKey));
    if (job?.run && job.latest) { open(); reconnect(job); }
  } catch {}
})();
