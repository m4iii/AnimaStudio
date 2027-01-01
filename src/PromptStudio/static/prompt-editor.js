function buildPrompt() {
  const selected = promptOrder([...state.selected.values()]);
  const {cards} = promptSources(selected);
  // Keep separate ownership of a word, but write it only once across cards
  // and single picks. Leave the user's free text and weights alone.
  const seen = new Set(), tags = [];
  for (const tag of selected) {
    for (const part of promptParts(tag.raw || tag.name)) {
      const key = promptWordKey(part);
      if (!key || seen.has(key) || (tag.type==="tag" && cards.has(key))) continue;
      tags.push(part);
      seen.add(key);
    }
  }
  const parts = [...promptParts(els.rawPrefixInput.value), ...tags, ...promptParts(els.extraDirectionInput.value)]
    .map(value=>value.trim()).map(value=>value.endsWith(",") ? value.slice(0,-1) : value);
  return parts.filter(text=>text.length>0).join(", ");
}

function promptOrder(tags) {
  const subjects = new Set(["1girl","1boy","1other","solo","no humans","multiple girls","multiple boys"]);
  const block = t => subjects.has(t.raw) ? 0 : t.type==="character" ? 1 : t.type==="artist" ? 2 : 3;
  return [...tags].sort((a,b)=>block(a)-block(b));
}

function displayName(tag) {
  const name=tag.type==="artist" ? (tag.raw || "@"+tag.name).replace(/\\([()])/g,"$1") : tag.name;
  const zh = tagZh(tag);
  return zh && zh!==name ? name+" · "+zh : name;
}

function tagPromptValues(tags){
  const result=[];
  for (const {raw,name} of tags) if (raw || name) result.push(raw || name);
  return result;
}

// Expand only a new material pick. Drafts, previous results and queued jobs
// already own a snapshot and must never gain fields on restore or removal.
function materialSelection(tag) {
  if (tag.type==="tag" || tag.type==="artist" || !tag.tooltip_tags?.length) return tag;
  const original = tag.raw || tag.name || "";
  const related = tag.tooltip_tags.join(", ");
  if (original===related) return tag;
  const fields = promptParts(original).map(s=>s.trim()).filter(Boolean);
  const seen = new Set(fields.map(promptWordKey));
  for (const part of promptParts(related)) {
    const key = promptWordKey(part);
    if (!key || seen.has(key)) continue;
    fields.push(part.trim());
    seen.add(key);
  }
  return {...tag, raw:fields.join(", ")};
}

// Compare complete comma-separated tags without collapsing punctuation or weights.
function promptWordKey(value) {
  return String(value ?? "").normalize("NFKC").replace(/\\([()])/g,"$1")
    .replace(/[\s_]+/g," ").trim().toLowerCase();
}

// A grouped weight or escaped comma belongs to one chip. Only top-level
// separators split a prompt. Keep each original separator when deleting a chip.
function promptFields(text) {
  const fields = [];
  let start = 0, separator = "";
  const stack = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") { i++; continue; }
    if (c === "(" || c === "[" || c === "{") stack.push(c);
    if (c === ")" || c === "]" || c === "}") stack.pop();
    if (stack.length || !",，\n".includes(c)) continue;
    fields.push({part:text.slice(start,i),separator});
    start = i+1;
    separator = c;
  }
  fields.push({part:text.slice(start),separator});
  return fields;
}

function promptParts(text) {
  return promptFields(text || "").map(field=>field.part);
}

// Match the generator's visible indices. Empty fields belong to the next
// separator so a removal preserves the remaining punctuation and line breaks.
function visiblePromptFields(text) {
  const fields=[];
  let pending="";
  for (const {part,separator} of promptFields(text)) {
    if (!part.trim()) { pending+=separator+part; continue; }
    fields.push({separator:pending+separator,part});
    pending="";
  }
  return fields;
}

function joinPromptFields(fields) {
  return fields.map(({separator,part},i)=>(i ? separator : "")+part).join("").trim();
}

function filterPrompt(text, keep) {
  const fields = promptFields(text), kept = fields.filter(({part})=>keep(promptWordKey(part)));
  if (fields.length === kept.length) return text;
  return kept.map(({part,separator},i)=>(i ? separator : "")+part).join("").trim();
}

function promptTokens(text) {
  return new Set(promptParts(text).map(promptWordKey).filter(Boolean));
}

// Preserve the literal weight in both the chip and the request. A weighted
// single word also lights its plain entry, unlike a weighted group of words.
function basePromptKey(key) {
  return key.match(/^\(([^,，\n]+):\s*[+-]?(?:\d+\.?\d*|\.\d+)\)$/)?.[1].trim() || key;
}

