// Work captions are indexed separately from the published model and prompt.
const workLoraIndex = (() => {
  "use strict";
  const works = new Map([...workStyleData,...loraOnlyWorks].map(([key,kind,title,ip,aliases]) =>
    [key,{key,kind,title,ip,aliases}]));
  const keyOf = item => item.model_id+"/"+item.version_id;
  const compact = text => String(text || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu,"");
  const data = new Map(), available = new Set();
  for (const [key,model,version,label,trigger,note,related] of workLoraData) {
    if (!works.has(key)) continue;
    const id = model+"/"+version;
    if (!data.has(id)) data.set(id,{label,trigger,note,related,works:[],rank:data.size});
    const entry = data.get(id);
    entry.works.push(works.get(key));
    available.add(key);
  }
  const entry = item => data.get(keyOf(item));
  const forWork = key => available.has(key);
  const title = (meta,work) => (meta.works.find(w=>w.key===work) || meta.works[0]).title;
  const captions = meta => meta.works.map(w=>w.title).join(" / ");
  function words(item) {
    const meta = entry(item);
    // Some authors list entire casts as trained words. Never copy those as a style trigger.
    if (!meta) return item.words || [];
    return meta.trigger && meta.trigger!=="无需触发词" ? [meta.trigger] : [];
  }
  function termsFor(item,meta) {
    const names=meta.works.flatMap(w=>[w.title,w.ip,...w.aliases.split(/\s+/)]);
    const label=compact(meta.label);
    return {names:names.map(compact).filter(Boolean),terms:[label,item.name,item.creator,
      item.version,...words(item),...names].map(compact)};
  }
  const indexed = new WeakMap();
  function select(items,text="",work="") {
    const address=String(text).trim().match(/^https:\/\/(?:www\.)?civitai\.(?:com|red)\/models\/(\d+)(?:[/?#]|$)/i);
    const version=address && text.match(/[?&]modelVersionId=(\d+)/i);
    const query=String(text).trim().split(/\s+/).map(compact).filter(Boolean);
    return items.filter(item=>{
      const meta=entry(item);
      if (!meta || (work && !meta.works.some(w=>w.key===work))) return false;
      if (address) return item.model_id===Number(address[1]) && (!version || item.version_id===Number(version[1]));
      if (!query.length) return true;
      if (!indexed.has(item)) indexed.set(item,termsFor(item,meta));
      const {terms,names}=indexed.get(item);
      return query.every(q=>q===String(item.model_id) || q===String(item.version_id) ||
        terms.some(s=>s.includes(q)) || names.some(n=>q.startsWith(n) &&
          (q.slice(n.length)==="画风" || terms.some(s=>s.includes(q.slice(n.length))))));
    }).sort((a,b)=>entry(a).rank-entry(b).rank);
  }
  function remoteQuery(text) {
    const q=compact(text);
    if (q) for (const w of works.values()) {
      if (![w.title,...w.aliases.split(/\s+/)].some(a=>compact(a)===q)) continue;
      return w.key==="hsr" ? "star rail" : w.ip;
    }
    return text;
  }
  return {works,entry,forWork,title,captions,words,select,remoteQuery};
})();
