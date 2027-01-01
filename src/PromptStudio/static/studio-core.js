const byId = id => document.getElementById(id);
const groupNames = {artist:"画风", character:"角色", clothing:"服装", scene:"场景", action:"动作", expression:"动作 · 表情", all:"全部", tools:"扩展词库", my_tags:"我的 Tag", r18:"R18"};
// Shared state is created before the feature modules install their listeners.
function savedTagLikes() {
  try {
    const ids=JSON.parse(localStorage.getItem("animaLikedTags") ?? "[]");
    if (Array.isArray(ids)) return new Set(ids);
  } catch {}
  return new Set();
}

const state={
  activeGroup:"all", groups:[],
  catalogViews: {},
  poseView: "action",
  sidebarCounts: null,
  query: "",
  total:0, sort:"", randomSeed:"",
  sortOptions:{}, defaultSorts:{},
  queriesByGroup:{}, filtersByGroup:{}, filters:{},
  loadSeq: 0,
  facetSeq: 0,
  facetData: null,
  workflows:[],
  fixed:new Set(), selected:new Map(), liked:savedTagLikes(),
  defaultPrefix:["masterpiece","best quality","score_9","score_8","highres","2025","newest","safe"].join(", ")+",",
  negativeDefaults: {},
  finalEdited:false, activeWorkflowId:"",
  sampling:{steps:10,cfg:1},
  imageSize:{width:1024,height:1536},
  promptSource: "", // Full positive text, before the non-destructive negative filter.
  galleryLoaded:false, finalPromptSignature:"",
  galleryTrash: false,
  galleryFavorites: false,
  galleryRequest: 0,
  galleryQuery: "",
  galleryPageSize: 24,
  galleryTotal:0,
};

// Most control names match their DOM ids. The exceptions are explicit below.
function studioControls(...ids) {
  return Object.fromEntries(ids.map(id=>[id,byId(id)]));
}
const els={
  ...studioControls("workspace","catalogSummary","comfyStatus","galleryPage",
    "galleryBtn","gallerySummary","gallerySearchInput","refreshGalleryBtn"),
  ...studioControls("groupTabs","galleryGrid"),
  searchInput:byId("searchInput"),
  facetSidebar: document.querySelector("#facetSidebar"),
  ...studioControls("tagGrid","facetFilters","clearFiltersBtn"),
  ...studioControls("pageInfo","reloadDataBtn","clearTagsBtn","selectedChips",
    "selectedModeBtn","selectedModePanel","randomModeBtn","randomModePanel",
    "workflowSelect","imageWidthInput","imageHeightInput","cfgInput","stepsInput",
    "useLlmInput","rawPrefixInput","extraDirectionInput","finalPromptInput",
    "submitComfyInput","generateBtn","generationStatus"),
  manualCount: document.querySelector("#manualCountInput"),
  ...studioControls("resetPrefixBtn","randomStatus","batchCountInput","randomExtraInput","randomUseLlmInput"),
  fixedTagsList: byId("fixedTagsList"),
  randomFilterHint:byId("randomFilterHint"),
  ...studioControls("resultsArea","randomSubmitComfyInput","runRandomBtn",
    "logDialog","logItems","runLogBtn","closeLogBtn"),
};

// A single transport for Studio JSON. Never retry a POST here: a missed
// acknowledgement can still mean that ComfyUI accepted the job.
function studioRequest(path, options = {}) {
  return fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
}

async function api(path, options = {}) {
  const response = await studioRequest(path, options);
  let data;
  try { data = await response.json(); }
  catch { throw Error(response.statusText || "服务暂时不可用，请稍后刷新。"); }
  if (!response.ok || data.ok === false || data.error) {
    const reason=data.error || response.statusText;
    throw Error(reason);
  }
  return data;
}

