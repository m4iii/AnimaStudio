(() => {
  "use strict";
  const get=id=>document.getElementById(id);
  const panel=get("releasePanel"), version=get("studioVersion"), check=get("releaseCheck");
  const status=get("releaseStatus"), download=get("releaseDownload"), page=get("releasePage");
  const fallback=page.href;
  let info=null, busy=false;
  function message(text,error=false) {
    status.textContent=text;
    status.classList.toggle("is-error",error);
  }
  function working(on) {
    busy=on;
    check.disabled=download.disabled=on;
    panel.setAttribute("aria-busy",String(on));
  }
  function options(body) {
    return {method:"POST",headers:{"X-Anima-Studio":"updates"},redirect:"error",cache:"no-store",
      body:JSON.stringify(body)};
  }
  async function refresh() {
    if (busy) return;
    working(true);
    download.hidden=true;
    info=null;
    page.href=fallback;
    get("releaseLatest").textContent="—";
    message("正在直连 GitHub 检查最新版…");
    try {
      info=await api("/api/studio/release",options({}));
      get("releaseLatest").textContent=info.latest;
      page.href=info.page;
      version.classList.toggle("has-update",info.update);
      if (info.current!==version.textContent.trim()) return message("本机版本已变化，请刷新 Studio 后重新检查。");
      if (!info.update && info.current!==info.latest) return message("当前版本比 GitHub 正式版更新。");
      if (!info.sha) return message("发布包尚未就绪，请稍后重新检查。",true);
      const size=info.size>=1048576 ? (info.size/1048576).toFixed(1)+" MB" : Math.ceil(info.size/1024)+" KB";
      message((info.update ? "有新版本可用。" : "已是最新版。")+"下载包 "+size+"，校验后保存为 ZIP，不覆盖本机文件。");
      download.hidden=false;
    } catch(e) { message(e.message,true); }
    finally { working(false); }
  }
  version.onclick=()=>{
    if (!panel.open) panel.showModal();
    get("releaseCurrent").textContent=version.textContent;
    refresh();
  };
  get("releaseClose").onclick=()=>panel.close();
  check.onclick=refresh;
  download.onclick=async ()=>{
    if (busy || !info?.sha) return;
    working(true);
    message("正在直连 GitHub 下载并核对 SHA-256…");
    try {
      const r=await studioRequest("/api/studio/release/download",options({tag:info.latest,sha:info.sha}));
      if (!r.ok) throw Error((await r.json()).error || "下载失败。");
      const blob=await r.blob();
      if (blob.size!==info.size || blob.type!=="application/zip") throw Error("下载包不完整，请重试。");
      const link=document.createElement("a"), url=URL.createObjectURL(blob);
      link.href=url;
      link.download=info.file;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
      message("校验通过，已交给浏览器保存。解压后请阅读 README.md 中的更新步骤。");
    } catch(e) { message(e.message,true); }
    finally { working(false); }
  };
})();