// Match whole tokens, never a substring of a longer tag or an artist name.
function conflictKey(key) {
  while (key.startsWith("(") && key.endsWith(")") && !/[,，\n]/.test(key)) {
    const inner=key.slice(1,-1).replace(/:\s*[+-]?(?:\d+\.?\d*|\.\d+)$/,"").trim();
    if (!inner) break;
    key=inner;
  }
  return key;
}

function negativeFilter() {
  const blocked=new Set([...promptTokens(negativeInput.value)].map(conflictKey));
  return key=>{
    const name=conflictKey(key);
    return blocked.has(name) || outfitPanel.blocks(name) ||
      (blocked.has("multiple boys") && /^(?:[2-9]|\d{2,})\+?boys$/.test(name));
  };
}

function manualPromptFilter(source) {
  const blocked=negativeFilter();
  if (!r18Library.masksSafe([...state.selected.values()],source,blocked)) return blocked;
  return key=>conflictKey(key)==="safe" || blocked(key);
}

function displayEffectivePrompt() {
  const blocked=manualPromptFilter(state.promptSource);
  const text=filterPrompt(state.promptSource,key=>!blocked(key));
  if (els.finalPromptInput.value!==text) {
    editOrigin=null;
    els.finalPromptInput.value=text;
  }
}

// Edits to the visible text must not delete hidden picks. Anchor each hidden
// token to the next surviving visible word, falling back to its old position.
function mergeVisibleEdit(source, text) {
  const blocked=manualPromptFilter(source);
  const before=promptFields(source);
  if (!before.some(field=>blocked(promptWordKey(field.part)))) return text;
  if (text===filterPrompt(source,key=>!blocked(key))) return source;
  const next=promptFields(text).filter(field=>field.part.trim());
  const typed=new Set(next.map(field=>conflictKey(promptWordKey(field.part))));
  let cursor=0;
  for (let i=0; i<before.length; i++) {
    const field=before[i], key=promptWordKey(field.part);
    if (!blocked(key) || typed.has(conflictKey(key))) continue;
    const anchor=before.slice(i+1).find(item=>item.part.trim() && !blocked(promptWordKey(item.part)));
    const at=anchor ? next.findIndex((item,j)=>j>=cursor && promptWordKey(item.part)===promptWordKey(anchor.part)) : -1;
    const pos=at<0 ? Math.min(next.length,Math.max(cursor,i)) : at;
    next.splice(pos,0,field);
    cursor=pos+1;
  }
  return next.map(({part,separator},i)=>i ? (separator || ", ")+part : part.trimStart()).join("");
}

// Automatic composition writes one occurrence per key across all cards.
// Further occurrences in hand-edited text are independent of the cards.
function promptSources(tags) {
  const words = new Set(), cards = new Set();
  for (const tag of tags) {
    for (const part of promptParts(tag.raw || tag.name)) {
      const key = promptWordKey(part);
      if (!key) continue;
      if (tag.type === "tag") words.add(key);
      else cards.add(key);
    }
  }
  return {words,cards};
}

function selectedPromptWords(tags = state.selected.values(), text = state.promptSource) {
  const {words,cards} = promptSources(tags);
  // Include free text from the editor, discounting the preset contributions.
  for (const part of promptParts(text)) {
    const key = promptWordKey(part);
    if (!key) continue;
    if (!cards.delete(key)) words.add(key);
  }
  return words;
}

function highlightedPromptWords() {
  const words = selectedPromptWords();
  for (const key of words) words.add(basePromptKey(key));
  return words;
}

function matchingPromptWord(words, key) {
  return words.has(key) ? key : [...words].find(value=>basePromptKey(value)===key);
}

function changePromptText(text, word, add) {
  if (add) return text + (text.trim() ? (/[,，\n]\s*$/.test(text) ? " " : ", ") : "") + word;
  const key = promptWordKey(word);
  return filterPrompt(text,part=>part!==key);
}

function editIndependentWord(text, word, add) {
  const key = promptWordKey(word);
  if (add) return promptTokens(text).has(key) ? text : changePromptText(text,word,true);
  const {cards} = promptSources(state.selected.values());
  return filterPrompt(text,part=>part!==key || cards.delete(key));
}