async function streamApi(path,options={},onEvent) {
  const response = await studioRequest(path, {
    ...options, headers: {Accept:"application/x-ndjson", ...options.headers},
  });
  if (!response.ok) {
    const payload=await response.text();
    let detail;
    try { detail=JSON.parse(payload)?.error; }
    catch { detail=payload; }
    throw Error(detail || response.statusText);
  }
  if (!response.body) throw Error("Streaming responses are not supported by this browser.");

  // One read may end inside either a JSON record or a UTF-8 sequence.
  const input=response.body.getReader();
  const utf8=new TextDecoder("utf-8");
  let pending="";
  function dispatch(line) {
    const record=parseStreamLine(line);
    if (record) onEvent(record);
  }
  try {
    for (;;) {
      const chunk=await input.read();
      pending+=utf8.decode(chunk.value,{stream:!chunk.done});
      let cursor=0;
      for (let next=pending.indexOf("\n");next>=0;next=pending.indexOf("\n",cursor)) {
        dispatch(pending.slice(cursor,next));
        cursor=next+1;
      }
      pending=pending.slice(cursor);
      if (chunk.done) {
        dispatch(pending);
        return;
      }
    }
  } finally {
    input.releaseLock?.();
  }
}

function parseStreamLine(line) {
  const text=String(line ?? "");
  if (!text.trim()) return null;
  const record=JSON.parse(text);
  if (record.ok!==false && record.type!=="error") return record;
  throw Error(record.error || "Random batch failed.");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
    .replaceAll('"',"&quot;").replaceAll("'","&#039;");
}

function escapeAttr(value) {
  return escapeHtml(value);
}

function cssEscape(value) {
  const text=String(value);
  return window.CSS?.escape?.(text) ?? text.replaceAll("\\","\\\\").replaceAll('"','\\"');
}

function slugForId(value) {
  const words=String(value || "").toLowerCase().match(/[a-z0-9]+/g);
  return words ? words.join("-").slice(0,80) : "tag";
}

// Legacy servers lack this field. Live bounds always come from /api/catalog.
const generationRules = (() => {
  const fallback = {bounds:{image_width:[64,4096],image_height:[64,4096],steps:[1,150],cfg:[0,30]},
    max_seed:"18446744073709551615",max_lora_weight:10};
  let limits=fallback;
  function configure(data) {
    limits=data || fallback;
    for (const [name,input] of Object.entries({image_width:els.imageWidthInput,image_height:els.imageHeightInput,
        steps:els.stepsInput,cfg:els.cfgInput})) {
      const [min,max]=limits.bounds[name];
      input.min=String(min);
      input.max=String(max);
    }
  }
  function validSeed(value) {
    if (typeof value!=="string" && !Number.isSafeInteger(value)) return false;
    return /^\d{1,20}$/.test(String(value)) && BigInt(value)<=BigInt(limits.max_seed);
  }
  function clamp(key,value,otherwise) {
    const [lo,hi]=limits.bounds[key];
    const number=Number.isFinite(value) ? value : otherwise;
    return Math.min(hi,Math.max(lo,key==="cfg" ? number : Math.round(number)));
  }
  function valid(key,value) {
    return Number.isFinite(value) && clamp(key,value,0)===value;
  }
  return {configure,validSeed,clamp,valid,get seedMax(){return limits.max_seed;},
    get weightMax(){return limits.max_lora_weight;}};
})();

function studioSignal() {
  const subscribers=new Set();
  return {
    subscribe(fn) { subscribers.add(fn); return ()=>subscribers.delete(fn); },
    emit(value) {
      for (const fn of subscribers) {
        try { fn(value); }
        catch (error) { console.error("Studio 视图同步失败",error); }
      }
    }
  };
}

function writeClipboard(text) {
  return navigator.clipboard.writeText(text);
}

function writeClipboardImage(img) {
  // Copy the decoded original, independent of the CSS zoom, rotation and crop.
  const canvas=document.createElement("canvas");
  canvas.width=img.naturalWidth;
  canvas.height=img.naturalHeight;
  canvas.getContext("2d").drawImage(img,0,0);
  // Start the clipboard write in the click handler, while user activation is live.
  const png=new Promise((resolve,reject)=>{
    canvas.toBlob(blob=>blob ? resolve(blob) : reject(new Error("PNG 编码失败")),"image/png");
  });
  return navigator.clipboard.write([new ClipboardItem({"image/png":png})]);
}
