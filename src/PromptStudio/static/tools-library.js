// The three community libraries live in the node. Only explicit picks
// enter the editor. Loading, filtering and copying never change the random pool.
const toolsLibrary = (() => {
  let pending;
  const node = (tag, cls, text) => {
    const el = document.createElement(tag);
    el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  };

  // Match escaped names, spaces/underscores, weighted phrases and full-width punctuation.
  const searchKey=value=>filterKey(String(value ?? "").replace(/\\([(),])/g,"$1"))
    .replace(/[,，。、“”‘’'"\[\]{}\\]+/g,"");

  function indexRow(row,library) {
    row.library = library;
    row.parts=promptParts(row.raw).map(p=>p.trim()).filter(Boolean);
    const words=row.tooltip_zh ||= {};
    for (const part of row.parts) {
      const zh=wordZh(part,words);
      if (zh && zh!==part) words[part]=zh;
    }
    row.search = [row.name,row.name_zh,row.raw,row.category,row.library,row.note,
      ...Object.values(words),...(row.search_aliases || [])].map(searchKey).filter(Boolean).join("\n");
  }

  function index(data) {
    const labels = new Map(data.sources.map(s => [s.value,s.label]));
    const categoriesBySource = new Map();
    for (const row of data.items) {
      indexRow(row,labels.get(row.source));
      if (row.category) {
        if (!categoriesBySource.has(row.source)) categoriesBySource.set(row.source,new Map());
        const counts = categoriesBySource.get(row.source);
        counts.set(row.category,(counts.get(row.category) || 0)+1);
      }
    }
    data.categoriesBySource = categoriesBySource;
    data.localFacets = communityFilters.build(data.items,searchKey);
    return data;
  }

  // Switching libraries changes the collection being browsed. It doesn't add
  // a filter to the current collection, and it survives clearing the filters.
  let sourceId="qianteng";
  // The primary section is a location within one library. It survives
  // clearing refinements but never carries over to another source.
  let category="";
  function selectCategory(value) {
    if (category===value) return;
    category=value;
    syncFacetButtons("toolsCategory");
    loadTags();
  }

  function singleSource() {
    return sourceId;
  }

  function showSources(data) {
    const bar = byId("toolSources");
    const choices = data.sources;
    const signature = JSON.stringify(choices);
    if (bar.dataset.choices!==signature) {
      bar.dataset.choices = signature;
      bar.replaceChildren();
      for (const {value,label,count} of choices) {
        const button = node("button","",label);
        button.type = "button";
        button.dataset.toolSource = value;
        button.setAttribute("aria-controls","facetSidebar tagGrid");
        button.title = label;
        button.append(node("span","",count.toLocaleString()));
        button.onclick = ()=>{
          if (sourceId===value) return;
          sourceId=value;
          category="";
          clearCatalogFilters();
        };
        bar.append(button);
      }
    }
    for (const button of bar.querySelectorAll("button")) {
      const id = button.dataset.toolSource;
      button.setAttribute("aria-pressed",String(id===sourceId));
    }
    bar.hidden = false;
  }

  async function loadView() {
    if (singleSource()!=="raven") return load();
    // Use the same local category paths as the word browser. A missing optional
    // index must not block the original flat directory or the other sources.
    const [data,table] = await Promise.all([load(),catalogWords.directory().catch(()=>null)]);
    return table ? {...data,directory:table.sections} : data;
  }

  function facets(data,filters) {
    showSources(data);
    const fields = [];
    const source = singleSource();
    const local = data.localFacets.get(source);
    const counts = data.categoriesBySource.get(source);
    if (local) fields.push(...local);
    else if (counts?.size) {
      const names = {"姿势-基础姿势":"基础姿势","招牌梗":"招牌动作"};
      const values = [...counts].map(([value,count])=>({value,label:names[value] || value,count}))
        .sort((a,b)=>b.count-a.count || a.label.localeCompare(b.label,"zh"));
      const field={id:"toolsCategory",label:"内容分类",total:values.length,values,searchable:true};
      if (source==="raven" && data.directory) field.buckets=catalogWords.referenceGroups(data.directory);
      fields.push(field);
    }
    const primary=fields.findIndex(field=>field.id==="toolsCategory");
    if (primary>=0) {
      const field=fields[primary];
      if (!field.values.some(v=>v.value===category)) category="";
      const all={value:"",label:"全部",count:data.sources.find(s=>s.value===source).count};
      fields[primary]={...field,values:[all,...field.values]};
    } else category="";
    delete filters.toolsCategory;
    // Reload can remove a category from a saved view.
    for (const [id,selected] of Object.entries(filters)) {
      const field = fields.find(f=>f.id===id);
      if (!field) delete filters[id];
      else for (const value of selected) {
        if (!field.values.some(item=>item.value===value)) selected.delete(value);
      }
    }
    return fields;
  }

  function load() {
    if (!pending) {
      const request = api("/api/tools-library").then(index).catch(error=>{
        if (pending === request) pending = null;
        throw error;
      });
      pending = request;
    }
    return pending;
  }

  function caption(row,parts) {
    if (row.source===workStyles.source) return workStyles.caption(row);
    if (row.id===workStyles.legacyId) return [row.name,"原版 · 含作品名"];
    // Single-entry dictionaries use the English prompt as the title and the local label below.
    if (row.name_zh) return [row.name,row.name_zh];
    if (parts.length===1 && /[\u3400-\u9fff]/.test(row.name))
      return [parts[0].replace(/\\([()])/g,"$1"),row.source==="my_tags" ? row.name : row.tooltip_zh[parts[0]] || row.name];
    const pair=row.name.match(/^([^（(]+?)\s*[（(]([^）)]*[\u3400-\u9fff][^）)]*)[）)]\s*([❤\ufe0f]*)$/);
    if (pair && /[a-z]/i.test(pair[1])) return [pair[1].trim(),(pair[2].trim()+" "+pair[3]).trim()];
    return [row.name,(row.category && row.category!==row.name ? row.category : row.library)];
  }

  function preset(row) {
    if (row.source===workStyles.source) return workStyles.preset(row);
    return {id:row.id,type:"tools",source:"Anima Tools",source_group:row.source,
      name:row.id===workStyles.legacyId ? row.name+" · 含作品名" : row.name,raw:row.raw,
      name_zh:row.name_zh || "",tooltip_zh:row.tooltip_zh};
  }

  function pickRow(row,event) {
    if (row.parts.length===1) {
      const [word]=row.parts;
      togglePromptWord(word,row.tooltip_zh[word],row.source,event);
    } else toggleTag(preset(row));
  }

  function card(row,grid=els.tagGrid) {
    const parts=row.parts;
    const [name,subtitle]=caption(row,parts);
    const pick=preset(row);
    const single=parts.length===1;
    const tag={...pick,name,name_zh:subtitle,tooltip_tags:parts,
      image:row.preview,cached:!!row.preview,previewAssetId:row.assetId || row.id};
    // Keep display data (including notes and local URLs) out of the draft and prompt.
    const entry=createTagCard(tag,event=>pickRow(row,event),"暂无预览");
    if (single) entry.dataset.word=promptWordKey(parts[0]);
    if (row.source===workStyles.source) {
      entry.dataset.workStyle=row.kind;
      if (row.kind==="game") entry.querySelector(".tag-image").style.setProperty("--work-cover",'url("'+row.preview+'")');
    }
    const body=entry.querySelector(".tag-body");
    body.title=[displayName(tag),row.library,row.category,...(row.browse?.toolsCategory || [])].filter(Boolean).join("\n");
    const actions=node("span","tools-actions");
    const action=(button,icon,label)=>{
      button.type="button";
      button.title=label;
      button.setAttribute("aria-label",label+" "+row.name);
      button.innerHTML=studioIcon(icon);
      actions.append(button);
    };
    actions.addEventListener("click",event=>event.stopPropagation());
    if (row.source===workStyles.source && window.animaLoras) {
      const key=row.id.slice("work-style-".length,-"-ip".length);
      if (workLoraIndex.forWork(key)) {
        const lora=node("button","tools-loras");
        lora.onclick=()=>window.animaLoras.openWorks(key);
        action(lora,"layers","查看画风 LoRA");
      }
    }
    if (row.note) {
      const toggle=node("button","tools-info");
      const note=node("p","tools-note",row.id===workStyles.legacyId ?
        "作品标签也可能影响人物、服装和道具。" : row.note);
      note.hidden=true;
      note.addEventListener("click",event=>event.stopPropagation());
      toggle.setAttribute("aria-expanded","false");
      toggle.onclick=()=>{
        note.hidden=!note.hidden;
        toggle.setAttribute("aria-expanded",String(!note.hidden));
      };
      action(toggle,"text",row.source===workStyles.source ? "提示词与配图来源" : "词条说明");
      body.append(note);
    }
    const copy=node("button","tools-copy");
    copy.onclick=()=>copyPromptText(row.raw,announce,"复制失败，请检查剪贴板权限");
    action(copy,"copy","复制提示词");
    const img=entry.querySelector(".tag-image img");
    if (img) {
      const expand=previewTrigger(img,grid,{wordExample:true,exampleId:row.id});
      action(expand,"expand","放大预览");
      if (row.imageCredit) expand.title="查看参考图 · "+row.imageCredit;
      img.addEventListener("error",()=>expand.remove(),{once:true});
    }
    body.querySelector(".tag-stat").replaceWith(actions);
    return entry;
  }

  function render(data) {
    const source = singleSource();
    const local = data.localFacets.get(source);
    const inSection = !local && category && data.categoriesBySource.has(source);
    const terms = state.query.trim().split(/\s+/).map(searchKey).filter(Boolean);
    let rows = data.items.filter(row =>
      source===row.source && (!inSection || row.category===category) &&
      terms.every(term=>row.search.includes(term)));
    if (local) {
      const filters=category ? {...state.filters,toolsCategory:new Set([category])} : state.filters;
      rows = communityFilters.filter(rows,local,filters,els.facetFilters);
    }
    if (data.missing.length) announce("读取失败 · "+data.missing.join("、"));
    showCards(rows);
  }

  function showCards(rows,emptyLibrary=false) {
    catalogCount(rows.length);
    const grid=els.tagGrid;
    grid.replaceChildren();
    if (emptyLibrary) {
      const hint=node("div","grid-loading my-tags-empty");
      hint.append(node("strong","","还没有个人预设"),
        node("span","","在 ComfyUI 的 Anima Tools → 我的 Tag 中保存提示词组合，回到这里即可选用。"));
      grid.append(hint);
      return;
    }
    if (!rows.length) {
      grid.append(node("p","grid-loading","没有匹配的条目"));
    }
    if (rows.length) catalogFlow.show({
      items:rows,tools:state.activeGroup==="tools",card:row=>card(row),sync:syncTooltipWords,
      previews:()=>rows.filter(row=>row.preview)
    });
  }

  // All and the personal tab share one local read. Never add these records to
  // the community dictionary, its source switcher or the random pool.
  let personalRequest;
  const personal = {
    reset() { personalRequest=null; },
    load() {
      if (!personalRequest) {
        const request=api("/api/my-tags",{cache:"no-store"}).then(data=>{
          for (const row of data.items) indexRow(row,"我的 Tag");
          return data;
        }).catch(error=>{
          if (personalRequest===request) personalRequest=null;
          throw error;
        });
        personalRequest=request;
      }
      return personalRequest;
    },
    facets({items},filters) {
      const counts=new Map();
      for (const row of items) {
        const folder=row.category || "未分类";
        counts.set(folder,(counts.get(folder)||0)+1);
      }
      const selected=filters.myTagFolder;
      if (selected) for (const folder of selected) if (!counts.has(folder)) selected.delete(folder);
      if (!items.some(row=>row.category)) return [];
      const values=[{value:"",label:"全部",count:items.length}];
      for (const [value,count] of counts) values.push({value,label:value,count});
      return [{id:"myTagFolder",label:"预设分类",values,total:values.length,searchable:true}];
    },
    render({items}) {
      const folder=facetValue("myTagFolder");
      const terms=state.query.trim().split(/\s+/).map(searchKey).filter(Boolean);
      const rows=items.filter(row=>(!folder || (row.category || "未分类")===folder)
        && terms.every(term=>row.search.includes(term)));
      showCards(rows,!items.length);
    }
  };

  return {load,loadView,facets,render,personal,searchKey,preset,caption,card,singleSource,selectCategory,
    get category(){ return category; },reset(){ pending=null; }};
})();