// One highlighted word can originate in more than one chip or editable field.
// Change copies of selected items, leaving the catalog and undo snapshots intact.
function removePositiveWord(value, {selectedId, preserveCards = false, random = false} = {}) {
  const word = promptWordKey(value);
  const remove = text => promptTokens(text).has(word) ? changePromptText(text,word,false) : text;
  let keepManual = false;
  for (const [tagId,tag] of state.selected) {
    if (preserveCards && tag.type !== "tag") continue;
    const original = tag.raw || tag.name || "";
    // An unchecked manual pick can share its word with a pin or random extra.
    if (random && !state.fixed.has(tagId)) {
      if (promptTokens(original).has(word)) keepManual = true;
      continue;
    }
    const rest = remove(original);
    if (rest===original && tagId!==selectedId) continue;
    if (tagId===selectedId || !rest.split(",").some(part=>part.trim())) {
      state.selected.delete(tagId);
      state.fixed.delete(tagId);
    } else {
      const kept = {...tag,raw:rest};
      if (tag.name===original || promptWordKey(tag.name || "")===word) {
        kept.name=rest;
        kept.name_zh="";
      }
      if (Array.isArray(tag.tooltip_tags))
        kept.tooltip_tags=tag.tooltip_tags.filter(t=>promptWordKey(t)!==word);
      state.selected.set(tagId,kept);
    }
  }
  for (const input of [els.rawPrefixInput,els.extraDirectionInput])
    input.value=remove(input.value);
  if (random) els.randomExtraInput.value=remove(els.randomExtraInput.value);
  if (state.finalEdited) {
    const text = state.promptSource;
    if (!keepManual) state.promptSource = preserveCards ? editIndependentWord(text,value,false) : remove(text);
    markFinalPromptCurrent();
  }
  syncSelectedCards();
  renderSelected();
  updatePromptFromState();
}

// A manual edit belongs to a specific selection, prefix and direction.
function promptInputSignature(tags=state.selected.values(),rawPrefix=els.rawPrefixInput.value,
    extraDirection=els.extraDirectionInput.value) {
  const entries=Array.from(tags,({id,raw,name})=>({id:id || "",raw:raw || name || ""}));
  return JSON.stringify({raw_prefix:rawPrefix,extra_direction:extraDirection,tags:entries});
}

function markFinalPromptCurrent(tags,edited=true,rawPrefix,extraDirection) {
  editOrigin = null;
  state.finalEdited = edited;
  byId("finalStatus").textContent = edited ? "手动编辑" : "自动组合";
  const signature=promptInputSignature(tags,rawPrefix,extraDirection);
  state.finalPromptSignature=signature;
}

// Use the selection at the start of this edit, so a temporary cut, IME
// composition or undo can recover original card IDs and random-mode pins.
let editOrigin = null;
const wordLabels = new Map();

function rememberLabels(terms, target=wordLabels) {
  for (const [word,zh] of Object.entries(terms || {})) {
    if (typeof zh!=="string" || !zh.trim()) continue;
    const key = promptWordKey(word);
    if (!key || key===promptWordKey(zh)) continue;
    // Plain fields can inherit a weighted label from a parent card.
    const plain=conflictKey(key);
    const label=zh.replace(/^[（({](.+)[：:]\s*[+-]?(?:\d{1,2}|\d*\.\d+)[）)}]$/u,"$1");
    if (!target.has(key)) target.set(key,plain===key ? label : zh);
    if (plain!==key && !target.has(plain)) target.set(plain,label);
  }
}

// Local names belong to a single card, queue snapshot or saved work. Never
// teach the shared dictionary a personal preset title or a whole card name.
function promptLabelsFor(tags, ...sources) {
  const labels=new Map();
  for (const source of sources) rememberLabels(source,labels);
  for (const tag of Array.isArray(tags) ? tags : []) {
    if (!tag || typeof tag!=="object" || tag.type==="artist") continue;
    rememberLabels(tag.tooltip_zh,labels);
    const raw=tag.raw || tag.name;
    if (raw && tag.name_zh && promptParts(raw).length===1)
      rememberLabels({[raw]:tag.name_zh},labels);
  }
  return labels;
}

// A color is unambiguous only before a known physical feature or garment.
// Don't translate arbitrary substrings of a sentence, a title or an artist.
const promptColors=new Map(Object.entries({
  black:"黑色",white:"白色",gray:"灰色",grey:"灰色",silver:"银色",gold:"金色",golden:"金色",
  brown:"棕色",chestnut:"栗色",red:"红色",crimson:"深红色",burgundy:"酒红色",orange:"橙色",
  yellow:"黄色",green:"绿色",teal:"蓝绿色",turquoise:"绿松石色",blue:"蓝色",navy:"藏青色",
  indigo:"靛蓝色",violet:"紫罗兰色",purple:"紫色",lavender:"薰衣草色",pink:"粉色",ivory:"象牙白色",
  "ice blue":"冰蓝色","sky blue":"天蓝色","navy blue":"藏青色","mint green":"薄荷绿色",
  "rose gold":"玫瑰金色","wine red":"酒红色","plum":"梅紫色","coral":"珊瑚色"
}));
function coloredTermZh(key) {
  const match=key.match(/^(?:(very long|long|short) )?(?:(pale|light|deep|dark) )?([a-z]+(?: [a-z]+)??) (hair|eyes|eyebrows|bangs|ponytail|braid|hair ribbon|ribbon|bow|hat|scarf|jacket|coat|blouse|shirt|dress|skirt|pleated skirt|gloves|socks|thighhighs|stockings|boots|lace-up boots|shoes)$/);
  if (!match) return "";
  const [,length,tone,color,noun]=match;
  const shade=promptColors.get(color);
  if (!shade || (length && noun!=="hair")) return "";
  const name=({hair:"头发",eyes:"眼睛",eyebrows:"眉毛",bow:"蝴蝶结"})[noun] || wordLabels.get(noun);
  if (!name) return "";
  const prefix=tone ? (tone==="light" || tone==="pale" ? "浅" : "深") : "";
  const subject=length ? ({"very long":"超长发",long:"长发",short:"短发"})[length] : name;
  return (shade.startsWith(prefix) ? "" : prefix)+shade+subject;
}

