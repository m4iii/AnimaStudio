"use strict";
const el=id=>document.getElementById(id);
function node(parent,tag,text,cls) {
  const child=document.createElement(tag);
  if (text!=null) child.textContent=text;
  if (cls) child.className=cls;
  parent.append(child);
  return child;
}
async function request(query) {
  const response=await fetch("/api/compare?"+query,{cache:"no-store",headers:{"X-Anima-Studio":"queue"}});
  const data=await response.json();
  if (!response.ok) throw Error(data.error || "读取失败");
  return data;
}
const params=new URLSearchParams(location.search);
const names={steps:"步数",width:"宽",height:"高",negative:"负向",workflow:"工作流",seed:"Seed",cfg:"CFG",loras:"LoRA"};
function card(row) {
  const article=node(el("items"),"article");
  for (const path of row.images) {
    const link=node(article,"a");
    link.href="/generated-assets/"+path.split("/").map(encodeURIComponent).join("/");
    link.target="_blank";
    link.rel="noopener noreferrer";
    const img=node(link,"img");
    img.loading="lazy";
    img.alt=row.label;
    img.src=link.href;
  }
  const header=node(article,"div");
  const reference=row.diff.reference===row.name;
  node(header,"h2",row.label==="默认" ? "作品 "+el("items").childElementCount : row.label);
  if (reference) node(header,"mark","参照");
  if (row.batch_id && !params.has("batch")) {
    node(header,"a","同批作品 ↗").href="/compare?batch="+encodeURIComponent(row.batch_id);
  }
  const fields=node(article,"p");
  for (const key of ["workflow","width","height","steps","cfg","seed","loras"]) {
    const v=row.settings[key];
    if (v==null) continue;
    const value=key==="loras" ? v.filter(l=>l.enabled!==false).map(l=>l.name+" × "+(l.strength_model??1)).join("、") || "无" : v;
    node(fields,row.diff.changed.includes(key)?"mark":"span",names[key]+" "+value);
    fields.append("  ");
  }
  const t=row.timing;
  node(article,"small",row.reused || t.cached_sampler ? "复用缓存 · 不计入测速" :
    [["排队",t.queue_s],["执行",t.execution_s],["入库",t.gallery_save_s]].filter(([,v])=>v!=null)
      .map(([k,v])=>k+" "+Number(v).toFixed(2)+" 秒").join(" · "));
  if (row.diff.added.length) node(article,"p","＋ "+row.diff.added.join(", "),"plus");
  if (row.diff.removed.length) node(article,"p","− "+row.diff.removed.join(", "),"minus");
  if (row.diff.reordered) node(article,"p","词条顺序变化","plus");
  if (row.diff.changed.includes("negative")) node(article,"p","负向词变化","plus");
  const details=node(article,"details");
  node(details,"summary","提示词与来源");
  node(details,"p",row.prompt);
  node(details,"p","负向 · "+(row.settings.negative || "无"));
  let loaded=false;
  details.ontoggle=async()=>{
    if (!details.open || loaded) return;
    loaded=true;
    const body=node(details,"div");
    try {
      const data=await request(new URLSearchParams({trace:row.name}));
      for (const term of data.items) node(body,"p",term.word+" ← "+term.sources.join(" / "));
      if (data.omitted.length) node(body,"p","已过滤 · "+data.omitted.map(v=>v.word).join(", "));
      node(body,"small",data.evidence);
    } catch {body.textContent="来源暂时无法读取";loaded=false;}
  };
}
async function load() {
  el("refresh").disabled=true;
  try {
    const data=await request(params);
    el("items").replaceChildren();
    el("summary").replaceChildren();
    el("status").textContent=(params.has("name")?"以第一张为参照。":"同批次、同一 Seed 的首张为参照。")+
      " 橙色标出变化，点击图片查看原图。"+(data.missing.length?" 有 "+data.missing.length+" 项已移动或不可用。":"");
    el("count").textContent=data.items.length+" 件";
    if (!data.items.length && !data.missing.length) el("status").textContent="这批还没有已保存的作品，稍后刷新即可。";
    for (const [label,t] of Object.entries(data.timings)) node(el("summary"),"span",
      label+" · "+t.n+" 张 · 执行中位数 "+t.median_s+" 秒 · P95 "+t.p95_s+" 秒");
    for (const row of data.items) card(row);
    el("more").hidden=!data.more;
    el("more").onclick=()=>{params.set("after",data.after);load();};
  } catch (err) {el("status").textContent=err.message;}
  finally {el("refresh").disabled=false;}
}
el("size").oninput=()=>document.documentElement.style.setProperty("--width",el("size").value+"px");
el("refresh").onclick=load;
load();
