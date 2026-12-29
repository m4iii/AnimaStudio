"use strict";

// Studio-only browsing metadata. Numbers refer to stable suffixes on the
// installed entries, never to array positions. Match garment details against
// prompts, since a note may describe alternatives not present in the outfit.
const communityFilters = (() => {
  const wardrobe = [
    ["toolsCategory","穿搭主题",[
      ["日常休闲","casual everyday 便服 休闲风",[5,8,10,12,14,15,20,33,35,45,54,61,64,71,73,79,98,119]],
      ["秋冬穿搭","autumn winter warm 寒冬 保暖",[22,23,32,34,66,86,88,103,122]],
      ["街头与亚文化","street subculture 地雷系 潮流",[1,2,3,4,120]],
      ["洛丽塔与哥特","lolita gothic 洋装",[21,31,40,43,87,100,101,123]],
      ["校园与运动","school sports 校服 运动服",[9,39,65,67,68,72,75,78,107]],
      ["职业与正装","professional formal work uniform 职业装 制服",[17,18,19,26,56,57,62,76,81,108,109]],
      ["军装与战术","military tactical 作战 军服",[38,77,96,104]],
      ["贵族与礼服","noble aristocratic ceremonial bridal 婚礼 华服",[11,13,106,111,117]],
      ["传统与地域服饰","traditional historical regional 民族 古装",[6,24,30,63,74,80,82,84,97,115,125]],
      ["神职与巫女","clergy religious priest shrine 宗教 神官",[16,27,28,118,121]],
      ["奇幻冒险","fantasy adventurer rpg 西幻 冒险者",[25,36,41,42,85,89,90,95,102,105,113,114,124]],
      ["节日装扮","holiday seasonal festival 节庆",[37,46,47,48,49,50,51,52,53,70,83]],
      ["舞台演出","stage performance 演出服",[91,92,93,94,99]],
      ["角色扮演","cosplay costume 角色装",[7,29,44,55,69,112,116]],
      ["特殊剪裁","cutout unconventional outfits 特殊服饰",[58,59,60,110]],
    ]],
    ["toolsMotif","风格与角色",[
      ["汉服","hanfu 中式 汉元素",[30,74,80,82,84,97,111,125]],
      ["和风","japanese 和服 日式",[16,53,57,67,115]],
      ["学院风","preppy school uniform 学生 校服",[4,40,68,72,75,107]],
      ["洛丽塔","lolita 洋装",/\b(?:lolita|ouji fashion)\b/],
      ["哥特","goth gothic 暗黑",/\bgothic\b/],
      ["军旅风","military 军风 军装",[77,85,96,101,102,104,106]],
      ["女仆","maid メイド",[2,56,57,69]],
      ["管家与执事","butler steward",[18,19,76]],
      ["医生与护士","medical doctor nurse 医护 白大褂",[46,81,109,110]],
      ["骑士与剑客","knight swordsman ronin 武士",[25,89,105,115,124]],
      ["魔法与仙侠","magical witch mage wuxia xianxia 魔法少女 武侠",[7,30,37,82,90,112,125]],
      ["偶像","idol stage 舞台服",[91,92,93,94,112]],
      ["兔女郎","bunny bunnysuit",[58,59]],
      ["万圣节","halloween 万圣夜",[37,46,47,48,49,50,51,52,53]],
      ["圣诞节","christmas santa 圣诞装",[70,83]],
      ["婚礼","wedding bridal 婚纱 嫁衣",[111,117]],
    ]],
    ["toolsPiece","服装单品",[
      ["连衣裙","dress one piece 洋裙",/(?<!cross-)\bdress\b(?! (?:shirt|pants))/],
      ["裙装与裙摆","skirt miniskirt 半身裙 短裙 长裙",/\b(?:mini|over|under)?skirts?\b/],
      ["长裤","trousers pants slacks",/\b(?:pants|trousers|slacks)\b/],
      ["短裤","shorts bloomers",/\b(?:shorts|bloomers)\b/],
      ["衬衫与上衣","shirt blouse top",/\b(?:shirt|blouse|undershirt|crop top|tank top|tube top|knit top)\b/],
      ["毛衣与开衫","sweater cardigan 针织衫",/\b(?:sweater|cardigan|knit top)\b/],
      ["夹克与短外套","jacket blazer",/\b(?:jacket|blazer)\b/],
      ["风衣","trench coat",/\btrench coat\b/],
      ["大衣","coat overcoat 长外套",[8,10,17,23,32,50,62,66,76,77,79,82,85,86,88,95,104,106,108,113,115,116,119,120,122]],
      ["西装","suit 正装",[18,19,38,62,76,107,108]],
      ["马甲与背心","vest waistcoat",/\b(?:vest|waistcoat)\b/],
      ["披风与斗篷","cape cloak mantle poncho 披肩",/\b(?:cape|capelet|cloak|mantle|poncho|pelerine|shawl)\b/],
      ["长袍","robe cassock 袍服",/\b(?:robes?|cassock|kimono)\b/],
      ["连体衣","bodysuit leotard 连身衣",/\b(?:bodysuit|leotard)\b/],
      ["护甲","armor knight 铠甲 盔甲",[25,42,50,82,89,124]],
      ["围裙","apron",/\bapron\b/],
    ]],
    ["toolsAccessory","配饰与鞋袜",[
      ["帽子与冠饰","hat cap beret crown 贝雷帽",/\b(?:hat|cap|beret|crown|tiara|mitre)\b/],
      ["发饰与头巾","hair ornament hairband veil headdress 发箍 头纱",/\b(?:hairband|hairclip|hair (?:clip|bow|flower|ornament|stick|accessor(?:y|ies))|veil|headdress|headpiece|hairpins?)\b/],
      ["领带与领结","necktie bowtie ascot cravat",/\b(?:necktie|bow ?tie|ascot|cross tie|cravat|jabot tie)\b/],
      ["围巾","scarf neck wrap",/\b(?:scarf|neck wrap)\b/],
      ["手套","gloves gauntlets",/\b(?:gloves?|gauntlets?|yugake)\b/],
      ["腰带与腰封","belt sash obi",/\b(?:belts?|sash|obi)\b(?! bag)/],
      ["项链与颈饰","necklace pendant choker 项圈",/\b(?:necklace|choker|pendant|usekh collar)\b/],
      ["包袋","bag handbag satchel pouch 手提包",/\b(?:bag|handbag|satchel|pouch(?:es)?)\b/],
      ["连裤袜与打底裤","pantyhose tights leggings 丝袜",/\b(?:pantyhose|tights|leggings)\b/],
      ["长筒袜与过膝袜","thighhighs stockings 大腿袜 丝袜",/\b(?:thigh[ -]?highs?|stockings)\b/],
      ["靴子","boots 长靴 短靴",/\bboots\b/],
    ]],
    ["toolsFabric","材质与装饰",[
      ["格纹","plaid checkered tartan 格子",/\b(?:plaid|checkered|tartan|argyle|grid pattern)\b/],
      ["蕾丝","lace 花边",/\blace\b/],
      ["荷叶边","frills ruffles 褶边",/\b(?:frills?|frilled|frilly|ruffles?|ruffled)\b/],
      ["刺绣","embroidery embroidered 绣花",/\bembroider(?:ed|y)\b/],
      ["毛绒","fur fluffy fleece 毛领",/\b(?:fur|furry|fleece)\b/],
      ["皮革","leather 皮质",/\bleather\b/],
      ["丝绸与缎面","silk satin 真丝",/\b(?:silk|silken|satin)\b/],
      ["薄纱与透纱","sheer chiffon transparent 雪纺",/\b(?:sheer|translucent|chiffon|see-through)\b/],
      ["蝴蝶结与丝带","bow ribbon 缎带",/\b(?:bows?|ribbons?)\b/],
      ["花卉元素","floral flower rose 花朵 玫瑰",/\b(?:flowers?|floral|rose|sunflower|peony|lily)\b/],
      ["束腰与系带","corset lacing 绑带",/\b(?:corset|lacing|cross-laced)\b/],
    ]],
  ];

  const composition = [
    ["toolsCategory","场景类型",[
      ["市集与店铺","market store shop 夜市 商店 摊位",[3,4,6,10,12,29,34,40,46]],
      ["街道与小巷","street alley 老街 胡同 街景",[2,36,51,58,63]],
      ["水岸与桥梁","waterfront river seaside bridge 海边 河畔 运河 石桥",[1,9,16,39,48,54,55]],
      ["车站与铁路","station railway platform bus shelter 站台 铁轨 公交亭",[5,18,22,33]],
      ["山林与田园","forest mountain field countryside 森林 乡间 山野",[11,15,31,37,49,56,57,64]],
      ["公园与庭院","park courtyard garden 园林 花园",[20,24,41,44,52,60]],
      ["咖啡馆与茶屋","cafe coffee tea house 茶室",[19,35,38,50]],
      ["居家与旅宿","home room cabin living room 室内 客厅 温泉",[17,21,23,45,47,53,59,62]],
      ["屋顶与阳台","rooftop balcony 天台 楼顶",[13,14,26,32]],
      ["节庆活动","festival celebration 祭典 灯会",[7,42,43,61]],
      ["校园与文艺空间","campus observatory art studio 学校 画室 天文台",[25,27,30]],
      ["幻想与超现实","fantasy surreal 梦境 奇幻",[8,28]],
    ]],
    ["toolsSubjects","主体人数",[
      ["单人主体","solo single subject 1girl 单人",/^(?!2girls\b)/],
      ["双人互动","two people pair duo 2girls 双人",/\b2girls\b/],
    ]],
    ["toolsShot","景别",[
      ["大特写","extreme close-up 极近特写",/\(extreme close-up\b/],
      ["特写","close-up closeup 近景",/\(close-up\b/],
      ["中近景","tight medium shot 半身近景",/\(tight medium shot\b/],
      ["中景","medium shot 半身",/\(medium shot\b/],
      ["牛仔镜头","cowboy shot 大腿以上 七分身",/\(cowboy shot\b/],
    ]],
    ["toolsAngle","镜头视角",[
      ["平视","eye-level eye level",/\beye-level\b/],
      ["俯拍","high angle from above 俯视",/\bhigh angle\b/],
      ["仰拍","low angle from below 仰视",/\blow angle\b/],
      ["侧面","side view profile 侧拍",/\b(?:from the side|to the side|in profile)\b/],
      ["斜侧面","three-quarter view 三分之四视角 斜角",/\bthree-quarter view\b/],
      ["背面","from behind back view 背影 后方",/\bfrom behind\b/],
      ["动态与追拍","dynamic angle panning shot 跟拍",/\b(?:dynamic angle|panning shot)\b/],
    ]],
    ["toolsTime","时段",[
      ["清晨","morning early morning 早晨 晨光",[29,55]],
      ["白天","daytime daylight afternoon 日间 午后",[10,11,12,17,18,19,21,23,27,28,30,36,38,40,45,47,49,50,51,52,53,54,57,58]],
      ["黄昏与日落","sunset dusk twilight golden hour 黄昏 傍晚 夕阳 暮色",[3,5,13,14,15,16,26,32,35,37,39,41,48,64]],
      ["夜晚","night nighttime 夜景 夜间",[2,4,6,7,9,20,25,34,42,43,44,46,56,59,61,62]],
    ]],
    ["toolsSeason","季节",[
      ["春季","spring 春天 春日 樱花季",[1,18,19,20,21,30,31,49,50,52]],
      ["夏季","summer 夏天 夏日 盛夏",[6,22,24,33,34,36,42,53,54,55,56]],
      ["秋季","autumn fall 秋天 秋日",[7,11,13,15,37,38,39,44,57,58,59,60]],
      ["冬季","winter 冬天 冬日 寒冬",[17,40,41,61,62,63,64]],
    ]],
    ["toolsWeather","天气与自然",[
      ["雨中","rain rainy storm 雨天 暴雨",[22,23]],
      ["雨后","after rain wet 雨后初晴",[6,24,31,33]],
      ["雪景","snow snowfall 雪天 雪后",[40,61,63,64]],
      ["雾气与蒸汽","mist steam haze 水雾 晨雾",[49,55,62]],
      ["樱花","sakura cherry blossoms 夜樱",[1,18,19,20,21,52]],
      ["花丛与花田","flowers field bouquet 鲜花 花束 花海",[9,12,29,49,51,55]],
      ["秋叶","autumn leaves maple ginkgo 枫叶 银杏 落叶",[11,15,38,57,58,59,60]],
    ]],
    ["toolsLighting","光影与构图",[
      ["散景与浅景深","bokeh shallow depth of field 背景虚化 光斑",[3,7,10,12,14,29,30,31,34,40,41,42,45,46,49,50,52,56,60,62]],
      ["倒影与反射","reflection mirrored surface 水面 镜面",[1,6,15,16,19,22,24,33,39,44]],
      ["窗光与光束","window light sunbeams rays 丁达尔光 窗边光",[7,10,17,21,27,28,38,45,57]],
      ["树影与斑驳光","dappled sunlight tree shadows 树荫",[11,15,51,53,57]],
      ["轮廓光与剪影","rim light silhouette backlight 逆光",[6,13,26,37,48]],
      ["灯笼与天灯","lanterns sky lantern 花灯",[2,3,5,42,43,44]],
      ["城市夜灯","neon city lights market lights 霓虹 夜市灯光",[4,6,9,14,16,22,34,39,41,46]],
      ["星空与月色","stars milky way moonlight 银河 月光",[8,9,25,44,59]],
      ["发光与投影","glow projection spotlight 萤火虫 光轨 灯光秀",[7,8,20,56,61]],
      ["前景框景","framing foreground frame 前景遮挡",[1,9,19,29,36,53]],
    ]],
    ["toolsActivity","主体动作",[
      ["回眸","looking back turning back 回头",[2,7,16,34,37,42,54]],
      ["抬头仰望","looking up 抬头 仰望",[11,20,43,51,53,61]],
      ["眺望与凝视","gazing looking out 远望 窗外",[13,19,22,35,48,55,64]],
      ["闭目放松","eyes closed 闭眼",[11,14,26,45,50,52,62]],
      ["阅读与书写","reading writing books 看书 写字",[5,10,17,40]],
      ["饮食与烘焙","food drink cooking tea 品茶 甜点 饮品",[2,3,6,19,34,38,47,50,59,63]],
      ["园艺与插花","gardening flower arranging 花艺 浇花",[12,21,29,32,49]],
      ["音乐与舞蹈","music dance guitar headphones 弹唱 耳机",[9,26,45,52]],
      ["散步与运动","walking cycling skating hiking 骑车 徒步 运动",[20,24,36,37,39,41,54,63]],
      ["与自然互动","nature animal butterfly deer 触水 蝴蝶 喂鹿",[1,15,30,31,56,60]],
    ]],
  ];

  // The first field partitions the collection. Other fields can overlap,
  // or be absent when the prompt gives no evidence (e.g. unspecified season).
  function build(rows, key) {
    const catalogs = new Map();
    for (const [source, definition] of [["qianteng",wardrobe],["composition_style",composition]]) {
      const items = rows.filter(row=>row.source===source);
      if (!items.length) continue;
      const fields = definition.map(([id,label,rules],index)=>{
        const options = rules.map(([label,aliases,rule])=>({
          value:label,label,aliases:[aliases],rule,count:0
        }));
        for (const row of items) {
          const code = Number(row.id.slice(-4));
          const prompt = row.raw.toLowerCase();
          const choices = options.filter(({rule})=> Array.isArray(rule) ? rule.includes(code) :
            rule.test(prompt));
          if (index===0 && !choices.length) {
            let other = options.find(option=>option.value==="未分类");
            if (!other) {
              other = {value:"未分类",label:"未分类",aliases:["uncategorized"],rule:[],count:0};
              options.push(other);
            }
            choices.push(other);
          }
          for (const choice of choices) choice.count++;
          const values = choices.map(option=>option.value);
          (row.browse ||= {})[id] = values;
          // Keep search and display metadata separate from prompt and draft fields.
          if (values.length) row.search += "\n"+values.map(key).join("\n");
        }
        const values = options.filter(option=>option.count);
        return {id,label,total:values.length,values,searchable:true,collapsed:index>0};
      });
      catalogs.set(source,fields);
    }
    return catalogs;
  }

  // Choose one value per facet. Each counter ignores its own facet
  // so users can see which alternatives remain after all the other filters.
  function filter(rows, fields, filters, sidebar) {
    const columns = fields.map(({id,values})=>({
      id, selected:filters[id], counts:new Map([["",0],...values.map(option=>[option.value,0])])
    }));
    const active = columns.filter(column=>column.selected?.size);
    const result = [];
    for (const row of rows) {
      const misses = active.filter(c=>!row.browse[c.id].some(v=>c.selected.has(v)));
      if (!misses.length) result.push(row);
      if (misses.length>1) continue;
      for (const column of misses.length ? misses : columns) {
        // Count each row once under "全部", even for overlapping tags.
        column.counts.set("",column.counts.get("")+1);
        for (const value of row.browse[column.id]) {
          column.counts.set(value,column.counts.get(value)+1);
        }
      }
    }
    for (const {id,counts,selected} of columns) {
      for (const button of sidebar.querySelectorAll('[data-facet-option="'+id+'"]')) {
        const value=button.dataset.value, count=counts.get(value) || 0;
        button.lastElementChild.textContent=count.toLocaleString();
        button.disabled=!!value && !count && !selected?.has(value);
      }
    }
    return result;
  }
  return {build,filter};
})();