function wordZh(word, local) {
  const key = promptWordKey(word);
  if (!key) return "";
  const plain=conflictKey(key);
  if (local) {
    for (const k of [word,key,plain]) {
      const label=local instanceof Map ? local.get(k) : Object.hasOwn(local,k) && local[k];
      if (typeof label==="string" && label.trim() && promptWordKey(label)!==plain) return label;
    }
  }
  if (plain.startsWith("@") && plain!=="@ @") return "";
  const exact=wordLabels.get(key) || wordLabels.get(plain);
  if (exact) return exact;
  // Compose a translation only when every term is known. Leave an unfamiliar
  // name or a sentence intact rather than guessing its meaning from one noun.
  if (plain.startsWith("(") && plain.endsWith(")") && plain.includes(",")) {
    const group=plain.slice(1,-1).replace(/:\s*[+-]?[\d.]+$/,"");
    const parts=promptParts(group).map(part=>wordZh(part.trim(),local));
    if (parts.length && parts.every(Boolean)) return parts.join("、");
  }
  const term=plain.replace(/[.!?]+$/,"");
  return wordLabels.get(term) || coloredTermZh(term);
}

function promptWordLabel(raw, local) {
  const text=raw.replace(/\\([()])/g,"$1");
  const zh=wordZh(raw,local);
  return {zh,name:zh && zh!==text ? text+" · "+zh : text};
}

function tagZh(tag) {
  if (tag.name_zh && promptWordKey(tag.name_zh)!==promptWordKey(tag.name)) return tag.name_zh;
  if (tag.type==="artist" || tag.removeNegative) return "";
  const raw = tag.raw || tag.name || "";
  return wordZh(raw,tag.tooltip_zh) || wordZh(tag.name);
}

function promptTag(raw, zh, sourceGroup) {
  const key = promptWordKey(raw);
  return {id:"prompt-tag-"+encodeURIComponent(key), type:"tag", raw, name:raw,
    name_zh:wordZh(raw,zh ? {[raw]:zh} : null), source:"Prompt Tags", source_group:sourceGroup, tooltip_tags:[raw]};
}

function reconcilePositiveTags(origin) {
  const fields = promptParts(state.promptSource).map(part=>part.trim()).filter(Boolean);
  const values = new Map(fields.map(raw=>[promptWordKey(raw),raw]));
  const picks = new Map(), singles = new Map(), claimed = new Map(), cardWords = new Set();
  function claim(key) {
    claimed.set(key,(claimed.get(key) || 0)+1);
  }
  // The two editable fields have their own controls, not duplicate chips.
  for (const field of [els.rawPrefixInput.value,els.extraDirectionInput.value]) {
    for (const key of promptTokens(field)) claim(key);
  }
  for (const tag of origin.tags) {
    const raw = tag.raw || tag.name;
    const keys = [...promptTokens(raw)];
    if (keys.length===1 && (tag.type==="tag" || tag.type==="artist")) {
      singles.set(keys[0],tag);
      continue;
    }
    // Do not infer a preset from individual words. If part of an existing
    // preset was removed, its remaining words become editable single chips.
    if (!keys.length || !keys.every(key=>values.has(key))) continue;
    picks.set(tag.id,tag);
    for (const key of keys) cardWords.add(key);
  }
  cardWords.forEach(claim);
  const used = new Set();
  for (const raw of fields) {
    const key = promptWordKey(raw);
    const old = singles.get(key);
    if (claimed.get(key)) {
      claimed.set(key,claimed.get(key)-1);
      if (!old) continue; // A separately picked word may share a preset's one occurrence.
    }
    if (used.has(key)) continue;
    used.add(key);
    let tag = old;
    if (old && raw !== old.raw) {
      tag = {...old, raw, name:old.type==="artist" ? raw.slice(1) : raw};
    } else if (!old) {
      const base = basePromptKey(key);
      const expression = expressionLibrary.load().items.find(row=>row.en===base);
      tag = promptTag(raw, expression?.zh,expression ? "expression" : "editor");
      if (/^@\S/.test(raw)) {
        const known = artistView.visibleArtist(key);
        tag = known ? {...known,raw} : {...tag,type:"artist",name:raw.slice(1)};
      }
    }
    picks.set(tag.id,tag);
  }
  state.selected = picks;
  state.fixed = new Set([...origin.fixed].filter(id=>picks.has(id)));
}

