"use strict";

// Only compact row headlines use neighbouring jobs. The editor sees one task.
const queuePrompts=(()=>{

  const tokens=text=>promptParts(text).map(w=>w.trim()).filter(Boolean);
  function label(word,labels) {
    const zh=wordZh(word,labels);
    if (!zh) return word;
    const weight=word.match(/^\(.*:\s*([+-]?[\d.]+)\)$/);
    return weight ? zh+" ×"+weight[1] : zh;
  }

  // Subtract occurrences, not just sets. Repeated tags and changed weights
  // affect conditioning even when the underlying dictionary entry is the same.
  function difference(words,other) {
    const counts=new Map();
    for (const word of other) {
      const key=promptWordKey(word);
      counts.set(key,(counts.get(key)||0)+1);
    }
    return words.filter(word=>{
      const key=promptWordKey(word), n=counts.get(key);
      if (!n) return true;
      counts.set(key,n-1);
      return false;
    });
  }

  function plan(p) {
    const items=[];
    for (const toggle of document.querySelectorAll("[data-mix-enabled]")) {
      const id=toggle.dataset.mixEnabled, count=p[id+"_count"];
      if (!count) continue;
      const parts=Array.from(document.querySelectorAll("#row-"+id+" [data-part]"))
        .filter(b=>p[id+"_parts"]?.includes(b.dataset.part)).map(b=>b.textContent);
      items.push(toggle.querySelector("span").textContent+" ×"+count+(parts.length ? "（"+parts.join("、")+"）" : ""));
    }
    for (const [key,id] of [["style","wearStyle"],["legs","wearLegs"],["feet","wearFeet"]]) {
      const value=p.outfit?.[key];
      if (!value || value==="auto") continue;
      const option=Array.from(byId(id).querySelectorAll("option")).find(o=>o.value===value);
      if (option) items.push(option.textContent);
    }
    return items;
  }

  function read(job,p,displayCount=job.total) {
    const meta=(job.kind==="random" ? "随机" : "手动")+" · "+displayCount+(job.saving_only ? " 份工作流" : " 张")
      +(job.width && job.height ? " · "+job.width+" × "+job.height : "");
    if (!p) return {job,meta};
    const random=job.kind==="random", trial=random && !!p.queue_preview;
    const positive=random ? p.queue_preview || [p.base_prompt,p.random_extra].filter(Boolean).join(", ") : p.final_prompt;
    const negative=p.negative_prompt ?? state.negativeDefaults[p.workflow_id];
    const words=tokens(positive), prefix=promptTokens(p.raw_prefix ?? state.defaultPrefix);
    const focus=words.filter(w=>!prefix.has(promptWordKey(w)));
    const loras=(p.loras || []).filter(l=>l.enabled!==false).map(l=>l.name.replace(/\.safetensors$/i,"")+" ×"+(l.strength_model??1));
    const settings={
      "工作流":state.workflows.find(w=>w.id===p.workflow_id)?.label || p.workflow_id,
      "LoRA":loras.join("、") || "无",
      "步数":p.steps, CFG:p.cfg, Seed:p.seed==null ? "随机" : String(p.seed)
    };
    const labels=promptLabelsFor(random ? p.base_tags || p.fixed_tags : p.tags,p.tooltip_zh);
    return {job,meta,payload:p,positive,negative,settings,loras,trial,random,labels,
      words,focus:focus.length ? focus : words,minus:tokens(negative),mix:random ? plan(p) : []};
  }

  function compare(entry,prev) {
    const changes=[];
    if (!entry.words || !prev?.words) return changes;
    for (const [key,title] of [["words","正向"],["minus","负向"],["mix","搭配"]]) {
      const a=entry[key], b=prev[key];
      const add=difference(a,b), drop=difference(b,a);
      if (add.length || drop.length) changes.push({title,add,drop});
      else {
        const at=a.findIndex((w,i)=>promptWordKey(w)!==promptWordKey(b[i]));
        if (at>=0) changes.push({title,text:"顺序调整 · "+label(a[at],entry.labels)+" 前移"});
      }
    }
    for (const [key,value] of Object.entries(entry.settings)) {
      if (value===prev.settings[key]) continue;
      if (key==="LoRA") {
        const add=entry.loras.filter(w=>!prev.loras.includes(w)), drop=prev.loras.filter(w=>!entry.loras.includes(w));
        if (add.length || drop.length) {
          changes.push({title:key,add,drop});
          continue;
        }
      }
      changes.push({title:key,text:(prev.settings[key]??"默认")+" → "+(value??"默认")});
    }
    return changes;
  }

  function changeLabel(title,word,entry) {
    return title==="搭配" || title==="LoRA" ? word : label(word,entry.labels);
  }

  function headline(entry,prev,changes,common) {
    if (!entry.words) return "任务 #"+entry.job.number;
    if (changes.length) {
      const {title,add,drop,text}=changes[0];
      if (title==="Seed") return "Seed "+entry.settings.Seed;
      if (text) return title+" "+text;
      const prefix=title==="正向" ? "" : title+" ";
      const tag=w=>changeLabel(title,w,add.length ? entry : prev);
      if (add.length===1 && drop.length===1) {
        const from=changeLabel(title,drop[0],prev), to=tag(add[0]);
        if (from===to) return prefix+"换成 "+add[0];
        // On a narrow row, don't let a long old value push the new one out of view.
        return prefix+(from.length>16 ? "换成 "+to : from+" → "+to);
      }
      const show=add.length ? add : drop;
      const summary=show.slice(0,3).map(tag).join(" · ")+(show.length>3 ? " …" : "");
      return prefix+(add.length ? "" : "已移除 ")+summary;
    }
    if (prev?.words && !entry.random && !prev.random) {
      return "同上批提示词 · "+(entry.settings.Seed==="随机" ? "随机 Seed" : "Seed "+entry.settings.Seed);
    }
    const focus=entry.focus.filter(w=>!common.has(promptWordKey(w)));
    const words=(focus.length ? focus : entry.focus).slice(0,4).map(w=>label(w,entry.labels));
    if (entry.random && !entry.trial && entry.mix.length) return "随机搭配 · "+entry.mix.join(" · ");
    return words.join(" · ") || "未填写正向提示词";
  }

  function node(tag,cls,text) {
    const el=document.createElement(tag);
    el.className=cls;
    if (text!=null) el.textContent=text;
    return el;
  }
  function rows(jobs,getPayload,singleCurrent=false) {
    // The live row can follow one image without changing the editor's batch settings.
    const entries=jobs.map((job,i)=>read(job,getPayload(job.id),singleCurrent && i===0 ? 1 : job.total));
    const common=new Set(entries[0]?.focus?.map(promptWordKey));
    for (const entry of entries.slice(1)) {
      const keys=new Set(entry.words?.map(promptWordKey));
      for (const key of common) if (!keys.has(key)) common.delete(key);
    }
    return entries.map((entry,i)=>{
      const prev=entries[i-1], changes=compare(entry,prev);
      const text=headline(entry,prev,changes,common);
      const available=entry.words || entry.job.edit_id;
      const view=node(available ? "button" : "span","queue-view");
      view.append(node("span","queue-prompt",text),node("span","queue-name",entry.meta));
      if (available) {
        view.type="button";
        view.setAttribute("aria-haspopup","dialog");
        view.setAttribute("aria-label","查看任务 #"+entry.job.number+" 的生成参数，"+text+"，"+entry.meta);
        view.title=[text,entry.positive].filter(Boolean).join("\n");
        view.onclick=()=>queueEditor.open(entry);
      } else view.title="当前服务未提供该任务的提示词";
      return view;
    });
  }
  return {rows,read};
})();
