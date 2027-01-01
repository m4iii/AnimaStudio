"use strict";

// This form owns a detached snapshot. Never borrow the main editor's inputs,
// LoRA stack, random preview or draft storage to edit a job.
const queueEditor=(()=>{
  const dialog=byId("queuePromptDialog"), body=byId("queuePromptBody"), message=byId("queuePromptStatus");
  const save=byId("queuePromptSave"), close=byId("queuePromptClose"), confirm=byId("queueEditConfirm");
  const done=byId("queuePromptConfirm"), keep=byId("queueEditKeep"), cancel=byId("queueEditCancel");
  const discard=byId("queueEditDiscard"), commitButton=byId("queueEditCommit");
  const headers={"X-Anima-Studio":"queue"};
  let session=null;

  function el(tag,cls="",text) {
    const result=document.createElement(tag);
    if (cls) result.className=cls;
    if (text!=null) result.textContent=text;
    return result;
  }
  function button(text,icon) {
    const control=el("button","quiet");
    control.type="button";
    if (icon) control.innerHTML=studioIcon(icon);
    if (text) control.append(el("span","",text));
    return control;
  }
  function iconButton(title,icon) {
    const node=button("",icon);
    node.className="icon";
    node.title=title;
    node.setAttribute("aria-label",title);
    return node;
  }
  function section(title,parent) {
    const block=el("section"), line=el("div","line");
    line.append(el("h2","",title));
    block.append(line);
    parent.append(block);
    return block;
  }
  function fold(parent,title) {
    const details=el("details","queue-fold"), summary=el("summary","",title);
    const arrow=el("span");
    arrow.innerHTML=studioIcon("down");
    summary.append(arrow.firstElementChild);
    details.append(summary);
    parent.append(details);
    return details;
  }
  function input(name,value,type="text") {
    const field=el(type==="textarea" ? "textarea" : "input");
    if (type==="checkbox") {
      field.type=type;
      field.checked=!!value;
    } else {
      if (type!=="textarea") field.type=type;
      field.value=value ?? "";
    }
    field.setAttribute("aria-label",name);
    return field;
  }
  function number(name,value,min,max,step="1") {
    const field=input(name,value,"number");
    field.min=String(min);
    field.max=String(max);
    field.step=step;
    field.required=true;
    return field;
  }
  function choice(name,items,value) {
    const select=el("select");
    select.setAttribute("aria-label",name);
    for (const [id,title] of items) {
      const option=el("option","",title);
      option.value=id;
      option.selected=id===value;
      select.append(option);
    }
    return select;
  }
  function field(parent,title,control,cls="") {
    const label=el("label",control.type==="checkbox" ? "queue-check" : "queue-field "+cls);
    const caption=el("span","",title);
    if (control.type==="checkbox") label.append(control,caption);
    else label.append(caption,control);
    parent.append(label);
    return control;
  }
  function safeNumber(control) {
    return control.value.trim()==="" ? null : Number(control.value);
  }
  function copyControl(block,label,getText,source) {
    const copy=button(label,"copy"), caption=copy.querySelector("span");
    copy.className="icon queue-copy";
    copy.title=label;
    copy.setAttribute("aria-label",label);
    caption.setAttribute("aria-live","polite");
    let timer;
    copy.onclick=()=>copyPromptText(getText(),msg=>{
      clearTimeout(timer);
      caption.textContent=msg;
      copy.classList.add("feedback");
      timer=setTimeout(()=>{caption.textContent=label;copy.classList.remove("feedback");},1600);
      if (msg==="请手动复制" && block.isConnected) {
        let raw=source;
        if (!raw || raw.hidden || raw.value!==getText()) {
          raw=block.querySelector(".queue-copy-text") || input("提示词原文",getText(),"textarea");
          raw.className="queue-copy-text";
          raw.readOnly=true;
          raw.value=getText();
          block.append(raw);
        }
        raw.focus();
        raw.select?.();
      }
    },"请手动复制");
    block.firstElementChild.append(copy);
    return copy;
  }

  function form(entry,record,view) {
    const {job,random}=entry, p=entry.payload, readers=new Map();
    const promptViews=new Map();
    const editable=record.editable;
    const bind=(name,control,get=()=>control.value)=>{
      control.name=name;
      readers.set(name,get);
      return control;
    };
    const numberFields=new Map();
    const bindNumber=(name,control)=>{
      numberFields.set(name,control);
      return bind(name,control,()=>safeNumber(control));
    };
    const bindCheck=(name,control)=>bind(name,control,()=>control.checked);
    const workflowId=p.workflow_id || p.workflow || state.workflows[0]?.id || "";
    const options=state.workflows.map(w=>[w.id,w.label || w.id]);
    if (!options.some(([id])=>id===workflowId)) options.push([workflowId,workflowId || "默认工作流"]);
    const workflow=bind("workflow_id",choice("工作流",options,workflowId));
    const profile=()=>state.workflows.find(w=>w.id===workflow.value);
    const defaults=profile()?.defaults || {};
    const prompts=el("div","queue-content"), settings=el("div","queue-params");
    body.append(prompts,settings);
    const controls=section("生成设置",settings);
    const selectBox=(select,icon)=>{
      const box=el("label","box-select");
      if (icon) box.innerHTML=studioIcon(icon);
      const down=el("span");
      down.innerHTML=studioIcon("down");
      box.append(select,down.firstElementChild);
      return box;
    };
    controls.append(selectBox(workflow,"layers"));
    const grid=el("div","numbers size");
    for (const [key,name,value,original] of [
      ["image_width","宽度",job.width ?? defaults.width ?? state.imageSize.width,els.imageWidthInput],
      ["image_height","高度",job.height ?? defaults.height ?? state.imageSize.height,els.imageHeightInput],
      ["steps","步数",defaults.steps ?? state.sampling.steps,els.stepsInput],
      ["cfg","CFG",defaults.cfg ?? state.sampling.cfg,els.cfgInput]
    ]) {
      const control=number(name,p[key] ?? value,original.min,original.max,original.getAttribute("step") || "1");
      const label=el("label","",name);
      label.append(bindNumber(key,control));
      grid.append(label);
    }
    controls.append(grid);
    const seed=input("种子值",p.seed==="random" ? "" : p.seed);
    seed.placeholder="每次随机";
    seed.inputMode="numeric";
    seed.autocomplete="off";
    seed.maxLength=20;
    const seedRow=el("div","seed"), seedBox=el("div","seed-input");
    const fixed=field(seedRow,"固定 Seed",input("固定 Seed",!!seed.value,"checkbox"));
    const dice=iconButton("生成新种子并锁定","dice");
    bindSeedFields(seed,fixed,dice,changed);
    bind("seed",seed,()=>fixed.checked ? seed.value.trim() : null);
    dice.hidden=!editable;
    seedBox.append(seed,dice);
    seedRow.append(seedBox);
    controls.append(seedRow);

    const dispatch=el("div","manual-toolbar");
    const maxCount=random ? Number.MAX_SAFE_INTEGER : state.manualLimit || 100;
    const count=bindNumber("count",number("生成张数",job.total,1,maxCount));
    const amount=el("div","run-count"), stepper=el("div","count-stepper");
    const less=iconButton("减少生成张数","minus"), more=iconButton("增加生成张数","plus");
    const submit=bindCheck("submit_to_comfyui",input("提交到 ComfyUI",p.submit_to_comfyui ?? !job.saving_only,"checkbox"));
    const setLimits=()=>{
      less.disabled=Number(count.value)<=1;
      more.disabled=Number(count.value)>=maxCount;
    };
    stepper.append(less,count,more);
    amount.append(el("span","","生成张数"),stepper);
    dispatch.append(amount);
    field(dispatch,"提交到 ComfyUI",submit);
    controls.append(dispatch);
    less.hidden=more.hidden=!editable;
    bindCountStepper(count,()=>{setLimits();changed();});
    setLimits();

    const components=fold(controls,"模型与采样"), specs=el("dl","queue-specs");
    components.append(specs);
    const adapters=section("LoRA",settings), stack=el("div","queue-adapters");
    const rescan=iconButton("刷新本地 LoRA","refresh");
    adapters.firstElementChild.append(rescan);
    adapters.append(stack);
    const local=(p.loras || []).map(item=>({...item}));
    readers.set("loras",()=>workflow.value==="custom" ? local : []);
    const addRow=el("div","lora-tools queue-add-adapter"), add=button("添加","plus");
    let chooser;
    const redrawAdapters=()=>{
      const option=profile(), custom=workflow.value==="custom";
      specs.replaceChildren();
      for (const [id,title] of Object.entries({unet_name:"模型",weight_dtype:"权重精度",sampler_name:"采样器",
          scheduler:"调度器",denoise:"降噪",clip_name:"文本编码器",type:"编码器类型",vae_name:"VAE"})) {
        const v=option?.components?.[id];
        if (v!=null) specs.append(el("dt","",title),el("dd","",v));
      }
      components.hidden=!specs.childElementCount;
      const items=custom ? local : option?.preset_loras || [];
      stack.replaceChildren();
      const canEdit=custom && record.editable;
      adapters.hidden=!items.length && !canEdit;
      for (const item of items) {
        const row=loraControlRow(item,changed,canEdit ? ()=>{
          local.splice(local.indexOf(item),1);
          redrawAdapters();
          changed();
        } : null);
        row.classList.add("queue-adapter");
        stack.append(row);
      }
      addRow.hidden=rescan.hidden=!canEdit;
      if (canEdit) {
        const choices=loraInventory.names.filter(n=>!local.some(item=>item.name===n));
        chooser=choice("添加 LoRA",choices.map(n=>[n,loraLabel(n)]),choices[0]);
        add.disabled=!choices.length;
        if (!choices.length) addRow.replaceChildren(el("span","queue-meta",loraInventory.ready ? "暂无可添加的 LoRA" : "正在读取本地 LoRA…"));
        else addRow.replaceChildren(selectBox(chooser),add);
      }
    };
    adapters.append(addRow);
    add.onclick=()=>{
      if (!chooser?.value || local.some(item=>item.name===chooser.value)) return;
      local.push({name:chooser.value,enabled:true,strength_model:1});
      redrawAdapters();
      changed();
    };
    const scan=async force=>{
      rescan.disabled=true;
      try {
        await loraInventory.read(force);
        if (record===session && record.editable) redrawAdapters();
      } catch {
        if (record===session && record.editable) addRow.textContent="无法读取本地 LoRA，请重试";
      } finally { rescan.disabled=false; }
    };
    rescan.onclick=()=>scan(true);
    redrawAdapters();
    if (editable && !loraInventory.ready && options.some(([id])=>id==="custom")) scan(false);

    const promptKey=random ? "base_prompt" : "final_prompt";
    const source=p[promptKey] ?? [p.raw_prefix,tagPromptValues(p.tags || p.fixed_tags || []),p.extra_direction]
      .flat().filter(Boolean).join(", ");
    const positive=bind(promptKey,input(random ? "基础提示词" : "正向提示词",source,"textarea"));
    const negative=input("负向提示词",entry.negative || "","textarea");
    const boundaries=[];
    let inherited=p.negative_prompt==null;
    bind("negative_prompt",negative,()=>inherited ? null : negative.value);

    // A chip represents one occurrence, including its exact weight and escapes.
    // Both views edit the same textarea, so toggling views never rewrites the prompt.
    function promptBlock(name,control,kind,{copyLabel,onEdit,beforeRemove,readonly=false,trial=false}={}) {
      const block=section(name,prompts), line=block.firstElementChild;
      const total=el("span","queue-total"), tabs=el("div","segmented");
      const tags=el("div","queue-tags "+kind);
      const words=el("button","","词条"), text=el("button","","原文");
      line.firstElementChild.append(total);
      words.type=text.type="button";
      tabs.setAttribute("role","group");
      tabs.setAttribute("aria-label",name+"显示方式");
      tabs.append(words,text);
      line.append(tabs);
      tags.setAttribute("role","list");
      tags.setAttribute("aria-label",name);
      control.rows=5;
      control.spellcheck=false;
      control.readOnly=!editable || readonly || trial;
      const copy=copyLabel && (editable || control.value) ? copyControl(block,copyLabel,()=>control.value,control) : null;
      const showText=raw=>{
        control.hidden=!raw;
        tags.hidden=raw;
        text.setAttribute("aria-pressed",String(raw));
        words.setAttribute("aria-pressed",String(!raw));
      };
      words.onclick=()=>{
        if (!tags.hidden) return;
        showText(false);
        draw();
      };
      text.onclick=()=>{showText(true);control.focus();};
      block.append(tags,control);
      function draw() {
        block.querySelector(".queue-copy-text")?.remove();
        const fields=visiblePromptFields(control.value);
        if (copy) copy.hidden=!control.value.trim();
        total.textContent=fields.length;
        if (tags.hidden) return;
        const y=tags.scrollTop;
        const chips=document.createDocumentFragment();
        for (const [index,{part}] of fields.entries()) {
          const remove=record.editable && !readonly ? event=>{
            if (record!==session || !record.editable || record.saving) return;
            if (trial && fields.length===1) return status("首张试搭至少保留一个词条。",true);
            beforeRemove?.(index,fields);
            control.value=joinPromptFields(fields.filter((_,i)=>i!==index));
            onEdit?.();
            draw();
            changed();
            if (event.detail===0) {
              const target=tags.children[Math.min(index,tags.childElementCount-1)];
              (target?.querySelector("button") || text).focus({preventScroll:true});
            }
          } : null;
          const chip=promptWordChip(part.trim(),entry.labels,"移除 ",remove);
          chip.setAttribute("role","listitem");
          chips.append(chip);
        }
        if (!fields.length) {
          const empty=el("span","queue-meta","暂无词条");
          if (record.editable && !control.readOnly) {
            const write=button("添加词条","plus");
            write.onclick=text.onclick;
            empty.replaceChildren(write);
          }
          chips.append(empty);
        }
        tags.replaceChildren(chips);
        tags.scrollTop=y;
      }
      control.addEventListener("input",()=>{onEdit?.();draw();});
      const old=view?.prompts.get(name);
      showText(old?.raw ?? false);
      draw();
      const visiblePane=()=>control.hidden ? tags : control;
      if (old) visiblePane().scrollTop=old.top;
      promptViews.set(name,()=>({raw:!control.hidden,top:visiblePane().scrollTop}));
      return {block,draw,line};
    }

    let trial, trialIndices, trialRemoved=[];
    if (entry.trial) {
      const preview=input("首张试搭提示词",p.queue_preview,"textarea");
      trialIndices=visiblePromptFields(preview.value).map((_,index)=>index);
      trial=promptBlock("首张试搭",preview,"queue-positive",{
        copyLabel:"复制最终提示词",trial:true,readonly:!p.random_plan_seed || !state.taskQueuePreviewEdit,
        beforeRemove:index=>trialRemoved.push(...trialIndices.splice(index,1))
      }).block;
    }
    const positiveClass=trial ? "queue-base" : "queue-positive";
    const pos=promptBlock(random ? "基础提示词" : "正向提示词",positive,positiveClass,{
      copyLabel:random ? "复制基础提示词" : "复制最终提示词",
      beforeRemove:(index,fields)=>boundaries.forEach(b=>b.remove(index,fields)),
      onEdit:()=>boundaries.forEach(b=>b.sync())
    });
    const parts=fold(pos.block,"提示词前缀与补充描述");
    const trim=value=>(value || "").replace(/^[,，\s]+|[,，\s]+$/g,"");
    for (const [key,title,head] of [["raw_prefix","提示词前缀",true],["extra_direction","补充描述",false]]) {
      const box=bind(key,input(title,p[key],"textarea"));
      box.rows=2;
      field(parts,title,box);
      let prev=trim(box.value);
      const matches=()=>{
        const text=positive.value.trim();
        if (!prev) return true;
        return head ? text.startsWith(prev) && /^[^\S\n]*(?:[,，\n]|$)/.test(text.slice(prev.length)) :
          text.endsWith(prev) && /(?:^|[,，\n])[^\S\n]*$/.test(text.slice(0,-prev.length));
      };
      box.readOnly=!editable || !matches();
      box.addEventListener("input",()=>{
        if (!matches()) return;
        const text=positive.value.trim(), middle=!prev ? text : head ? text.slice(prev.length) : text.slice(0,-prev.length);
        prev=trim(box.value);
        positive.value=(head ? [prev,trim(middle)] : [trim(middle),prev]).filter(Boolean).join(", ");
        pos.draw();
      });
      boundaries.push({
        remove(index,fields) {
          if (!prev || !matches()) return;
          const own=visiblePromptFields(box.value), at=head ? index : index-(fields.length-own.length);
          if (at>=0 && at<own.length) prev=box.value=joinPromptFields(own.filter((_,i)=>i!==at));
        },
        sync() {
          if (positive.value===source) {
            box.value=p[key] || "";
            prev=trim(box.value);
            box.readOnly=!editable || !matches();
          } else if (prev && !matches()) { prev=box.value=""; box.readOnly=!editable; }
        }
      });
    }
    if (random) {
      const extra=bind("random_extra",input("随机补充描述",p.random_extra,"textarea"));
      promptBlock("随机补充描述",extra,positiveClass);
    }
    const reset=iconButton("恢复工作流默认负向提示词","undo");
    const neg=promptBlock("负向提示词",negative,"queue-negative",{
      copyLabel:"复制负向提示词",onEdit:()=>{
        inherited=p.negative_prompt==null && negative.value===(state.negativeDefaults[workflow.value] ?? "");
        reset.disabled=inherited;
      }
    });
    neg.line.insertBefore(reset,neg.line.querySelector(".queue-copy"));
    reset.hidden=!editable;
    reset.disabled=inherited;
    const restoreDefault=()=>{
      inherited=true;
      negative.value=state.negativeDefaults[workflow.value] ?? "";
      reset.disabled=true;
      neg.draw();
      changed();
    };
    reset.onclick=restoreDefault;
    workflow.onchange=()=>{redrawAdapters();if (inherited) restoreDefault();};
    if (random) mixFields(p,bind,bindNumber,readers,settings);
    const note=trial && el("p","queue-meta","搭配条件已修改，首张将重新抽取。");
    if (note) { note.hidden=true; trial.after(note); }
    const redrawTrial=changes=>Object.keys(changes).some(key=>!["image_width","image_height","steps","cfg","count",
      "seed","loras","submit_to_comfyui","preview_remove"].includes(key));
    const initial=new Map([...readers].map(([k,read])=>[k,JSON.stringify(read())]));
    function patch() {
      const changes={};
      for (const [k,read] of readers) {
        const value=read();
        if (initial.get(k)!==JSON.stringify(value)) changes[k]=value;
      }
      if (changes.workflow_id && workflow.value!=="custom") changes.loras=[];
      if (trialRemoved.length && !redrawTrial(changes)) changes.preview_remove=trialRemoved.slice();
      return changes;
    }
    function confirmationText(changes) {
      // Compare with the snapshot that opened this editor, including inherited defaults.
      const keys=Object.keys(changes);
      const field=keys.length===1 && numberFields.get(keys[0]);
      const fallback="保存后将使用新参数，排队位置不变。";
      if (!field) return fallback;
      const before=JSON.parse(initial.get(field.name)), after=changes[field.name];
      if (!Number.isFinite(before) || !Number.isFinite(after) || before===after) return fallback;
      const label=field.getAttribute("aria-label");
      return (label==="CFG" ? "CFG " : label)+"将从 "+before+" 改为 "+after+"。";
    }
    function refresh(changes) {
      if (trial) {
        trial.hidden=redrawTrial(changes);
        note.hidden=!trial.hidden;
      }
    }
    function validate(changes) {
      for (const control of body.querySelectorAll("input[type=number]")) {
        if (control.readOnly || control.disabled || control.closest("[hidden]")) continue;
        const n=safeNumber(control);
        if (!Number.isFinite(n) || n<Number(control.min) || n>Number(control.max) ||
            (control.name!=="cfg" && !control.closest(".lora-row") && !Number.isSafeInteger(n))) {
          if (control.closest("details")) control.closest("details").open=true;
          control.focus();
          throw Error("请检查"+control.getAttribute("aria-label")+"，范围为 "+control.min+" 至 "+control.max);
        }
      }
      if (fixed.checked && !generationRules.validSeed(seed.value.trim())) {
        seed.focus();
        throw Error("Seed 须为 0 至 "+generationRules.seedMax+" 之间的整数，留空为随机。");
      }
      if (!random && !submit.checked && Number(count.value)>1) throw Error("批量生成需要勾选提交到 ComfyUI");
      if (changes.loras) checkedLoras(changes.loras,loraInventory.ready ? loraInventory.names : null);
    }
    function lock() {
      for (const element of body.querySelectorAll("select, input, textarea, .queue-params button, .queue-tags button")) {
        if (element.matches('textarea,input:not([type="checkbox"])')) element.readOnly=true;
        else element.disabled=true;
      }
      reset.disabled=true;
    }
    // Saving in place refreshes the editable snapshot, not the user's view.
    const folds=()=>[...body.querySelectorAll(".queue-fold")];
    function captureView() {
      return {
        prompts:new Map([...promptViews].map(([name,read])=>[name,read()])),
        folds:new Set(folds().filter(d=>d.open).map(d=>d.firstElementChild.textContent)),
        body:body.scrollTop, promptsTop:prompts.scrollTop, settingsTop:settings.scrollTop
      };
    }
    if (view) {
      for (const d of folds()) d.open=view.folds.has(d.firstElementChild.textContent);
      prompts.scrollTop=view.promptsTop;
      settings.scrollTop=view.settingsTop;
      body.scrollTop=view.body;
    }
    if (!editable) lock();
    return {patch,validate,lock,refresh,confirmationText,captureView};
  }

  function mixFields(p,bind,bindNumber,readers,settings) {
    const block=section("随机搭配",settings), grid=el("div","queue-fields");
    block.append(grid);
    const groups={artist:"画师",character:"角色",scene:"场景",style:"风格",lighting:"光照",composition:"构图"};
    for (const [id,label] of Object.entries(groups)) {
      const origin=byId("mix-"+id), key=id+"_count";
      if (!origin && !(key in p)) continue;
      field(grid,label,bindNumber(key,number(label,p[key] ?? 0,0,origin?.getAttribute("max") || 1)));
    }
    field(grid,"词条上限",bindNumber("random_limit",number("词条上限",p.random_limit ?? 48,8,120)));
    for (const [group,title] of [["clothing","服装部位"],["action","动作范围"]]) {
      const key=group+"_parts", line=el("div","queue-parts");
      line.append(el("strong","",title));
      const choices=[...document.querySelectorAll("#row-"+group+" [data-part]")];
      const current=p[key] || choices.slice(0,p[group+"_count"] || 0).map(b=>b.dataset.part);
      const inputs=choices.map(b=>{
        const label=b.textContent.trim();
        return [b.dataset.part,field(line,label,input(label,current.includes(b.dataset.part),"checkbox"))];
      });
      const selected=()=>inputs.filter(([,box])=>box.checked).map(([id])=>id);
      readers.set(key,selected);
      readers.set(group+"_count",()=>selected().length);
      block.append(line);
      if (group==="clothing") {
        const prefs=el("div","queue-wear"), selects={};
        for (const [id,key,label] of [["wearStyle","style","衣着"],["wearLegs","legs","腿袜"],["wearFeet","feet","鞋履"]]) {
          const options=[...byId(id).querySelectorAll("option")].map(o=>[o.value,o.textContent]);
          selects[key]=field(prefs,label,choice(label,options,p.outfit?.[key] || options[0][0]));
        }
        const update=()=>{prefs.hidden=!selected().length;};
        readers.set("outfit",()=>Object.fromEntries(Object.entries(selects).map(([key,control])=>[key,control.value])));
        line.onchange=update;
        block.append(prefs);
        update();
      }
    }
    const filters=fold(block,"搜索与筛选");
    const queries={}, selected={};
    for (const [id,label] of Object.entries({...groups,clothing:"服装",action:"动作"})) {
      if (!byId("mix-"+id) && !p.random_queries?.[id] && !p.random_filters?.[id]) continue;
      queries[id]=field(filters,label,input(label+"搜索词",p.random_queries?.[id]));
      selected[id]=(p.random_filters?.[id] || []).map(value=>
        [value,field(filters,value,input(value,true,"checkbox"))]);
    }
    readers.set("random_queries",()=>Object.fromEntries(Object.entries(queries)
      .map(([id,box])=>[id,box.value.trim()]).filter(([,value])=>value)));
    readers.set("random_filters",()=>Object.fromEntries(Object.entries(selected)
      .map(([id,items])=>[id,items.filter(([,box])=>box.checked).map(([key])=>key)]).filter(([,items])=>items.length)));
  }

  function dirty() { return session?.form && Object.keys(session.form.patch()).length>0; }
  window.addEventListener("beforeunload",event=>{
    if (!dialog.open || !dirty()) return;
    event.preventDefault();
    event.returnValue=true;
  });
  function status(text="",error=false) {
    message.textContent=text;
    message.classList.toggle("error-text",error);
  }
  function showActions(editable) {
    save.hidden=!editable;
    save.disabled=true;
    done.textContent=editable ? "确认" : "关闭";
    done.setAttribute("aria-keyshortcuts",editable ? "Control+Enter" : "Escape");
    done.setAttribute("aria-description",editable ? "保存并关闭" : "关闭");
  }
  function changed() {
    if (!session?.form || !session.editable || session.saving) return;
    const changes=session.form.patch();
    save.disabled=!Object.keys(changes).length;
    session.form.refresh(changes);
    status();
  }
  body.addEventListener("input",changed);
  body.addEventListener("change",changed);

  function updateConfirmation(changes) {
    const canSave=session.editable;
    byId("queueEditConfirmTitle").textContent=canSave ? "保存任务 #"+session.job.number+" 的修改？" : "放弃修改？";
    byId("queueEditConfirmText").textContent=canSave ?
      session.form.confirmationText(changes) :
      "任务 #"+session.job.number+" 已无法保存。关闭后将丢失本次修改。";
    const label=canSave ? "取消关闭，继续编辑" : "返回查看";
    keep.setAttribute("aria-label",label);
    commitButton.hidden=!canSave;
    discard.classList.toggle("confirm-danger",!canSave);
  }
  function dismiss() {
    if (session?.saving || confirm.open) return;
    const changes=session?.form?.patch();
    if (!changes || !Object.keys(changes).length) return dialog.close();
    updateConfirmation(changes);
    confirm.showModal();
    if (commitButton.hidden) cancel.focus();
  }
  function freeze(reason) {
    if (!session?.form) return;
    session.editable=false;
    session.form.lock();
    showActions(false);
    if (confirm.open) {
      updateConfirmation();
      cancel.focus();
    }
    status(reason,true);
  }
  function sync(tasks) {
    if (!dialog.open || !session?.editable || session.saving) return;
    const current=tasks.find(item=>item.id===session.job.id);
    if (!current || current.phase!=="pending") freeze("任务已开始或已结束，无法再修改。");
    else if (current.edit_id!==session.job.edit_id) freeze("任务已在别处更新，请重新打开。");
  }
  async function commit(closeAfterSave) {
    const record=session;
    if (!record?.editable || record.saving || !record.form) return;
    const changes=record.form.patch();
    if (!Object.keys(changes).length) {
      if (closeAfterSave) dialog.close();
      return;
    }
    try {
      record.form.validate(changes);
      record.saving=true;
      body.inert=true;
      save.disabled=done.disabled=close.disabled=true;
      status("正在保存…");
      const response=await studioRequest("/api/tasks/"+record.job.id,{
        method:"PATCH",headers,body:JSON.stringify({edit_id:record.job.edit_id,changes}),
        signal:window.AbortSignal?.timeout?.(10000)
      });
      const data=await response.json();
      if (record!==session) return;
      if (response.status===409 || response.status===404) return freeze(data.error || "任务已变化，未保存。");
      if (!response.ok || data.id!==record.job.id || !data.parameters || !data.edit_id) throw Error(data.error || "未确认保存，请重新核对任务。");
      studioQueue.edited(data);
      if (closeAfterSave) {
        dialog.close();
        announce("已保存任务 #"+data.number+" 的修改");
      } else {
        // Subsequent edits must use the server's new revision and normalized
        // parameters, including any changed trial indices or workflow defaults.
        const view=record.form.captureView();
        record.job=data;
        body.replaceChildren();
        record.form=form(queuePrompts.read(data,data.parameters),record,view);
        status("已保存");
      }
    } catch (error) {
      if (record===session) status(error.message || "未确认保存，请核对队列。",true);
    } finally {
      record.saving=false;
      body.inert=false;
      done.disabled=close.disabled=false;
      save.disabled=!record.editable || !dirty();
    }
  }

  async function open(entry) {
    if (dialog.open) return;
    const record=session={job:entry.job,editable:false,saving:false};
    const job=entry.job;
    byId("queuePromptTitle").textContent="任务 #"+job.number+" · "+(job.kind==="random" ? "随机生成" : "手动生成");
    body.replaceChildren();
    showActions(false);
    status("");
    dialog.showModal();
    body.scrollTop=0;
    if (job.edit_id) {
      status("正在读取参数…");
      try {
        const data=await api("/api/tasks/"+job.id+"?parameters=1&after="+(job.completed || 0),{
          headers,cache:"no-store",signal:window.AbortSignal?.timeout?.(8000)
        });
        if (record!==session || !dialog.open) return;
        if (!data.parameters) return status("任务已结束，请在图库查看生成详情。");
        record.job=data;
        entry=queuePrompts.read(data,data.parameters);
        record.editable=data.phase==="pending" && !data.completed;
      } catch (error) {
        if (record!==session || !dialog.open) return;
        status("读取失败，"+error.message,true);
        return;
      }
    }
    status(record.editable ? "" : job.edit_id ? "任务已开始，只能查看本批参数。" : "当前服务仅支持查看，重启 Studio 后可编辑等待中的任务。");
    record.form=form(entry,record);
    showActions(record.editable);
  }

  close.onclick=dismiss;
  save.onclick=()=>commit(false);
  done.onclick=()=>session?.editable ? commit(true) : dismiss();
  keep.onclick=cancel.onclick=()=>confirm.close();
  discard.onclick=()=>{confirm.close();dialog.close();};
  commitButton.onclick=()=>{confirm.close();commit(true);};
  dialog.addEventListener("cancel",event=>{event.preventDefault();dismiss();});
  dialog.addEventListener("close",()=>{
    if (!dialog.open) { session=null; body.replaceChildren(); }
  });
  return {open,dismiss,sync};
})();