function syncEditedPrompt() {
  const origin = editOrigin || {tags:[...state.selected.values()],fixed:new Set(state.fixed),source:state.promptSource};
  state.promptSource=mergeVisibleEdit(origin.source,els.finalPromptInput.value);
  reconcilePositiveTags(origin);
  markFinalPromptCurrent();
  editOrigin = origin;
  syncSelectedCards();
  renderSelected();
  syncTooltipWords();
  r18Library.sync();
  studioDraft.schedule();
}

function updatePromptFromState(force=false){
  const keepEdit=state.finalEdited && !force && promptInputSignature()===state.finalPromptSignature;
  if (!keepEdit) {
    state.promptSource = buildPrompt();
    markFinalPromptCurrent(undefined,false);
  }
  displayEffectivePrompt();
  syncTooltipWords();
  randomMixer.sync();
  r18Library.sync();
  studioDraft.schedule();
}

function togglePromptWord(value, zh, sourceGroup, event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  const raw=String(value ?? "").trim();
  const key = promptWordKey(raw);
  if (!key) return;
  const picked = matchingPromptWord(selectedPromptWords(),key);
  if (picked) {
    removePositiveWord(picked, {preserveCards:true});
    return;
  }
  toggleTag(promptTag(raw,zh,sourceGroup));
}

function isCharacterOutfit(tag) {
  return tag.source_group === "character-outfit";
}

// A manual edit may have removed a whole outfit while keeping a sleeve or
// another word from a separate selection. Never rewrite the edited text here.
function releaseOmittedOutfits() {
  const tags = [...state.selected.values()];
  const outfits = tags.filter(tag => isCharacterOutfit(tag) && !state.fixed.has(tag.id));
  if (!outfits.length) return false;
  const final = promptTokens(state.promptSource);
  let changed = false;
  for (const outfit of outfits) {
    const others = promptTokens([els.rawPrefixInput.value, els.extraDirectionInput.value,
      ...tagPromptValues(tags.filter(tag => tag !== outfit))].join(","));
    const unique = [...promptTokens(outfit.raw)].filter(word => !others.has(word));
    if (unique.length && unique.every(word => !final.has(word))) {
      state.selected.delete(outfit.id);
      changed = true;
    }
  }
  return changed;
}

function editCardPrompt(text, card, removing) {
  if (!removing) {
    const existing = promptTokens(text);
    for (const part of promptParts(card.raw || card.name)) {
      const key = promptWordKey(part);
      if (key && !existing.has(key)) {
        text = changePromptText(text,part.trim(),true);
        existing.add(key);
      }
    }
    return text;
  }
  // Retain words still supplied by another card or an individual selection.
  const keep = promptTokens([els.rawPrefixInput.value, ...tagPromptValues([...state.selected.values()]),
    els.extraDirectionInput.value].join(","));
  const drop = promptTokens(card.raw || card.name);
  return filterPrompt(text,key=>keep.has(key) || !drop.has(key));
}

function toggleTag(tag){
  if (tag.type==="artist") tag = artistView.selectedByKey(promptWordKey(tag.raw)) || tag;
  const removing = state.selected.has(tag.id);
  tag = removing ? state.selected.get(tag.id) : materialSelection(tag);
  // These are alternative recipes. Replace the previous whole preset only.
  // A character's own work tag, individual picks and free text stay intact.
  if (!removing && workStyles.isPreset(tag)) {
    for (const [id,previous] of state.selected) {
      if (!workStyles.isPreset(previous)) continue;
      state.selected.delete(id);
      state.fixed.delete(id);
      if (state.finalEdited) state.promptSource=editCardPrompt(state.promptSource,previous,true);
    }
  }
  if (removing) {
    state.fixed.delete(tag.id);
    state.selected.delete(tag.id);
  } else {
    state.selected.set(tag.id,tag);
    if (!byId("randomActions").hidden) state.fixed.add(tag.id);
  }
  syncSelectedCards();
  renderSelected();
  if (state.finalEdited) {
    const text = state.promptSource;
    state.promptSource = tag.type==="tag" ? editIndependentWord(text, tag.raw, !removing)
      : editCardPrompt(text, tag, removing);
    markFinalPromptCurrent();
  }
  updatePromptFromState();
}

