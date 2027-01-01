"use strict";
// Queue polling is for progress. Only this tab's append-only gallery references
// drive catch-up. A new document intentionally rebuilds its empty result area.
window.studioResults=(()=>{
  let scope="",cursor=0,pulling=false,again=false,retry,failures=0,hint,expected=0;
  const key="anima.editor.resultScope.v1";
  function headers() { return scope ? {"X-Anima-Workspace":scope} : {}; }
  function start(enabled) {
    if (!enabled || scope) return;
    try { scope=window.sessionStorage.getItem(key) || ""; } catch {}
    if (!/^[a-f0-9]{32}$/.test(scope)) {
      scope=crypto.randomUUID().replaceAll("-","");
      try { window.sessionStorage.setItem(key,scope); } catch {}
    }
    document.addEventListener("visibilitychange",()=>{if (!document.hidden) pull();});
    window.addEventListener("online",()=>pull());
    window.addEventListener("pageshow",()=>pull());
    window.addEventListener("pagehide",()=>{clearTimeout(retry);clearTimeout(hint);hint=null;});
    void pull();
  }
  // Prefer a result already arriving with the progress poll. Never advance past a gap.
  function received(row) {
    if (scope && row.studio_prev===cursor && row.studio_seq>cursor) cursor=row.studio_seq;
  }
  function notice(latest) {
    expected=Math.max(expected,latest);
    if (!hint && expected>cursor) hint=setTimeout(()=>{hint=null;pull(expected);},900);
  }
  async function pull(latest) {
    if (!scope || (latest>0 && latest<=cursor)) return;
    if (pulling) {again=true;return;}
    pulling=true;
    clearTimeout(retry);
    try {
      let updated=false;
      do {
        again=false;
        const data=await api("/api/tasks/results?after="+cursor,
          {headers:headers(),cache:"no-store",signal:window.AbortSignal?.timeout?.(10000)});
        let frame=performance.now();
        for (const row of data.items) {
          if (row.seq<=cursor) continue;
          if (row.record) {
            const title=row.kind==="random"?"随机生成":"手动生成";
            const run={...row.record,studio_seq:row.seq};
            if (appendResult(run,title)) updated=true;
          }
          cursor=row.seq;
          if (performance.now()-frame>8) {
            await new Promise(resolve=>setTimeout(resolve,16));
            frame=performance.now();
          }
        }
        if (data.more && data.items.length) {
          again=true;
          await new Promise(resolve=>setTimeout(resolve,16));
        }
      } while (again);
      if (updated) workChanges.emit("saved");
      failures=0;
    } catch {
      retry=setTimeout(()=>pull(),Math.min(30000,1000*2**failures++));
    } finally {pulling=false;}
  }
  function monitor(root) {
    const box=document.createElement("details"),summary=document.createElement("summary");
    const body=document.createElement("pre"), refresh=document.createElement("button");
    box.className="log-item";
    summary.textContent="性能与诊断";
    refresh.type="button";
    refresh.className="quiet";
    refresh.textContent="刷新";
    box.append(summary,body,refresh);
    root.append(box);
    const size=v=>v==null ? "未知" : (v/1073741824).toFixed(1)+" GB";
    const names={sampling:"采样",loaders:"加载节点",text_encode:"文本编码",vae_decode:"VAE 解码",
      comfy_save:"ComfyUI 保存",other:"其他"};
    async function load() {
      if (!box.open || refresh.disabled) return;
      refresh.disabled=true;
      body.textContent="读取中…";
      try {
        const {hardware:h,notes,policy,recent,failures}=await api("/api/performance",
          {headers:{"X-Anima-Studio":"queue"},cache:"no-store"});
        const lines=["系统可用内存  "+size(h.ram_free)+" / "+size(h.ram_total),
          h.source || "显卡",
          "可用显存  "+size(h.vram_free)+" / "+size(h.vram_total),
          "GPU 使用率  "+(h.gpu_percent==null?"未知":h.gpu_percent+"%"),
          "普通尺寸最多提前提交 "+policy.window+" 张",...notes];
        for (const {timing:t,label,frame} of recent) {
          const parts=[["准备",t.prepare_s],["排队",t.queue_s],["执行",t.execution_s],
            ...Object.entries(t.stages_s||{}).map(([k,v])=>[names[k]||k,v]),["入库",t.gallery_save_s]];
          lines.push((label||"任务")+" · 第 "+frame+" 张",
            parts.filter(([,v])=>typeof v==="number").map(([k,v])=>k+" "+v.toFixed(2)+" 秒").join("   "));
        }
        if (recent.length) lines.push("执行时间包含节点耗时。只列出观测到的阶段。");
        for (const f of failures) lines.push((f.label||f.task_id.slice(0,8))+" · "+f.reason);
        body.textContent=lines.join("\n");
      } catch {body.textContent="暂时无法读取本机性能数据。";}
      finally {refresh.disabled=false;}
    }
    box.ontoggle=refresh.onclick=load;
  }
  return {start,pull,headers,monitor,received,notice,get scope(){return scope;}};
})();
