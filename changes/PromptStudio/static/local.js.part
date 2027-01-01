"use strict";
// References only the symbols shipped with this page.
function studioIcon(name) {
  return '<svg aria-hidden="true" class="ic" viewBox="0 0 24 24"><use href="#i-' + name + '"/></svg>';
}
// Compatible filenames are owned by the scanner, never by a draft or a view.
// A scan started before a newer catalogue response cannot roll the list back.
const loraInventory = (() => {
  const changed=studioSignal();
  let names=Object.freeze([]), ready=false, revision=0, pending=null;
  function publish(items,expected=revision) {
    if (expected!==revision) return names;
    if (!Array.isArray(items) || !items.every(x=>typeof x==="string" && x)) throw Error("本地 LoRA 列表无效");
    const next=[...new Set(items)];
    const different=!ready || next.length!==names.length || next.some((name,i)=>name!==names[i]);
    revision++;
    pending=null;
    ready=true;
    if (different) {
      names=Object.freeze(next);
      changed.emit(names);
    }
    return names;
  }
  function read(force=false) {
    if (pending) return pending;
    if (!force && ready) return Promise.resolve(names);
    const version=revision;
    const request=api("/api/loras",{cache:"no-store"})
      .then(data=>publish(data.items,version))
      .catch(error=>{if (version!==revision) return names; throw error;})
      .finally(()=>{if (pending===request) pending=null;});
    pending=request;
    return pending;
  }
  return {read,publish,subscribe:changed.subscribe,get names(){return names;},
    get revision(){return revision;},get ready(){return ready;}};
})();

function checkedLoras(items,available=null) {
  if (!Array.isArray(items)) throw Error("LoRA 列表无效");
  const seen=new Set(), max=generationRules.weightMax;
  return items.map(item=>{
    const {name,enabled=true,strength_model=1}=item || {};
    if (typeof name!=="string" || !name || seen.has(name) || typeof enabled!=="boolean")
      throw Error("LoRA 记录异常 · "+name);
    if (!Number.isFinite(strength_model) || Math.abs(strength_model)>max)
      throw Error("LoRA 权重需在 -"+max+" 至 "+max+" 之间。");
    if (available && !available.includes(name)) throw Error("本机缺少或不兼容的 LoRA · "+name);
    seen.add(name);
    return {name,enabled,strength_model};
  });
}

// The creation panel and a queued task have separate state and persistence.
// Their control behaviour, numeric bounds and buttons must stay identical.
function bindSeedFields(seed,lock,dice,notify) {
  function setSeed(value) {
    seed.value=value;
    lock.checked=true;
    notify();
  }
  function roll() {
    const random=crypto.getRandomValues(new BigUint64Array(1))[0] & 0x7fffffffffffffffn;
    setSeed(String(random));
  }
  lock.onchange=()=>{
    if (lock.checked && !seed.value.trim()) return roll();
    notify();
  };
  seed.oninput=()=>{
    lock.checked=Boolean(seed.value.trim());
    notify();
  };
  dice.onclick=roll;
  return setSeed;
}

function bindCountStepper(field,notify) {
  const [less,more]=field.closest(".count-stepper").querySelectorAll("button");
  for (const [button,delta] of [[less,-1],[more,1]]) {
    button.onclick=()=>{
      const max=Number(field.max) || Number.MAX_SAFE_INTEGER;
      field.value=String(Math.min(max,Math.max(1,(Math.trunc(field.value) || 0)+delta)));
      notify();
    };
  }
  field.addEventListener("input",notify);
}

const loraLabel=name=>name.replace(/\.safetensors$/i,"");
function loraControlRow(item,notify,remove) {
  const row=document.createElement("div");
  row.className="lora-row";
  const toggle=document.createElement("input");
  toggle.type="checkbox";
  toggle.checked=item.enabled!==false;
  toggle.disabled=!remove;
  toggle.setAttribute("aria-label","启用 "+item.name);
  const title=document.createElement("span");
  title.className="lora-title";
  title.textContent=loraLabel(item.name);
  title.title=item.name;
  const weight=document.createElement("input");
  weight.type="number"; weight.min=String(-generationRules.weightMax); weight.max=String(generationRules.weightMax); weight.step="0.05";
  weight.setAttribute("aria-label",item.name+" 权重");
  weight.title="模型权重";
  weight.value=String(item.strength_model ?? 1);
  weight.readOnly=!remove;
  const sync=()=>{
    weight.disabled=!toggle.checked;
    row.classList.toggle("inactive",!toggle.checked);
  };
  weight.oninput=()=>{
    if (weight.value.trim() && Number.isFinite(Number(weight.value))) {
      item.strength_model=Number(weight.value);
      notify(false);
    }
  };
  weight.onblur=()=>{ if (!weight.value) weight.value=String(item.strength_model ?? 1); };
  toggle.onchange=()=>{
    item.enabled=toggle.checked;
    sync();
    notify(true);
  };
  sync();
  row.append(toggle,title,weight);
  if (remove) {
    const drop=document.createElement("button");
    drop.type="button";
    drop.className="icon"; drop.innerHTML=studioIcon("close");
    drop.title="移除"; drop.setAttribute("aria-label","移除 "+item.name);
    drop.onclick=remove;
    row.append(drop);
  }
  return row;
}