// A card and a picked word can share a name. Keep this distinction in the UI only.
function selectionLabeler(tags) {
  const counts = new Map();
  for (const tag of tags) {
    const key = promptWordKey(tag.name);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return (tag, name = displayName(tag)) => {
    if (counts.get(promptWordKey(tag.name)) < 2 || tag.removeNegative) return name;
    const source = groupNames[tag.type] ? groupNames[tag.type] + "卡"
      : tag.source_group === "r18" ? "R18 词"
      : tag.id?.startsWith("prompt-tag-") ? "关联词" : "独立词";
    return source + " · " + name;
  };
}

// Group names can also contain " · ". Only style the actual translation.
function chipLabel(name, zh) {
  const suffix = zh && " · " + zh;
  if (!suffix || !name.endsWith(suffix)) return escapeHtml(name);
  return escapeHtml(name.slice(0,-suffix.length)) + '<span class="tag-translation">' + escapeHtml(suffix) + '</span>';
}

// Trials and queued jobs share the same chip and optional removal action.
function promptWordChip(raw, labels, removePrefix="", onRemove) {
  const {name,zh}=promptWordLabel(raw,labels);
  return tagChip(name,zh,raw,removePrefix+name,onRemove);
}

function tagChip(name, zh, title, removeLabel, onRemove) {
  const chip = document.createElement("span");
  chip.className = "chip";
  const label = document.createElement("span");
  label.title = title;
  label.innerHTML = chipLabel(name,zh);
  chip.append(label);
  if (!onRemove) return chip;
  const remove = document.createElement("button");
  remove.type = "button";
  remove.innerHTML = studioIcon("close");
  remove.title = removeLabel;
  remove.setAttribute("aria-label",removeLabel);
  remove.addEventListener("click",onRemove);
  chip.append(remove);
  return chip;
}

function renderSelected(){
  els.selectedChips.replaceChildren();
  // Surface a restored outfit first without changing prompt order.
  const positive = promptOrder([...state.selected.values()]);
  const selected = [...positive.filter(isCharacterOutfit), ...positive.filter(tag => !isCharacterOutfit(tag)),
    ...r18Library.negativeChips(), ...outfitPanel.negativeChips()];
  const labelFor = selectionLabeler(selected);
  artistView.renderString();
  byId("selectedCount").textContent = selected.length;
  byId("mobileCount").textContent = selected.length || "";
  els.clearTagsBtn.disabled = selected.length === 0;
  byId("selectedResize").hidden = selected.length === 0;
  if (!selected.length) {
    els.selectedChips.innerHTML = studioIcon("tags") + '<span class="hint">点选素材图片，添加标签</span>';
  }
  for (const tag of selected) {
    const name = isCharacterOutfit(tag) ? "服装组合 · " + displayName(tag) : labelFor(tag);
    const chip = tagChip(name,tagZh(tag),name+" · "+tag.raw,"移除 "+labelFor(tag,tag.name),
      tag.removeNegative || (()=>toggleTag(tag)));
    els.selectedChips.append(chip);
  }
  renderFixedTags(labelFor);
}

function renderFixedTags(labelFor = selectionLabeler(state.selected.values())) {
  randomMixer.sync();
  const selected=Array.from(state.selected.values());
  els.fixedTagsList.replaceChildren();
  if (!byId("randomActions").hidden) byId("selectedResize").hidden = !selected.length;
  if (!selected.length) {
    els.fixedTagsList.innerHTML = '<span class="tag-meta">在素材库点选标签，即可固定到每张图。</span>';
    return;
  }
  for (const tag of selected) {
    const label=Object.assign(document.createElement("label"),{className:"fixed-row"});
    const checked=state.fixed.has(tag.id) ? " checked" : "";
    label.innerHTML=`<input type="checkbox"${checked}>
      <span title="${escapeAttr(tag.raw)}">${chipLabel(labelFor(tag), tagZh(tag))}</span>
    `;
    label.querySelector("input").checked = state.fixed.has(tag.id);
    const pin=label.querySelector("input");
    pin.addEventListener("change",()=>{
      const method=pin.checked ? "add" : "delete";
      state.fixed[method](tag.id);
      randomMixer.sync();
      r18Library.sync();
      studioDraft.schedule();
    });
    els.fixedTagsList.appendChild(label);
  }
}

function setMode(mode){
  const selected=mode==="selected";
  for (const [control,active] of [[els.randomModeBtn,!selected],[els.selectedModeBtn,selected]]) {
    control.classList.toggle("active",active);
  }
  els.selectedModePanel.classList.toggle("hidden",!selected);
  byId("selection").classList.toggle("pinning",!selected);
  byId("selectedResize").setAttribute("aria-controls", selected ? "selectedChips" : "fixedTagsList");
  byId("selectedResize").hidden = !state.selected.size && !(selected &&
    (r18Library.negativeChips().length || outfitPanel.active));
  els.randomModePanel.classList.toggle("hidden",selected);
  els.selectedModeBtn.setAttribute("aria-pressed", String(selected));
  els.randomModeBtn.setAttribute("aria-pressed", String(!selected));
  byId("manualActions").hidden = !selected;
  byId("randomActions").hidden = selected;
  studioQueue.placeStop();
  randomMixer.sync();
  r18Library.sync();
  document.querySelector(".editor-scroll").scrollTop = 0;
}

const negativeInput=byId("negativePromptInput");
function workflowNegative() {
  return state.negativeDefaults[currentWorkflowId()];
}
function refreshNegativeDefault() {
  setNegative(negativeInput.dataset.custom==="true" ? negativeInput.value : null,true);
}
function setNegative(text, restoring=false) {
  const custom=typeof text==="string";
  const fallback=workflowNegative();
  const shown=custom ? text : (fallback ?? "");
  if (negativeInput.value!==shown) negativeInput.value=shown;
  negativeInput.placeholder=custom ? "已留空，本次不使用负向提示词" :
    fallback===undefined ? "未读取到默认内容，仍沿用工作流" : "当前工作流的负向提示词为空";
  negativeInput.dataset.custom=String(custom);
  byId("negativeStatus").textContent=custom ? (text ? "自定义" : "已留空") : "工作流默认";
  byId("resetNegative").disabled=!custom;
  if (!restoring) r18Library.negativeChanged(text);
  randomMixer.sync();
  displayEffectivePrompt();
  r18Library.sync();
  studioDraft.schedule();
}
negativeInput.oninput=()=>setNegative(negativeInput.value);
byId("resetNegative").onclick=()=>setNegative(null);
byId("excludeMale").onclick=r18Library.toggleMale;
els.randomExtraInput.addEventListener("input",()=>{ randomMixer.sync(); r18Library.sync(); });

function restoreDraft(draft, reconcile=false) {
  r18Library.restore(draft.r18);
  outfitPanel.restore(draft.outfit);
  state.selected=new Map(draft.tags.map(tag=>[tag.id,tag]));
  state.fixed=new Set(draft.fixed || []);
  els.rawPrefixInput.value=draft.prefix;
  els.extraDirectionInput.value=draft.extra;
  if (els.randomExtraInput.value) byId("randomExtraEdit").open=true;
  state.promptSource=draft.final ?? buildPrompt();
  if (draft.edited && draft.final != null) releaseOmittedOutfits();
  if (reconcile && draft.edited!==false && draft.final!=null) {
    reconcilePositiveTags({tags:[...state.selected.values()],fixed:state.fixed});
  }
  setNegative(draft.negative, true);
  byId("negativeEdit").open=draft.negativeOpen ?? typeof draft.negative==="string";
  syncSelectedCards();
  renderSelected();
  markFinalPromptCurrent([...state.selected.values()],draft.edited ?? true);
  updatePromptFromState();
  setMode(draft.mode || "selected");
  studioDraft.schedule();
}

function captureDraft() {
  return {tags:[...state.selected.values()],fixed:[...state.fixed],final:state.promptSource,
    r18:r18Library.snapshot(),outfit:outfitPanel.snapshot(),
    prefix:els.rawPrefixInput.value,extra:els.extraDirectionInput.value,edited:state.finalEdited,
    negative:negativeInput.dataset.custom==="true" ? negativeInput.value : undefined,
    negativeOpen:Boolean(byId("negativeEdit").open),mode:byId("manualActions").hidden ? "random" : "selected"};
}

els.clearTagsBtn.addEventListener("click",function clearCurrentTags(){
  state.selected.clear();
  outfitPanel.restore();
  r18Library.clearNegativePicks();
  state.fixed.clear();
  syncSelectedCards();
  state.finalEdited=false;
  renderSelected();
  updatePromptFromState(true);
});
function composeFromFields(){
  updatePromptFromState();
}
els.rawPrefixInput.addEventListener("input",composeFromFields);
els.rawPrefixInput.addEventListener("change", () => updatePromptFromState());
els.extraDirectionInput.addEventListener("input",composeFromFields);
els.finalPromptInput.addEventListener("input", event => {
  if (!event.isComposing) syncEditedPrompt();
});
els.finalPromptInput.addEventListener("compositionend", syncEditedPrompt);
els.finalPromptInput.addEventListener("change", () => {
  editOrigin = null;
  // Apply exclusions on commit, so typing "rainbow" is possible even if "rain" is blocked.
  updatePromptFromState();
});

for (const [button,mode] of [[els.randomModeBtn,"random"],[els.selectedModeBtn,"selected"]]) {
  button.addEventListener("click",()=>setMode(mode));
}

els.resetPrefixBtn.addEventListener("click",function restorePrefix(){
  const prefix=state.defaultPrefix;
  els.rawPrefixInput.value=prefix;
  state.finalEdited=false;
  updatePromptFromState(true);
});
function setAllPins(checked) {
  state.fixed = checked ? new Set(state.selected.keys()) : new Set();
  renderFixedTags();
  r18Library.sync();
  studioDraft.schedule();
}
byId("selectAllFixedBtn").onclick = ()=>setAllPins(true);
byId("clearFixedBtn").onclick = ()=>setAllPins(false);

function initSelectedResize() {
  const handle = byId("selectedResize"), area = els.selectedChips, pins = byId("fixedTagsList");
  const panel = area.closest(".editor-scroll"), actions = panel.querySelector(".generate");
  const storageKey = "anima.studio.selectedHeight", minimum = 34;
  let preferred = 0, drag = null;
  try {
    const saved = Number(localStorage.getItem(storageKey));
    if (Number.isFinite(saved) && saved >= minimum) preferred = saved;
  } catch {}
  const currentList = () => byId("randomActions").hidden ? area : pins;
  function viewportLimit() {
    const available = panel.clientHeight ? panel.clientHeight - actions.offsetHeight - 78 :
      Math.floor((window.innerHeight || 900) * .68);
    return Math.max(140, available);
  }
  function maximum() {
    const bound = viewportLimit();
    return Math.min(bound,currentList().scrollHeight || bound);
  }
  const clamp = value => Math.min(maximum(),Math.max(minimum,Math.round(value)));
  const actual = () => currentList().offsetHeight || (preferred ? clamp(preferred) : 140);
  function sync() {
    // Save a ceiling, never a forced height. A shorter list fits its last row
    // and can grow to this preference again when more tags are added.
    const cap = Math.min(preferred,viewportLimit());
    for (const list of [area,pins]) {
      if (preferred) list.style.setProperty("--selected-height",cap+"px");
      else list.style.removeProperty("--selected-height");
    }
    const max = maximum(), value = Math.min(max,actual());
    handle.setAttribute("aria-valuemin",Math.min(minimum,max));
    handle.setAttribute("aria-valuemax",max);
    handle.setAttribute("aria-valuenow",value);
    handle.setAttribute("aria-valuetext",value+" 像素"+(preferred ? "" : "，默认高度"));
  }
  function save() {
    try {
      if (preferred) localStorage.setItem(storageKey,String(preferred));
      else localStorage.removeItem(storageKey);
    } catch {}
  }
  handle.addEventListener("pointerdown", e=>{
    if (drag || e.button!==0 || e.isPrimary===false || handle.hidden) return;
    drag = {id:e.pointerId, y:e.clientY, height:actual(), prior:preferred};
    handle.setPointerCapture?.(e.pointerId);
    handle.classList.add("dragging");
    e.preventDefault();
  });
  handle.addEventListener("pointermove", e=>{
    if (!drag || drag.id!==e.pointerId || !Number.isFinite(e.clientY)) return;
    preferred = clamp(drag.height + e.clientY - drag.y);
    sync();
  });
  function finish(e) {
    if (!drag || e.pointerId!==drag.id) return;
    if (e.type==="pointercancel") preferred = drag.prior;
    drag = null;
    handle.classList.remove("dragging");
    sync();
    save();
  }
  for (const ev of ["pointerup","pointercancel","lostpointercapture"]) handle.addEventListener(ev,finish);
  function reset() { preferred = 0; sync(); save(); }
  handle.addEventListener("dblclick",reset);
  handle.addEventListener("keydown", e=>{
    if (drag || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key==="Enter") reset();
    else {
      const step = e.shiftKey ? 8 : 34;
      const size = {ArrowUp:actual()-step,ArrowDown:actual()+step,Home:minimum,End:maximum()}[e.key];
      if (!Number.isFinite(size)) return;
      preferred = clamp(size); sync(); save();
    }
    e.preventDefault();
  });
  if (window.ResizeObserver) {
    const watch = new window.ResizeObserver(sync);
    for (const element of [panel,actions,area,pins]) watch.observe(element);
  }
  if (window.MutationObserver) {
    const content = new window.MutationObserver(sync);
    for (const list of [area,pins]) content.observe(list,{childList:true});
  }
  window.addEventListener("resize",sync);
  sync();
}
