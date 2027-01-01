"use strict";
// An allowlist of editor operations. No selector, script, arbitrary URL or file-path commands.
// Slow reads precede commit(). Only the synchronous edit can update the draft and its undo stack.
const studioOperations=(()=>{
  const snapshots=new Map();

  function describe() {
    return {editor_api:2, manual_count:Number(els.manualCount.value)||null, manual_submit:!!els.submitComfyInput.checked,
      negative_input:negativeInput.value, preview_prompt:randomMixer.previewPrompt,
      custom_loras:localControls.snapshot().stack, snapshot_names:[...snapshots.keys()],
      outfit_exclusions:outfitPanel.snapshot() || [],view:els.workspace.classList.contains("gallery-mode") ?
        galleryView() : state.activeGroup};
  }
  function capture() {
    return {draft:captureDraft(), generation:{...generationSettings(),mix:randomMixer.snapshot()},
      random_extra:els.randomExtraInput.value, extraOpen:byId("randomExtraEdit").open,
      manual_submit:!!els.submitComfyInput.checked,trial:randomMixer.trial()};
  }
  function restore(saved) {
    applyGenerationSettings(saved.generation);
    // An editor can be between keystrokes. Restoration must not turn an empty field into a default.
    const g=saved.generation;
    els.imageWidthInput.value=g.width;
    els.imageHeightInput.value=g.height;
    els.stepsInput.value=g.steps;
    els.cfgInput.value=g.cfg;
    els.manualCount.value=g.count;
    els.batchCountInput.value=g.randomCount;
    els.randomExtraInput.value=saved.random_extra;
    els.submitComfyInput.checked=saved.manual_submit;
    restoreDraft(saved.draft);
    byId("randomExtraEdit").open=saved.extraOpen;
    randomMixer.restoreTrial(saved.trial);
    updateActionLabels();
  }
  async function snapshot({action,name,overwrite},ctx) {
    name=name.trim();
    if (!name || name.length>80) throw Error("请输入 1 到 80 个字符的快照名称");
    if (action==="save") {
      if (snapshots.has(name) && !overwrite) throw Error("同名快照已存在");
      if (!snapshots.has(name) && snapshots.size>=12) throw Error("请先删除不再需要的快照");
      snapshots.set(name,capture());
    } else {
      const saved=snapshots.get(name);
      if (!saved) throw Error("当前页面没有这个快照");
      if (action==="delete") snapshots.delete(name);
      else {
        if (saved.generation.workflow==="custom") checkedLoras(saved.generation.local.stack,await loraInventory.read(true));
        ctx.commit(()=>restore(saved));
      }
    }
    return {action,name};
  }

  async function editBatch({editor={},settings={},patch={},add=[],remove=[],count=1,materials=[]},ctx) {
    // Resolve each library at most once per batch. Do not toggle one chip at a time.
    if (materials.length) {
      const sources=new Map(),pin=new Set(patch.fixed ?? state.fixed);
      for (const {library,id,word,pin:fixed} of materials) {
        if (!sources.has(library)) sources.set(library,new Map((await rows(library)).map(r=>[rowId(r),r])));
        const row=sources.get(library).get(id);
        if (!row || (word!==undefined && !row.parts?.includes(word))) throw Error("找不到指定的素材或关联词");
        const adult=row.adult || (library==="r18" && row);
        if (adult && r18Library.isNegative(adult)) {
          if (fixed) throw Error("负向词无法固定");
          editor.negative=changePromptText(editor.negative ?? negativeInput.value,adult.en,true);
          continue;
        }
        const tag=adult ? r18Library.selection(adult) : material(row,library,word);
        add.push(tag);
        if (fixed) pin.add(tag.id);
      }
      patch.fixed=[...pin];
    }
    const {loras,workflow,manual_count,manual_submit,prompt,prefix,extra,negative,outfit_exclusions,...inputs}=editor;
    const values={...settings,...inputs};
    if (values.seed!=null && !generationRules.validSeed(values.seed)) throw Error("Seed 超出范围");
    if (manual_count>state.manualLimit) throw Error("生成张数超出限制");
    if (outfit_exclusions?.some(id=>!outfitPanel.layers.some(l=>l.id===id && l.off))) throw Error("未知服装部位");
    const mode=workflow ?? (loras ? "custom" : currentWorkflowId());
    const option=state.workflows.find(item=>item.id===mode);
    if (!option || (loras && mode!=="custom")) throw Error("请选择可用的工作流，LoRA 仅支持自定义组合");
    if (negative!==undefined && "exclude_male" in values) throw Error("请分开设置完整负向词与排除选项");
    const stack=loras ?? localControls.snapshot().stack;
    if (mode==="custom" && (workflow || loras)) checkedLoras(stack,await loraInventory.read(true));
    return ctx.commit(({mergedDraft,writeControls,writePanel})=>{
      let draft=captureDraft();
      if (add.length || remove.length) draft=mergedDraft(draft,{add,remove});
      if (draft.tags.length>512) throw Error("工作区标签数超限");
      if (patch.fixed) {
        const ids=new Set(draft.tags.map(tag=>tag.id));
        if (patch.fixed.some(id=>!ids.has(id))) throw Error("不能固定重复或不存在的标签");
        draft.fixed=patch.fixed;
      }
      if (workflow!==undefined || loras) {
        const switching=mode!==currentWorkflowId();
        state.activeWorkflowId=els.workflowSelect.value=mode;
        if (workflow!==undefined) applyWorkflowDefaults(option,true);
        else if (switching) {
          // Changing the stack alone keeps the user's resolution and sampling controls.
          applyWorkflowDefaults(option,false);
          refreshNegativeDefault();
        }
        localControls.restore({...localControls.snapshot(),stack,mode});
      }
      if (prefix!==undefined) draft.prefix=prefix;
      if (extra!==undefined) draft.extra=extra;
      if (outfit_exclusions) draft.outfit=outfit_exclusions;
      if (prompt!==undefined || prefix!==undefined || extra!==undefined) {
        draft.final=prompt ?? null;
        draft.edited=prompt!=null;
      }
      if (patch.mode) draft.mode=patch.mode;
      if (manual_count!==undefined) els.manualCount.value=String(manual_count);
      if (manual_submit!==undefined) els.submitComfyInput.checked=manual_submit;
      if (add.length || remove.length || patch.fixed || [prompt,prefix,extra,outfit_exclusions].some(v=>v!==undefined)) {
        restoreDraft(draft,prompt!=null);
      }
      if (negative!==undefined) setNegative(negative);
      writeControls(values);
      if (Object.keys(patch).length) {
        const panel={mode:draft.mode,...patch};
        writePanel(panel,randomMixer.prepare(panel),true);
      }
      if (!Object.keys(patch).length && (manual_count!==undefined || manual_submit!==undefined)) updateActionLabels();
      studioDraft.schedule();
      return {count,tag_count:state.selected.size,workflow:currentWorkflowId()};
    });
  }

  async function preview({remove_indices},ctx) {
    if (!byId("manualActions").hidden) {
      if (remove_indices) throw Error("请在随机模式下编辑试搭");
      if (els.useLlmInput.checked) throw Error("请在页面确认需要联网的提示词润色");
      updatePromptFromState();
      const {payload}=await manualRequest(manualRunCount(),{...generationInputs(),...localControls.payload(),...promptOptions()});
      const prepared=await api("/api/prepare-prompt",{method:"POST",body:JSON.stringify(payload)});
      ctx.current();
      return {final_prompt:prepared.final_prompt,negative_prompt:payload.negative_prompt ?? negativeInput.value,
        count:payload.count,workflow_id:payload.workflow_id};
    }
    if (remove_indices) ctx.commit(()=>randomMixer.removeTrial(remove_indices));
    else await randomMixer.tryMix(true);
    const text=randomMixer.previewPrompt;
    if (text===null) throw Error("试搭条件已变化，请重新试搭");
    return {final_prompt:text,words:promptParts(text).map(s=>s.trim()).filter(Boolean)};
  }

  async function generate({task_id,submit}) {
    const random=byId("manualActions").hidden;
    if (!state.taskTracking || !state.taskQueue) throw Error("当前服务无法跟踪队列");
    if ((random ? els.randomUseLlmInput : els.useLlmInput).checked) throw Error("请在页面确认需要联网的提示词润色");
    if (submit!==!!(random ? els.randomSubmitComfyInput : els.submitComfyInput).checked) {
      throw Error("提交选项与网页不一致，请确认生成或仅保存工作流");
    }
    return runGeneration(random ? "random" : "generate",task_id);
  }

  function page(items,{page=1,page_size=20},pick) {
    const first=(page-1)*page_size;
    return {total:items.length,page,page_size,items:items.slice(first,first+page_size).map(pick)};
  }
  async function rows(library,q="") {
    if (library==="words") {
      const {items}=await catalogWords.searchWords(q);
      return items.map(({row,zh,path})=>row.name_zh===zh && row.category===path[0] ?
        row : {...row,name_zh:zh,category:path[0]});
    }
    if (library==="work-styles") return workStyles.matches(q);
    if (library==="expression") {
      await expressionLibrary.loadView();
      return q ? expressionLibrary.matches(q) : expressionLibrary.load().items;
    }
    const source=library==="tools" ? toolsLibrary : library==="my-tags" ? toolsLibrary.personal : r18Library;
    const items=(await source.load()).items;
    const tokens=q.trim().split(/\s+/).map(library==="r18" ? filterKey : toolsLibrary.searchKey).filter(Boolean);
    return !tokens.length ? items : items.filter(row=>tokens.every(k=>row.search.includes(k)));
  }
  const rowId=row=>String(row.id || row.en || row.raw);
  async function search(args) {
    const list=await rows(args.library,args.q);
    return page(args.source ? list.filter(r=>r.source===args.source) : list,args,row=>({
      id:rowId(row),source:row.source,name:row.name || row.en,zh:row.name_zh || row.zh,
      raw:row.raw || row.en,category:row.category,words:row.parts
    }));
  }
  function material(row,library,word) {
    if (library==="expression") return promptTag(row.en.replace(/[()]/g,"\\$&"),row.zh,"expression");
    if (word || row.parts.length===1) {
      const raw=word || row.parts[0];
      return promptTag(raw,row.tooltip_zh?.[raw] || row.name_zh,row.source);
    }
    return toolsLibrary.preset(row);
  }
  async function pick({library,id,word},ctx) {
    const row=(await rows(library)).find(r=>rowId(r)===id);
    if (!row) throw Error("未找到这个词条或素材卡");
    if (word!==undefined && !row.parts?.includes(word)) throw Error("关联词不属于这张卡片");
    return ctx.commit(()=>{
      if (row.adult || library==="r18") r18Library.toggle(row.adult || row);
      else {
        const tag=material(row,library,word);
        if (tag.type==="tag") togglePromptWord(tag.raw,tag.name_zh,tag.source_group);
        else toggleTag(tag);
      }
      return {id,tag_count:state.selected.size};
    });
  }
  async function favorite({id,tag,...change}) {
    if (tag.type==="artist") {
      if (!Object.keys(change).length) throw Error("缺少画师设置");
      await artistView.edit(tag,change,true);
    } else {
      if (Object.keys(change).length!==1 || change.favorite===undefined) throw Error("普通素材只支持收藏");
      if (state.liked.has(id)!==change.favorite) toggleLike(tag);
    }
    return {id,...change};
  }
  async function reuse({name,trash,mode},ctx) {
    const run=await fetchWorkRecord(name,trash);
    ctx.current();
    if (mode==="all") {
      await reuseWork(run,()=>{ctx.current();return true;},message=>{throw Error(message);});
    } else ctx.commit(()=>{
      if (mode==="prompt") useWorkPrompt(run);
      else {
        const seed=run.workflow?.seed;
        if (!generationRules.validSeed(seed)) throw Error("该作品缺少可复用的 Seed");
        localControls.setSeed(String(seed));
      }
    });
    return {name,mode};
  }

  async function gallery({records,action,trash=false,confirm,originals=false,index=0},ctx) {
    if (changingWorks || packingImages || deleteDialog.open) throw Error("图库操作进行中");
    if (action==="delete" || action==="restore") {
      if (action==="delete" && confirm!=="permanent") throw Error("永久删除需要明确确认");
      if (action==="restore" && (!trash || originals)) throw Error("只能从回收区还原");
      changingWorks=true;
      try {
        const result=await changeWorks(records,action,originals,trash);
        for (const {name} of records) picked.delete(name);
        refreshGallerySoon();
        return {count:result.count,originals:result.originals};
      } finally { changingWorks=false;syncPicked(); }
    }
    if (records.length>1 && action!=="download" && action!=="copy_prompt") throw Error("请选择一件作品");
    if (records.length>1 && action==="download") {
      const response=await studioRequest("/api/generated/download",galleryRequest(records,trash));
      if (!response.ok) throw Error("请刷新图库并重新选择");
      const blob=await response.blob();
      if (blob.type!=="application/zip" || !blob.size) throw Error("打包失败");
      const url=URL.createObjectURL(blob);
      setTimeout(()=>URL.revokeObjectURL(url),30000);
      downloadGalleryFile(url,"AnimaStudio.zip");
      return {count:records.length};
    }
    if (action==="copy_prompt") {
      const data=await api("/api/generated/selection-prompts",galleryRequest(records,trash));
      ctx.current();
      await writeClipboard(data.prompts.filter(Boolean).join("\n\n"));
    } else {
      const run=await fetchWorkRecord(records[0].name,trash);
      if (run.revision!==records[0].revision) throw Error("作品已变化，请重新选择");
      ctx.current();
      const image=run.images[index];
      if (!image?.asset_path) throw Error("未找到图片");
      const url=generatedAssetUrl(image.asset_path,trash);
      if (action==="download") downloadGalleryFile(url,image.filename);
      if (action==="reveal") await openGalleryLocation({},{asset_path:image.asset_path,trash},msg=>{throw Error(msg);});
      if (action==="preview") imageViewer.openRecord(run,index,trash);
      if (action==="copy_image") {
        const img=new Image();
        img.src=url;
        await img.decode();
        await writeClipboardImage(img);
      }
    }
    return {count:records.length};
  }

  async function navigate({view,group="all",q="",panel="find",open=true,theme}) {
    if (picking || changingWorks) throw Error("请先结束图库选择");
    switch (view) {
      case "catalog":
        if (![...state.groups.map(item=>item.id),"all","tools","my_tags","r18","expression","work-styles"].includes(catalogParent(group)) ||
            (isWordView(group) && !hasWordView(catalogParent(group)))) throw Error("未知素材分类");
        setGalleryMode(false);
        switchCatalogGroup(group,q);
        break;
      case "search":
        if (!q.trim()) throw Error("请提供搜索词");
        setGalleryMode(false);
        await studioSearch.find(q);
        break;
      case "gallery":
      case "favorites":
      case "trash":
        await setGalleryMode(true,view==="favorites");
        if (state.galleryTrash!==(view==="trash")) await switchGallery(view==="trash");
        if (state.galleryQuery!==q || gallerySearch.keys().length) {
          gallerySearch.restore({query:q,draft:q});
          await loadGallery();
        }
        break;
      case "editor": setGalleryMode(false);setPanel(open);break;
      case "loras": window.animaLoras.openHub(panel);break;
      case "theme": window.studioTheme.choose(theme);break;
      case "log": await openLogs();break;
      case "versions": byId("studioVersion").onclick();break;
    }
    return {view};
  }
  function viewInfo() {
    const gallery=els.workspace.classList.contains("gallery-mode");
    const search=!byId("searchPage").hidden;
    return {group:state.activeGroup,view:gallery ? galleryView() : search ? "search" : "catalog",
      q:gallery ? state.galleryQuery : state.query, sort:state.sort, sample:artistView.previewMode(),
      sorts:[...sortOptionsForGroup().map(item=>item.id),...(state.query ? ["relevance"] : [])],
      zoom:Number(byId(gallery ? "galleryZoom" : search ? "searchZoom" : "zoom").value),
      filters:Object.entries(state.filters).flatMap(([field,values])=>Array.from(values,value=>({field,value})))};
  }
  function visibleFacets() {
    return Array.from(els.facetFilters.querySelectorAll("[data-facet-option]"),button=>({
      field:button.dataset.facetOption,value:button.dataset.value,label:button.dataset.label || button.textContent.trim()}));
  }
  function readView(args) {
    const info=viewInfo(), q=filterKey(args.q || "");
    const list=info.view==="catalog" ? visibleFacets().filter(row=>!q || filterKey(row.label+" "+row.value).includes(q)) : [];
    return {...info,...page(list,args,row=>row)};
  }
  async function filterView({facets,sort,zoom,sample}) {
    const info=viewInfo();
    if (info.view!=="catalog" && (facets || sort || sample)) throw Error("请先切换到素材库");
    if (sort && !info.sorts.includes(sort)) throw Error("未知排序选项");
    if (facets) {
      const choices=visibleFacets();
      if (facets.some(f=>!choices.some(c=>c.field===f.field && c.value===f.value))) throw Error("当前页面没有此筛选项");
      if (!facets.length) state.filters={};
      for (const {field,value} of facets) setFacetChoice(field,value);
      updateRandomFilterHint();
      updateFilterControls();
      await loadFacets();
      if (!sort || sort===state.sort) await loadTags();
    }
    if (sort) catalogSort.choose(sort);
    if (sample) artistView.chooseMode(sample);
    if (zoom!==undefined) {
      const slider=byId(info.view==="search" ? "searchZoom" : info.view==="catalog" ? "zoom" : "galleryZoom");
      slider.value=String(zoom);
      slider.oninput();
      slider.onchange();
    }
    return viewInfo();
  }
  const actions=new Map([
    ["read_view",readView],["filter_view",filterView],
    ["update_editor",(editor,ctx)=>editBatch({editor},ctx)],["edit_batch",editBatch],
    ["snapshots",snapshot],["generate_current",generate],["preview_current",preview],
    ["search_library",search],["pick_material",pick],["set_favorite",favorite],
    ["reuse_work",reuse],["gallery_action",gallery],["view_studio",navigate],
    ["list_loras",args=>window.animaLoras.readLocal(args,page)],
    ["lora_action",(args,ctx)=>window.animaLoras.operate(args,ctx)]
  ]);
  function run(name,args,ctx) {
    if (!actions.has(name)) throw Error("当前页面不支持此操作");
    return actions.get(name)(args,ctx);
  }
  return {capture,restore,describe,run};
})();