const localControls = (() => {
  const get = id => document.getElementById(id);
  const seed = get("seedValue"), lock = get("lockSeed"), list = get("loraRows");
  const choice = get("loraChoice"), note = get("loraMessage"), panel = get("loraPanel");
  let mode = "base", stack = [];
  const changes=studioSignal();
  try {
    const saved = JSON.parse(localStorage.getItem("anima.local.v1") || "{}");
    stack = checkedLoras(saved.stack || []);
    seed.value = saved.seed ?? "";
    lock.checked = Boolean(saved.fixed && seed.value);
  } catch {}
  function persist(notify=true) {
    try {
      localStorage.setItem("anima.local.v1", JSON.stringify({stack, fixed:lock.checked, seed:seed.value}));
    } catch {}
    studioDraft.schedule();
    if (notify) changes.emit();
  }
  const setSeed=bindSeedFields(seed,lock,get("rollSeed"),()=>persist(false));
  function render() {
    const files=loraInventory.names;
    list.replaceChildren();
    for (const item of stack) {
      list.append(loraControlRow(item,persist,()=>{
        stack=stack.filter(x=>x!==item);
        persist();
        render();
      }));
    }
    const free=files.filter(name=>!stack.some(x=>x.name===name));
    const option=(text,value)=>{
      const el=document.createElement("option");
      el.textContent=text;
      el.value=value;
      return el;
    };
    choice.replaceChildren(...free.map(name=>option(loraLabel(name),name)));
    choice.disabled=get("addLora").disabled=!free.length;
    if (!free.length) choice.append(option(files.length?"全部已添加":"暂无兼容 LoRA",""));
    note.textContent=stack.some(x=>x.enabled && x.name.includes("turbo-lora"))
      ? "Turbo 已启用，建议 8 步、CFG 1。"
      : "从 Anima / LoRA 读取兼容模型。勾选启用，右侧数字调节权重。";
    const missing=stack.filter(x=>!files.includes(x.name));
    if (loraInventory.ready && missing.length) note.textContent="本机缺少或不兼容，请移除或重新导入 · "+missing.map(x=>x.name).join("、");
  }
  loraInventory.subscribe(render);
  async function scan(){
    note.textContent="正在扫描本地 LoRA…";
    try {
      const before=loraInventory.names;
      if (before===await loraInventory.read(true)) render();
      return true;
    } catch (e){note.textContent="读取失败，请点刷新列表。"+e.message;return false;}
  }
  get("scanLoras").onclick=scan;
  get("addLora").onclick=()=>{
    if (!loraInventory.names.includes(choice.value) || stack.some(x=>x.name===choice.value)) return;
    stack.push({name:choice.value, enabled:true,strength_model:1});
    persist();
    render();
  };
  return {
    setSeed,subscribe:changes.subscribe,
    snapshot() {
      return {mode,seed:seed.value,locked:lock.checked,stack:stack.map(item=>({...item}))};
    },
    async forWork(workflow) {
      const next = {...this.snapshot(),mode:workflow.id,seed:String(workflow.seed),locked:true};
      if (workflow.id==="base" && !workflow.loras.length) return next;
      const items=checkedLoras(workflow.loras,await loraInventory.read(true));
      if (workflow.id==="custom") next.stack=items;
      return next;
    },
    restore(snapshot) {
      stack=checkedLoras(snapshot.stack);
      mode=snapshot.mode;
      seed.value=snapshot.seed;
      lock.checked=snapshot.locked;
      panel.hidden=mode!=="custom";
      persist();
      render();
      if (mode==="custom" && !loraInventory.ready) scan();
    },
    restoreSeed(value, fixed) {
      seed.value = value;
      lock.checked = fixed;
      persist(false);
    },
    workspaceLoras() {
      return mode === "custom" ? stack.map(({name,enabled,strength_model})=>({name,enabled,strength_model})) : [];
    },
    setMode(id) {
      mode=id;
      panel.hidden=id!=="custom";
      changes.emit();
      if(id==="custom") scan();
    },
    async enable(name) {
      if (!await scan() || !loraInventory.names.includes(name)) throw Error("该文件未通过本机 Anima 兼容性检查");
      const current=stack.find(item=>item.name===name);
      if (current) current.enabled=true;
      else stack.push({name,enabled:true,strength_model:1});
      mode="custom";
      panel.hidden=false;
      persist();
      render();
    },
    isEnabled(name) {
      return mode==="custom" && stack.some(item=>item.name===name && item.enabled);
    },
    payload() {
      const value=seed.value.trim();
      if (lock.checked && !generationRules.validSeed(value))
        throw Error("请输入 0 至 "+generationRules.seedMax+" 之间的整数 Seed。");
      if(mode==="custom" && !loraInventory.ready) throw Error("请等待本地 LoRA 列表加载完成。");
      return {seed:lock.checked ? value : null,loras:mode==="custom" ? checkedLoras(stack,loraInventory.names) : []};
    }
  };
})();
