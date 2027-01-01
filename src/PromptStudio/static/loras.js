// Manager views share the same local library and the Studio multi-LoRA stack.
window.animaLoras = (() => {
  "use strict";
  const get = byId, dialog = get("loraHub"), results = get("hubResults");
  const tabs = [...get("hubTabs").querySelectorAll("button")];
  const workFilter=get("hubWorkFilter"), workQuery=get("hubWorkQuery");
  const workIndex=workLoraIndex;
  for (const [kind,label] of [["game","游戏"],["anime","动漫"]]) {
    const section=document.createElement("optgroup");
    section.label=label;
    for (const w of workIndex.works.values()) {
      if (w.kind!==kind || !workIndex.forWork(w.key)) continue;
      const option=document.createElement("option");
      option.value=w.key;
      option.textContent=w.title;
      section.append(option);
    }
    workFilter.append(section);
  }
  const more = get("hubMore"), notice = get("hubNotice"), feedback = get("hubFeedback");
  const clearFailed = get("hubClearFailed"), dismissed = new Set();
  const jobMenu = get("hubJobMenu"), hubScroll = get("hubScroll");
  const authDialog=get("hubAuthorize"), keyInput=get("hubApiKey"), manageKey=get("hubManageKey");
  const rememberKey=get("hubRememberKey"), authError=get("hubAuthError");
  let authItem=null, authMode="", authBusy=false;
  let menuTrigger=null, menuScrollTop=0;
  const artistList = get("artistLoraList"), artistStatus = get("artistLoraStatus");
  const active = job => ["pending","downloading","cancelling"].includes(job.status);
  const restricted = job => job.status==="failed" &&
    (["auth","forbidden"].includes(job.reason) || /登录或授权|HTTP 40[13]/.test(job.error||""));
  const auto = new Set(), busy = new Set(), versions = new Map();
  const installed = new Map();
  let localDetails=new Map();
  const seenPhotos = new Set();
  const revealedPhotos = new Set();
  const photoPolicy = "点击查看样图，已缓存的图片从本机读取。";
  let view="find", catalog=[], jobs=[], found=[], current=null;
  let query=null, cursor="", count=12, generation=0, artistSequence=0, timer, polling=false;
  let source="本地索引", message="";

  function el(type,cls="",label="") {
    const node=document.createElement(type);
    if (cls) node.className=cls;
    if (label) node.textContent=label;
    return node;
  }
  function button(label,fn,cls="quiet") {
    const b=el("button",cls,label);
    b.type="button";
    b.onclick=fn;
    return b;
  }
  function size(n) {
    return n>=1073741824 ? (n/1073741824).toFixed(2)+" GB" :
      n>=1048576 ? (n/1048576).toFixed(1)+" MB" : Math.round(n/1024)+" KB";
  }
  function hubRequest(path,body) {
    return api("/api/loras"+path,body===undefined ? {} : {
      method:"POST",redirect:"error",cache:"no-store",headers:{"X-Anima-Studio":"loras"},body:JSON.stringify(body)
    });
  }
  function tell(text) {
    if (dialog.open) feedback.textContent=text;
    else if (current) artistStatus.textContent=text;
    else announce(text);
  }
  async function copyResource(text,label) {
    try { await writeClipboard(text); tell("已复制"+label); }
    catch { tell("复制失败，请手动复制："+text); }
  }
  function bindResourceCopy(control,text,label) {
    if (!text) return;
    control.title+=" · 右键复制"+label+"\n"+text;
    control.oncontextmenu=event=>{
      event.preventDefault();
      return copyResource(text,label);
    };
  }
  function group(items) {
    const models=new Map();
    for (const item of items) {
      const id=item.model_id || item.key;
      if (!models.has(id)) models.set(id,new Map());
      models.get(id).set(item.key,item);
    }
    return [...models.values()].map(files=>[...files.values()]);
  }
  function unique(items) {
    return [...new Map(items.map(i=>[i.key,i])).values()];
  }
  function requestValues() {
    return {q:get("hubQuery").value.trim(),scope:get("hubScope").value,sort:get("hubSort").value};
  }
  function localMatches({q,scope}) {
    const tokens=q.toLowerCase().split(/\s+/).filter(Boolean);
    const curated=tokens.length && scope!=="artist" ? workIndex.select(catalog,q) : [];
    const list=catalog.filter(item=>{
      if (scope==="artist" && !item.names?.length && !/artist|画师/i.test(item.name)) return false;
      if (scope==="style" && !workIndex.entry(item) && !item.tags?.includes("style")) return false;
      if (!tokens.length) return true;
      const text=[item.name,item.creator,item.version,...(item.words||[]),...(item.names||[])].join(" ").toLowerCase();
      return tokens.every(k=>text.includes(k));
    });
    list.sort((a,b)=>Number(b.preview_cached)-Number(a.preview_cached) ||
      Number(!!b.names?.length)-Number(!!a.names?.length) || b.downloads-a.downloads);
    return unique([...curated,...list]);
  }
  function showLocal() {
    query=null; cursor=""; count=12; source="本地索引"; message="";
    found=localMatches(requestValues());
  }
  function remember(items) {
    for (const item of items) {
      if (item.installed && (!loraInventory.ready || loraInventory.names.includes(item.installed)))
        installed.set(item.key,item.installed);
    }
  }
  function status(b) {
    const key=b.dataset.key, file=installed.get(key);
    const job=jobs.find(j=>j.key===key && active(j));
    const needsAccess=!file && jobs.some(j=>j.key===key && restricted(j));
    const enabled=file && localControls.isEnabled(file);
    b.disabled=!!job || busy.has(key) || !!enabled;
    b.classList.toggle("is-ready",!!enabled);
    const icon=b.querySelector(".lora-state use");
    if (icon) icon.setAttribute("href",enabled ? "#i-check" : file ? "#i-plus" : "#i-save-image");
    const label=b.querySelector(".job-label") || b;
    label.textContent=job ? (job.status==="cancelling" ? "取消中…" :
      job.received && job.total ? "下载 "+Math.floor(job.received/job.total*100)+"%" : "等待直连…") :
      busy.has(key) ? "处理中…" : enabled ? "已加载" : file ? "加载" :
      needsAccess || b.dataset.retry ? "重新下载" : "下载并加载";
    b.title=file || (needsAccess ? "使用 Civitai API Key 直连下载" : "直连下载并校验，完成后加载");
  }
  function updateButtons() {
    document.querySelectorAll(".lora-run,.job-run").forEach(status);
    const n=jobs.filter(active).length;
    get("hubCount").hidden=!n;
    get("hubCount").textContent=n ? String(n) : "";
    get("hubJobsCount").textContent=n ? String(n) : "";
    get("hubLocalCount").textContent=String(loraInventory.names.length);
  }
  async function enable(filename) {
    await useLocalLora(filename);
    tell("已加入自定义组合，可在创作面板调整权重。");
  }
  // Only presence crosses back from the server. Always re-check before a new
  // download so another Studio tab can replace or delete the credential.
  async function credential(action,apiKey) {
    const result=await hubRequest("/credential",apiKey===undefined ? {action} : {action,apiKey});
    return result.saved===true;
  }
  function clearAuth() {
    keyInput.value="";
    rememberKey.checked=true;
    authError.hidden=true;
    authError.textContent="";
    authItem=null;
    authMode="";
  }
  function showAuth(mode,item=null) {
    clearAuth();
    authMode=mode;
    authItem=item;
    const manage=mode==="manage", confirm=mode==="confirm", download=mode==="download";
    authDialog.classList.toggle("studio-confirm",confirm);
    const editing=download || mode==="add" || mode==="replace";
    const [title,note]={
      download:["授权下载","使用 Civitai 的只读密钥下载此版本。可在 LoRA 管理器右上角更换或删除已保存的密钥。"],
      add:["Civitai 密钥","保存到当前 Windows 账户的凭据管理器，后续下载 LoRA 时自动使用。"],
      manage:["Civitai 密钥","已保存到当前 Windows 账户的凭据管理器。刷新页面或重启 Studio 后仍可使用。"],
      replace:["更换密钥","保存后，后续下载会使用新密钥。原密钥仍可在 Civitai 网站管理。"],
      confirm:["删除本机保存的密钥？","受限下载需重新授权。Civitai 上的密钥和已下载的模型会保留。"]
    }[mode];
    get("hubAuthTitle").textContent=title;
    get("hubAuthNote").textContent=note;
    get("hubAuthVersion").hidden=!item;
    get("hubAuthVersion").textContent=item ? [item.name,item.version].filter(Boolean).join(" · ") : "";
    const status=get("hubKeyStatus");
    status.hidden=!manage && mode!=="add";
    status.textContent=manage ? "已保存" : "未保存";
    status.classList.toggle("is-saved",manage);
    get("hubAuthFields").hidden=!editing;
    keyInput.disabled=!editing;
    get("hubRememberRow").hidden=!download;
    get("hubNoKey").hidden=!download;
    get("hubAuthBack").hidden=manage;
    get("hubAuthClose").setAttribute("aria-label",manage ? "关闭密钥管理" : confirm ? "取消删除" :
      download ? "取消授权" : mode==="replace" ? "取消更换密钥" : "取消添加密钥");
    get("hubRemoveKey").hidden=!manage;
    get("hubReplaceKey").hidden=!manage;
    get("hubConfirmRemoval").hidden=!confirm;
    get("hubAuthSubmit").hidden=!editing;
    get("hubAuthSubmit").textContent=download ? "授权并下载" : mode==="replace" ? "保存新密钥" : "保存密钥";
    if (!authDialog.open) authDialog.showModal();
    (editing ? keyInput : get(confirm ? "hubConfirmRemoval" : "hubReplaceKey")).focus();
  }
  function requestAuth(item) {
    if (!authDialog.open) showAuth("download",item);
  }
  manageKey.onclick=async ()=>{
    if (manageKey.disabled || authDialog.open) return;
    manageKey.disabled=true;
    try {
      const saved=await credential("status");
      if (dialog.open && !authDialog.open) showAuth(saved ? "manage" : "add");
    } catch(e) { tell(e.message); }
    finally { manageKey.disabled=false; }
  };
  get("hubReplaceKey").onclick=()=>showAuth("replace");
  get("hubRemoveKey").onclick=()=>showAuth("confirm");
  function dismissAuth() {
    if (authBusy) return;
    if (authMode==="confirm" || authMode==="replace") {
      const trigger=get(authMode==="confirm" ? "hubRemoveKey" : "hubReplaceKey");
      showAuth("manage");
      trigger.focus();
    } else authDialog.close();
  }
  get("hubAuthBack").onclick=get("hubAuthClose").onclick=dismissAuth;
  authDialog.addEventListener("close",()=>{if (!authDialog.open) clearAuth();});
  authDialog.addEventListener("cancel",e=>{
    e.preventDefault();
    dismissAuth();
  });
  window.addEventListener("pagehide",()=>{clearAuth();if (authDialog.open) authDialog.close();});
  function showAuthError(message) {
    authError.textContent=message;
    authError.hidden=false;
  }
  async function changeCredential(action,value) {
    if (authBusy) return false;
    const controls=[...authDialog.querySelectorAll("button"),rememberKey];
    authBusy=true;
    controls.forEach(b=>b.disabled=true);
    keyInput.readOnly=true;
    try {
      await credential(action,value);
      return authDialog.open;
    } catch(e) {
      showAuthError(e.message);
      return false;
    } finally {
      controls.forEach(b=>b.disabled=false);
      keyInput.readOnly=false;
      authBusy=false;
    }
  }
  get("hubConfirmRemoval").onclick=async ()=>{
    if (authMode!=="confirm" || !await changeCredential("delete")) return;
    authDialog.close();
    tell("已删除本机保存的 Civitai 密钥。");
  };
  function retryWithKey(authorization) {
    const item=authItem;
    if (!item || authBusy) return;
    clearAuth();
    authDialog.close();
    return run(item,authorization);
  }
  get("hubNoKey").onclick=()=>retryWithKey(null);
  get("hubAuthForm").onsubmit=async event=>{
    event.preventDefault();
    if (authBusy || keyInput.disabled || !authMode) return;
    const value=keyInput.value.trim();
    if (value.length<8 || value.length>1024 || !/^[A-Za-z0-9._~+\/-]+=*$/.test(value)) {
      showAuthError("请粘贴 API Key 本身，不含网址或 Bearer 前缀。");
      keyInput.focus();
      return;
    }
    if (authItem && !rememberKey.checked) return retryWithKey({apiKey:value});
    if (!await changeCredential("save",value)) return;
    if (authItem) return retryWithKey({useSaved:true});
    keyInput.value="";
    authDialog.close();
    tell("已将 Civitai 密钥保存到本机。");
  };
  async function run(item,authorization,remote=false) {
    if (remote && (busy.has(item.key) || jobs.some(j=>j.key===item.key && active(j)))) throw Error("该文件已在下载");
    if (busy.has(item.key) || jobs.some(j=>j.key===item.key && active(j))) return;
    busy.add(item.key);
    updateButtons();
    try {
      const file=installed.get(item.key);
      if (file) {
        await enable(file);
        return {filename:file,installed:true};
      }
      else {
        if (authorization===undefined) {
          const needsKey=jobs.some(j=>j.key===item.key && restricted(j));
          let saved;
          try { saved=await credential("status"); }
          catch(e) {
            if (needsKey) {
              requestAuth(item);
              rememberKey.checked=false;
              showAuthError(e.message);
              return {needs_authorization:true};
            }
          }
          if (saved) authorization={useSaved:true};
          else if (needsKey) {
            requestAuth(item);
            return {needs_authorization:true};
          }
        }
        const job=authorization ? await hubRequest("/jobs/authorized",{key:item.key,...authorization}) :
          await hubRequest("/jobs",{key:item.key});
        auto.add(job.id);
        jobs=[job,...jobs.filter(j=>j.id!==job.id && !(j.key===job.key && j.status==="failed"))];
        if (view==="jobs" && dialog.open) draw();
        tell("已提交直连下载，可在「下载任务」查看进度或取消。");
        poll();
        return {job_id:job.id};
      }
    } catch(e) { if (remote) throw e; tell(e.message); }
    finally { busy.delete(item.key); updateButtons(); }
  }

  function thumbnail(item,detail) {
    const frame=el("div","lora-photo");
    if (!item.preview) {
      frame.append(el("span","","无公开样图"));
      return frame;
    }
    const cached=()=>item.preview_cached || seenPhotos.has(item.preview);
    const sensitive=Number(item.preview_level)>2;
    frame.title=cached() ? "本地样图" : photoPolicy;
    function load(retry) {
      const img=el("img");
      img.alt=item.name+" · Civitai 样图";
      img.loading=retry ? "eager" : "lazy";
      const wait=el("span","","读取样图…");
      wait.setAttribute("role","status");
      img.style.opacity="0";
      img.onload=()=>{
        img.style.opacity="1";
        wait.remove();
        item.preview_cached=true;
        seenPhotos.add(item.preview);
        frame.title="样图已缓存到本地";
      };
      img.onerror=()=> {
        seenPhotos.delete(item.preview);
        item.preview_cached=false;
        frame.title=photoPolicy;
        frame.replaceChildren(el("span","","样图暂不可用"),button("重试",()=>load(true)));
      };
      const zoom=previewTrigger(img,detail ? artistList : results,{wordExample:true});
      zoom.title="放大查看样图";
      zoom.append(img);
      frame.replaceChildren(wait,zoom);
      img.src=item.preview+(retry ? (item.preview.includes("?") ? "&" : "?")+"retry=1" : "");
    }
    if (sensitive && !revealedPhotos.has(item.preview)) {
      frame.title="Civitai 分级 "+item.preview_level+" · 只显示本次选择的样图";
      frame.append(el("span","","敏感样图"),button("点击查看",()=>{
        revealedPhotos.add(item.preview);
        load(false);
      }));
    } else if (detail || cached()) load(false);
    else frame.append(button("查看样图",()=>load(false)));
    return frame;
  }
  function card(files,detail=false) {
    const box=el("article","lora-card");
    const model=files[0].model_id;
    const item=files.find(i=>i.key===versions.get(model)) || files.find(i=>installed.has(i.key)) ||
               files.filter(i=>workIndex.entry(i)).sort((a,b)=>workIndex.entry(a).rank-workIndex.entry(b).rank)[0] ||
               files.find(i=>i.preview_cached && !(Number(i.preview_level)>2)) ||
               files.find(i=>i.preview_cached || seenPhotos.has(i.preview)) || files.find(i=>i.preview) || files[0];
    const meta=workIndex.entry(item), words=workIndex.words(item);
    box.dataset.key=item.key;
    const text=el("div","lora-description");
    if (meta) {
      const series=!detail && view==="works" && workFilter.value ?
        workIndex.title(meta,workFilter.value) : workIndex.captions(meta);
      text.append(el("p","lora-work-label",series+(meta.related ? " · 相关风格" : "")));
    }
    const title=el("h3","",meta?.label || item.name);
    title.title=item.name;
    text.append(title);
    if (meta && item.page) {
      const original=el("a","lora-original",item.name+" ↗");
      original.title="Civitai 原页 · "+item.name;
      original.href=item.page;
      original.target="_blank";
      original.rel="noopener noreferrer";
      text.append(original);
    }
    const by=el("p","lora-meta");
    by.append(el("span","lora-creator",item.creator || "本地文件"));
    if (files.length===1 && item.version) by.append(el("span","lora-version",item.version));
    by.title=[item.creator,item.version].filter(Boolean).join(" · ");
    text.append(by);
    const stats=el("p","lora-stats");
    if (item.size) stats.append(el("span","",size(item.size)));
    if (item.downloads) {
      const downloads=el("span","",item.downloads.toLocaleString());
      downloads.insertAdjacentHTML("afterbegin",studioIcon("save-image"));
      downloads.title=downloads.textContent+" 次下载";
      downloads.setAttribute("aria-label",downloads.title);
      stats.append(downloads);
    }
    if (stats.childElementCount) text.append(stats);
    if (files.length>1) {
      const label=el("label","box-select");
      const select=el("select");
      select.setAttribute("aria-label",item.name+" 的 Anima 版本");
      for (const f of files) {
        const opt=el("option","",f.version+(installed.has(f.key) ? " · 已安装" : ""));
        opt.value=f.key;
        select.append(opt);
      }
      select.value=item.key;
      select.onchange=()=>{
        versions.set(model,select.value);
        const replacement=card(files,detail);
        box.replaceWith(replacement);
        replacement.querySelector("select").focus({preventScroll:true});
      };
      label.append(select);
      label.insertAdjacentHTML("beforeend",studioIcon("down"));
      text.append(label);
    }
    if (meta?.note) text.append(el("p","lora-work-note",meta.note));
    if (detail && item.reason) text.append(el("p","lora-match",item.reason));
    else if (item.names?.length) text.append(el("p","lora-match",item.names.map(n=>"@"+n).join("、")));
    const actions=el("div","lora-actions");
    const start=button("",()=>run(item),"lora-run");
    const state=el("span","lora-state");
    state.innerHTML=studioIcon("plus");
    start.append(state,el("span","job-label"));
    start.dataset.key=item.key;
    status(start);
    actions.append(start);
    if (words.length) {
      const trigger=button("",null,"lora-tool lora-copy");
      trigger.setAttribute("aria-label","复制触发词");
      const names=typeof promptWordLabel==="function" ? words.map(word=>promptWordLabel(word).name) : words;
      trigger.title="复制触发词 · "+names.join(", ");
      trigger.innerHTML=studioIcon("copy");
      trigger.onclick=async ()=>{
        try {
          await writeClipboard(words.join(", "));
          tell("触发词已复制");
          trigger.innerHTML=studioIcon("check");
          setTimeout(()=>trigger.innerHTML=studioIcon("copy"),1500);
        } catch { tell("复制失败，请手动复制："+words.join(", ")); }
      };
      actions.append(trigger);
    }
    text.append(actions);
    box.append(thumbnail(item,detail),text);
    const filename=installed.get(item.key), local=localDetails.get(filename);
    if (filename) {
      const reveal=button("",async ()=>{
        if (reveal.disabled) return;
        reveal.disabled=true;
        try { await hubRequest("/reveal",{filename}); }
        catch(e) { tell(e.message); }
        finally { reveal.disabled=false; }
      },"lora-tool lora-reveal");
      reveal.innerHTML=studioIcon("folder");
      reveal.setAttribute("aria-label","在文件夹中显示 "+filename);
      reveal.title="在文件夹中显示";
      bindResourceCopy(reveal,local?.path,"路径");
      actions.append(reveal);
    }
    if (item.page || item.download) {
      // Open the selected version's page. Never navigate to the model download endpoint.
      const link=item.page ? el("a","lora-tool lora-link") :
        button("",()=>copyResource(item.download,"下载地址"),"lora-tool lora-link");
      link.innerHTML=studioIcon("link");
      link.title=item.page ? "打开 Civitai 原页" : "复制下载地址";
      if (item.page) {
        link.href=item.page;
        link.target="_blank";
        link.rel="noopener noreferrer";
        bindResourceCopy(link,item.download,"下载地址");
      }
      link.setAttribute("aria-label",link.title.split("\n")[0]+" · "+item.name);
      actions.append(link);
    }
    return box;
  }

  function recentJobs() {
    const rows=[], failed=new Map();
    for (const job of jobs) {
      if (job.status!=="failed") { rows.push(job); continue; }
      if (!failed.has(job.key)) {
        const row={...job,failures:[]};
        failed.set(job.key,row);
        rows.push(row);
      }
      failed.get(job.key).failures.push(job.id);
    }
    return rows;
  }
  async function dismiss(ids,failedOnly,control,remote=false) {
    if (!ids.length || control.disabled) return;
    control.disabled=true;
    try {
      const result=await hubRequest("/jobs/dismiss",{ids,failedOnly});
      for (const id of ids) { dismissed.add(id); auto.delete(id); }
      jobs=jobs.filter(j=>!dismissed.has(j.id));
      if (view==="jobs") draw();
      updateButtons();
      tell("已移除 "+result.removed+" 条记录，保留本地文件。");
      return {removed:result.removed};
    } catch(e) { if (remote) throw e; tell(e.message); }
    finally { control.disabled=false; }
  }
  clearFailed.onclick=()=>dismiss(jobs.filter(j=>j.status==="failed").map(j=>j.id),true,clearFailed);
  function chooseFile(item) {
    const input=el("input");
    input.type="file";
    input.accept=".safetensors";
    input.onchange=async ()=>{
      const file=input.files?.[0];
      if (!file || busy.has(item.key)) return;
      if (!/\.safetensors$/i.test(file.name) || !file.size || Math.abs(file.size-item.size)>65536) {
        tell("请选择与当前 Anima 版本大小一致的 .safetensors 文件。");
        return;
      }
      busy.add(item.key);
      updateButtons();
      tell("正在本机校验文件哈希和 Anima 层尺寸…");
      try {
        const result=await api("/api/loras/import/"+encodeURIComponent(item.key),{
          method:"PUT",headers:{"X-Anima-Studio":"loras","Content-Type":"application/octet-stream"},body:file
        });
        installed.set(item.key,result.filename);
        await enable(result.filename);
        await poll();
      } catch(e) { tell(e.message); }
      finally { busy.delete(item.key); updateButtons(); }
    };
    input.click();
  }
  function failureLabel(job) {
    if (job.reason==="forbidden" || /HTTP 403/.test(job.error)) return "无访问权限";
    if (job.used_auth && restricted(job)) return "授权未通过";
    if (restricted(job)) return "需登录授权";
    const reason={rate:"请求过于频繁",missing:"资源不可用",route:"直连未确认",tls:"安全连接失败",network:"连接失败"};
    return reason[job.reason] || (/直连失败/.test(job.error) ? "连接失败" : "下载失败");
  }
  function closeJobMenu(restore=false) {
    if (!menuTrigger) return;
    const trigger=menuTrigger;
    menuTrigger=null;
    trigger.setAttribute("aria-expanded","false");
    jobMenu.hidden=true;
    if (restore) trigger.focus({preventScroll:true});
  }
  function positionJobMenu() {
    const bounds=dialog.getBoundingClientRect(), rect=menuTrigger.getBoundingClientRect();
    const below=rect.bottom+4, above=rect.top-4-jobMenu.offsetHeight;
    const bottom=bounds.bottom-8-jobMenu.offsetHeight;
    const y=below>bottom && above>=bounds.top+8 ? above : Math.min(below,bottom);
    jobMenu.style.top=Math.max(8,y-bounds.top)+"px";
    jobMenu.style.left=Math.max(8,rect.right-bounds.left-jobMenu.offsetWidth)+"px";
  }
  function jobChoices() {
    return [...jobMenu.querySelectorAll('[role="menuitem"]')].filter(n=>!n.disabled);
  }
  function openJobMenu(trigger,job,item,last=false) {
    closeJobMenu();
    jobMenu.replaceChildren();
    menuTrigger=trigger;
    menuScrollTop=hubScroll.scrollTop;
    trigger.setAttribute("aria-expanded","true");
    const failed=job.status==="failed";
    const add=(control,icon)=>{
      control.setAttribute("role","menuitem");
      control.tabIndex=-1;
      const label=el("span","job-label",control.textContent);
      control.innerHTML=studioIcon(icon);
      control.append(label);
      jobMenu.append(control);
    };
    if (item && !failed) {
      const runButton=button("",()=>run(item),"job-run");
      runButton.dataset.key=item.key;
      if (job.status==="cancelled") runButton.dataset.retry="1";
      status(runButton);
      add(runButton,installed.has(item.key) ? "layers" : "refresh");
    }
    if (failed && item && !installed.has(item.key)) {
      if (!restricted(job) && job.reason!=="missing") {
        add(button("授权下载",()=>requestAuth(item),"job-auth"),"refresh");
      }
      const page=el("a","","打开原页");
      page.href=item.page;
      page.rel="noopener noreferrer";
      page.target="_blank";
      add(page,"external");
      const upload=button("导入并加载",()=>chooseFile(item),"job-import");
      upload.title="选择本机同版本的 .safetensors 文件，校验后加载";
      upload.disabled=busy.has(item.key);
      add(upload,"folder");
    }
    if (jobMenu.childElementCount) {
      const line=el("div");
      line.setAttribute("role","separator");
      jobMenu.append(line);
    }
    const remove=button("移除记录",()=>dismiss(job.failures || [job.id],failed,remove),"job-dismiss");
    remove.title="仅移除这项任务的记录，保留模型文件";
    add(remove,"trash");
    jobMenu.hidden=false;
    positionJobMenu();
    jobChoices().at(last ? -1 : 0).focus({preventScroll:true});
  }
  function dismissOutsideJob(event) {
    if (menuTrigger && !menuTrigger.contains(event.target) && !jobMenu.contains(event.target)) closeJobMenu();
  }
  dialog.addEventListener("pointerdown",dismissOutsideJob);
  dialog.addEventListener("focusin",dismissOutsideJob);
  dialog.addEventListener("close",()=>closeJobMenu());
  // Ignore a delayed scroll event when the list is already at the menu's position.
  hubScroll.addEventListener("scroll",()=>{
    if (menuTrigger && hubScroll.scrollTop!==menuScrollTop) closeJobMenu();
  },{passive:true});
  window.addEventListener("resize",()=>closeJobMenu());
  jobMenu.addEventListener("click",event=>{
    if (event.target.closest('[role="menuitem"]')) closeJobMenu(true);
  });
  jobMenu.addEventListener("keydown",event=>{
    if (event.key==="Tab") return closeJobMenu(true);
    const items=jobChoices(), index=items.indexOf(event.target);
    const move={ArrowDown:(index+1)%items.length,ArrowUp:(index+items.length-1)%items.length,Home:0,End:items.length-1};
    if (event.key==="Escape") closeJobMenu(true);
    else if (Object.hasOwn(move,event.key)) items[move[event.key]].focus({preventScroll:true});
    else if (event.key===" " && event.target.closest("a")) event.target.click();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  function jobRow(job) {
    const row=el("article","hub-job");
    row.dataset.key=job.key;
    const text=el("div");
    const title=el("h3","",job.name);
    title.title=job.name;
    text.append(title);
    const running=active(job);
    const failed=job.status==="failed";
    const item=catalog.find(it=>it.key===job.key) || found.find(it=>it.key===job.key);
    const meta=el("p","hint");
    const available=item && installed.has(item.key);
    if (failed && available) {
      meta.textContent=["已安装",item.version,item.size && size(item.size)].filter(Boolean).join(" · ");
      meta.title="上次下载失败后，已在本机找到同一版本。";
    } else if (failed) {
      const cause=el("span","job-failure",failureLabel(job));
      cause.title=job.error || "";
      const detail=[job.failures.length>1 && job.failures.length+" 次尝试",item?.version,
        (job.total || item?.size) && size(job.total || item.size)].filter(Boolean);
      meta.append(cause);
      if (detail.length) meta.append(" · "+detail.join(" · "));
    } else {
      const stats=[job.error || job.stage];
      if (job.total) stats.push(size(job.received)+" / "+size(job.total));
      if (job.speed) stats.push(size(job.speed)+"/s");
      meta.textContent=stats.filter(Boolean).join(" · ");
    }
    if (running) {
      const progress=el("progress");
      progress.max=job.total || 1;
      progress.value=job.received || 0;
      progress.setAttribute("aria-label","下载进度");
      text.append(progress);
    }
    text.append(meta);
    row.append(text);
    if (running) {
      const cancel=button("取消",async () => {
        cancel.disabled=true;
        try {
          await hubRequest("/jobs/"+job.id+"/cancel",{});
          auto.delete(job.id);
          poll();
        } catch(e) { tell(e.message); }
      });
      cancel.disabled=job.status==="cancelling";
      row.append(cancel);
    } else {
      if (failed && item) {
        const retry=button("",()=>run(item),"job-run job-retry");
        retry.dataset.key=item.key;
        retry.dataset.retry="1";
        retry.innerHTML=studioIcon(available ? "layers" : "refresh");
        retry.append(el("span","job-label"));
        status(retry);
        row.append(retry);
      }
      const trigger=button("",()=>menuTrigger===trigger ? closeJobMenu(true) : openJobMenu(trigger,job,item),"icon job-more");
      trigger.innerHTML=studioIcon("more");
      trigger.title="更多操作";
      trigger.dataset.job=job.id;
      trigger.setAttribute("aria-label",job.name+"，更多操作");
      trigger.setAttribute("aria-controls",jobMenu.id);
      trigger.setAttribute("aria-haspopup","menu");
      trigger.setAttribute("aria-expanded","false");
      trigger.onkeydown=event=>{
        if (!["ArrowDown","ArrowUp"].includes(event.key)) return;
        event.preventDefault();
        openJobMenu(trigger,job,item,event.key==="ArrowUp");
      };
      row.append(trigger);
    }
    return row;
  }
  async function poll() {
    if (polling) return;
    polling=true;
    clearTimeout(timer);
    try {
      const previous=new Set(jobs.filter(active).map(job=>job.id));
      const requestedAtStart=new Set(auto);
      const snapshot=(await hubRequest("/jobs")).items.filter(j=>!dismissed.has(j.id));
      const newJobs=jobs.filter(j=>auto.has(j.id) && !requestedAtStart.has(j.id) && !snapshot.some(s=>s.id===j.id));
      jobs=[...newJobs,...snapshot].sort((a,b)=>b.created_at-a.created_at);
      for (const id of requestedAtStart) if (!jobs.some(j=>j.id===id)) auto.delete(id);
      for (const job of jobs) {
        if (active(job)) continue;
        const requested=auto.delete(job.id);
        if (!requested && !previous.has(job.id)) continue;
        if (job.status==="completed") {
          try {
            if (requested) await enable(job.filename);
            else await loraInventory.read(true);
            if (loraInventory.names.includes(job.filename)) installed.set(job.key,job.filename);
          } catch(e) { tell(e.message); }
        } else if (requested) {
          tell(job.used_auth && restricted(job) ?
            "授权未通过。请检查账号权限，或在「密钥管理」中更换已保存的密钥。" : job.error || "下载未完成");
        }
      }
      if (dialog.open && (view==="jobs" || view==="local")) draw();
    } catch(e) { tell(e.message); }
    finally {
      polling=false;
      updateButtons();
      if (jobs.some(active) || auto.size) timer=setTimeout(poll,1300);
    }
  }

  function draw() {
    const discover=view==="find";
    get("hubSearch").hidden=!discover;
    get("hubWorks").hidden=view!=="works";
    clearFailed.hidden=view!=="jobs" || !jobs.some(j=>j.status==="failed");
    more.hidden=true;
    for (const tab of tabs) tab.setAttribute("aria-pressed",String(tab.dataset.view===view));
    results.classList.toggle("job-list",view==="jobs");
    results.replaceChildren();
    if (view==="jobs") {
      const rows=recentJobs();
      notice.textContent=rows.length ? "共 "+rows.length+" 项" : "暂无下载任务";
      for (const job of rows) results.append(jobRow(job));
      // Progress polling redraws the list. Keep the open menu tied to the same job.
      if (menuTrigger) {
        const next=[...results.querySelectorAll(".job-more")].find(b=>b.dataset.job===menuTrigger.dataset.job);
        if (!next) closeJobMenu();
        else {
          menuTrigger=next;
          next.setAttribute("aria-expanded","true");
          positionJobMenu();
        }
      }
      return;
    }
    closeJobMenu();
    let groups;
    if (discover) {
      groups=group(found);
      notice.textContent=message || source+" · "+groups.length+" 个模型 · "+found.length+" 个版本";
      more.hidden=count>=groups.length && !cursor;
      more.textContent=count<groups.length ? "显示更多 · "+count+" / "+groups.length : "加载下一页";
    } else if (view==="works") {
      const matches=workIndex.select(catalog,workQuery.value,workFilter.value);
      groups=group(matches);
      notice.textContent="Civitai · "+groups.length+" 个模型 · "+matches.length+" 个版本";
      if (!groups.length) results.append(el("p","hub-empty","没有对应画风，试试更换作品或简化搜索词。"));
    } else {
      const all=[...catalog,...found];
      groups=loraInventory.names.map(name=>{
        const match=all.find(i=>installed.get(i.key)===name);
        const info=localDetails.get(name);
        if (match) return info?.preview && !match.preview_cached ? [{...match,preview:info.preview,
          preview_cached:true,preview_level:info.preview_level}] : [match];
        const key="local:"+name;
        installed.set(key,name);
        return [{name,...info,key,installed:name}];
      });
      notice.textContent=groups.length ? "本机通过 Anima 兼容性检查的文件 · "+groups.length+" 个" : "本地还没有兼容的 LoRA";
    }
    for (const files of groups.slice(0,discover ? count : groups.length)) results.append(card(files));
    if (discover && !groups.length && !message) results.append(el("p","hub-empty",query ?
      "没有匹配的公开版本，可换个关键词或选择「全部 Anima」。" : "本地暂未收录，按回车搜索 Civitai。"));
    updateButtons();
  }
  async function list(reset=false) {
    const seq=++generation;
    notice.textContent="读取本地 LoRA…";
    try {
      const revision=loraInventory.revision;
      const data=await hubRequest("/catalog");
      if (seq!==generation) return;
      catalog=data.items;
      localDetails=new Map(Object.entries(data.local_details || {}));
      loraInventory.publish(data.local,revision);
      installed.clear();
      remember(catalog);
      if (reset || !query) showLocal();
      draw();
    } catch(e) { if (seq===generation) notice.textContent=e.message; }
  }
  async function search(next=false,refresh=false) {
    const seq=++generation;
    const request=next ? query : requestValues();
    const q=request.scope==="artist" ? request.q : workIndex.remoteQuery(request.q);
    const matches=()=>request.q && request.scope!=="artist" ? workIndex.select(catalog,request.q) : [];
    if (!next) {
      showLocal();
      draw();
    }
    notice.textContent="正在查询 Civitai · 仅获取条目…";
    more.disabled=true;
    try {
      if (!catalog.length) {
        const data=await hubRequest("/catalog");
        if (seq!==generation) return;
        catalog=data.items;
        localDetails=new Map(Object.entries(data.local_details || {}));
        remember(catalog);
        showLocal();
        draw();
      }
      const data=await hubRequest("/search",{...request,q,cursor:next ? cursor : "",refresh});
      if (seq!==generation) return;
      query=request;
      const saved=matches();
      source=(saved.length ? "作品画风 + Civitai" : "Civitai")+(request.q ? " · "+request.q : "");
      cursor=data.cursor;
      message=data.notice;
      found=unique([...(next ? found : saved),...data.items]);
      catalog=unique([...catalog,...data.items]);
      remember(found);
      count=next ? count+12 : 12;
      if (!next) get("hubScroll").scrollTop=0;
      draw();
      if (current) artist(current);
    } catch(e) {
      if (seq===generation) {
        message=e.message+(found.length ? (next ? " 已保留之前的结果。" : " 已显示本地匹配结果。") : "");
        draw();
      }
    } finally { if (seq===generation) more.disabled=false; }
  }
  async function artist(tag,online=false) {
    current=tag;
    const seq=++artistSequence;
    const lookup=get("searchArtistLoras");
    lookup.disabled=online;
    artistStatus.textContent=online ? "正在直连搜索此画师…" : "正在查找本地关联…";
    if (!online) {
      artistList.replaceChildren();
      get("artistLoraCount").textContent="";
    }
    try {
      const data=online ? await hubRequest("/search",{artist:tag.id}) :
        await hubRequest("/catalog?artist="+encodeURIComponent(tag.id));
      if (seq!==artistSequence) return;
      const groups=group(data.items);
      remember(data.items);
      get("artistLoraCount").textContent=String(groups.length);
      artistStatus.textContent=data.notice || (groups.length ? "按标题、标签或触发词关联，非作者认证。" :
        online ? "没有找到名称可核对的公开 Anima 版本。" : "本地索引暂无匹配，可搜索 Civitai。");
      artistList.replaceChildren(...groups.map(files=>card(files,true)));
    } catch(e) { if (seq===artistSequence) artistStatus.textContent=e.message; }
    finally { if (seq===artistSequence) lookup.disabled=false; }
  }
  function closeArtist() {
    current=null;
    artistSequence++;
    artistList.replaceChildren();
  }
  get("searchArtistLoras").onclick=()=>{ if (current) artist(current,true); };
  function openHub(target) {
    dialog.showModal();
    view=target;
    more.disabled=false;
    get("hubScroll").scrollTop=0;
    draw();
    list();
    poll();
    (view==="works" ? workQuery : get("hubQuery")).focus();
  }
  function openWorks(key) {
    workFilter.value=workIndex.forWork(key) ? key : "";
    workQuery.value="";
    openHub("works");
  }
  function filterWorks() {
    get("hubScroll").scrollTop=0;
    draw();
  }
  function filterLocal() {
    if (view!=="find" || !catalog.length) return;
    generation++;
    more.disabled=false;
    get("hubScroll").scrollTop=0;
    showLocal();
    draw();
  }
  get("openLoras").onclick=()=>openHub("find");
  workQuery.oninput=filterWorks;
  workFilter.onchange=()=>{
    workQuery.value="";
    filterWorks();
  };
  get("hubQuery").oninput=filterLocal;
  get("hubScope").onchange=filterLocal;
  get("closeLoras").onclick=()=>dialog.close();
  get("hubSearch").onsubmit=e=>{e.preventDefault(); search();};
  for (const tab of tabs) tab.onclick=()=>{
    generation++;
    more.disabled=false;
    view=tab.dataset.view;
    get("hubScroll").scrollTop=0;
    draw();
    if (view==="jobs") { poll(); if (!catalog.length) list(); }
    else if (view==="local" || !catalog.length) list();
  };
  more.onclick=()=>{
    if (count<group(found).length) { count+=12; draw(); }
    else if (cursor) search(true);
  };
  get("hubRefresh").onclick=()=>{
    if (view==="jobs") poll();
    else if (view==="find" && query) search(false,true);
    else list(view==="find");
  };
  async function openLocal(name) {
    view="local";
    dialog.showModal();
    draw();
    await list();
    if (!dialog.open || view!=="local") return;
    const target=[...results.querySelectorAll(".lora-card")].find(box=>installed.get(box.dataset.key)===name);
    if (!target) return;
    target.tabIndex=-1;
    target.focus({preventScroll:true});
    target.scrollIntoView?.({block:"center"});
  }
  localControls.subscribe(updateButtons);
  loraInventory.subscribe(names=>{
    for (const [key,file] of installed) if (!names.includes(file)) installed.delete(key);
    remember([...catalog,...found]);
    if (dialog.open && view==="local") draw();
    else updateButtons();
  });
  const summary=({key,name,version,creator,installed,words,size,downloads})=>({key,name,version,creator,installed,words,size,downloads});
  async function readLocal(args,page) {
    const {scope="catalog",q=""}=args;
    const matches=name=>!q || filterKey(name).includes(filterKey(q));
    if (scope==="jobs") {
      const data=await hubRequest("/jobs");
      return page(data.items.filter(item=>matches(item.name || item.key || "")),args,
        ({id,key,status,downloaded,total,filename,name})=>({id,key,status,downloaded,total,filename,name}));
    }
    if (scope==="installed") {
      return page((await loraInventory.read(true)).filter(matches),args,filename=>({filename}));
    }
    const data=await hubRequest("/catalog");
    const rows=scope==="works" ? workIndex.select(data.items,q) :
      data.items.filter(item=>matches([item.name,item.version,item.creator,...(item.words || [])].join(" ")));
    return page(rows,args,summary);
  }
  const online=new Map();
  async function operate({action,job_id,key,filename,q,scope="any",sort="downloads",cursor=""},{current}) {
    if (action==="enable") {
      if (!filename) throw Error("缺少 LoRA 文件名");
      await enable(filename);
      return {filename};
    }
    if (action==="manage_key") {
      if (!dialog.open) openHub("local");
      await manageKey.onclick();
      return {dialog:authDialog.open};
    }
    if (action==="reveal") {
      if (!filename || !(await loraInventory.read()).includes(filename)) throw Error("未知本地文件");
      current();
      await hubRequest("/reveal",{filename});
      return {filename};
    }
    if (action==="search_online") {
      if (!q?.trim()) throw Error("请提供检索词");
      const data=await hubRequest("/search",{q,scope,sort,cursor,refresh:false});
      if (!cursor) online.clear();
      for (const item of data.items) online.set(item.key,item);
      while (online.size>200) online.delete(online.keys().next().value);
      return {items:data.items.map(summary),cursor:data.cursor || ""};
    }
    if (action==="download" || action==="import") {
      const item=online.get(key) || (await hubRequest("/catalog")).items.find(item=>item.key===key);
      if (!key || !item) throw Error("请从 LoRA 目录选择版本");
      current();
      if (action==="import") {
        chooseFile(item);
        return {requires_file_picker:true};
      }
      remember([item]);
      return run(item,undefined,true);
    }
    const list=(await hubRequest("/jobs")).items;
    current();
    if (action==="clear_failed") {
      const ids=list.filter(j=>j.status==="failed").map(j=>j.id);
      return ids.length ? dismiss(ids,true,{},true) : {removed:0};
    }
    if (!job_id || !list.some(j=>j.id===job_id)) throw Error("未找到下载任务");
    if (action==="dismiss") return dismiss([job_id],false,{},true);
    if (action!=="cancel") throw Error("未知下载操作");
    await hubRequest("/jobs/"+encodeURIComponent(job_id)+"/cancel",{});
    auto.delete(job_id);
    poll();
    return {job_id};
  }
  return {artist,closeArtist,openLocal,openWorks,openHub,readLocal,operate};
})();
