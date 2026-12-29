"use strict";
// Only the raw prompt and its translations enter the editor. Cover files,
// search aliases and reference credits are display data, never conditioning.
const workStyles = (() => {
  const legacyId = "tools-raven-raven_composition-2897";
  const source = "work-styles";
  const family = {game:"游戏",anime:"动漫"};
  const directory = {
    game:["official art","game cg"],
    anime:["official art","anime screenshot"]
  };
  const styleRows = workStyleData.map(([key,kind,title,ip,aliases,cover,number])=>{
    // Match the original Raven card literally, including its colon spacing.
    const series=key==="hsr" ? "honkai:star rail" : ip;
    const parts=[series,...directory[kind]];
    const raw=parts.join(", ");
    const tooltip_zh=Object.fromEntries(parts.map(tag=>[tag,workStyleLabels[tag]]));
    const credit="Bangumi 条目封面 #"+number;
    // Keep the historical series variant ID. A saved technique-only selection
    // remains intact until the user explicitly selects a new preset.
    const oldId="work-style-"+key, id=oldId+"-ip";
    if (state.liked.delete(oldId)) state.liked.add(id);
    return {
      id,source,kind,library:"作品画风",category:"作品画风",name:title,parts,raw,tooltip_zh,
      preview:"",imageCredit:title+" · "+credit,
      search:[title,ip,aliases,family[kind],"作品画风",title+"画风",...parts,
        ...Object.values(tooltip_zh)].map(filterKey).join("\n"),
      note:raw+"\n作品标签也可能影响人物、服装和道具。\n"+credit+" · 封面仅供参考。"
    };
  });

  function matches(q) {
    const keys=q.trim().split(/\s+/).map(filterKey).filter(Boolean);
    return keys.length ? styleRows.filter(r=>keys.every(k=>r.search.includes(k))) : styleRows;
  }
  function facets() {
    const items=matches(state.query);
    const values=["","game","anime"].map(value=>({
      value,label:family[value] || "全部",count:items.filter(r=>!value || r.kind===value).length
    }));
    return [{id:"workKind",label:"作品类型",values,total:values.length,flat:true}];
  }
  function render() {
    const kind=facetValue("workKind");
    const items=matches(state.query);
    for (const opt of els.facetFilters.querySelectorAll('[data-facet-option="workKind"]')) {
      const value=opt.dataset.value;
      const n=items.filter(r=>!value || r.kind===value).length;
      opt.lastElementChild.textContent=n.toLocaleString();
      opt.disabled=!!value && !n && kind!==value;
    }
    const rows=items.filter(row=>!kind || row.kind===kind);
    catalogCount(rows.length);
    els.pageInfo.textContent="作品画风 · "+rows.length+" 项";
    els.tagGrid.replaceChildren();
    if (!rows.length) {
      const message=document.createElement("p");
      message.className="grid-loading";
      message.textContent="没有匹配的作品画风";
      els.tagGrid.append(message);
      return;
    }
    catalogFlow.show({items:rows,card:row=>toolsLibrary.card(row),sync:syncTooltipWords,previews:()=>rows});
  }
  function preset(row) {
    return {id:row.id,type:"tools",source:"Studio",source_group:source,
      name:row.name+" · 作品画风",raw:row.raw,tooltip_zh:row.tooltip_zh};
  }
  function caption(row) {
    return [row.name,family[row.kind]+" · "+row.parts[0]];
  }
  function isPreset(tag) {
    return tag.id===legacyId || (tag.type==="tools" && tag.source_group===source);
  }
  return {source,legacyId,items:styleRows,load:()=>({items:styleRows}),matches,facets,render,caption,preset,isPreset};
})();
