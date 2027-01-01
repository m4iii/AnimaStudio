<div align="center">

# <img src="src/PromptStudio/static/anima.svg" width="36" height="35" alt=""> AnimaStudio

**为 [Anima][anima] 和 [ComfyUI][comfy] 设计的本地生图工作台**

用中英文搜索素材，点选标签组合提示词，再从图库复用参数，对比不同画风。

[**下载项目 ZIP**][package]　·　[首次安装](#首次安装)　·　[相关项目](#相关项目)　·　[致谢](#资料来源与致谢)　·　[版本记录](CHANGELOG.md)

独立运行的网页工作台，连接本机 [ComfyUI][comfy]。一个安装包即可配置 Studio。

</div>

[![AnimaStudio 素材库与创作面板。左侧按地点、天气和光线筛选，中间浏览场景卡，右侧编辑中英标签并提交生成](docs/images/studio.png)](docs/images/studio.png)

## 从一张海岸图开始

试试把正午的海岸换成日落。两次生成沿用相同的 Seed 和采样设置，只改时间与光线，方便对比。

1. **选场景。** 搜索 `海岸` 或 `coast`，点素材卡选一组提示词，点卡片上的标签图标可以逐个选词。要试下面这个例子，在空白工作区打开「手动 → 补充描述」，粘贴这一行即可。

   ```text
   no humans, scenery, ocean, sailboat, summer, clear sky, midday, sunlight
   ```

2. **生成正午的海岸。** 确认顶栏显示「ComfyUI 在线」，选择「标准质量 · Anima Base」，勾选「提交到 ComfyUI」，生成 1 张。
3. **换成日落。** 在「生成图库」打开第一张图，点「复用全部设置」。在「最终提示词」里把 `midday, sunlight` 换成 `sunset, golden hour`，再生成一张，打开预览用左右方向键对比。

想一次试几种搭配？切到「随机」，勾选需要固定的标签，只开启想变化的类别。点「试搭一组」先看提示词，满意后再提交。

## 首次安装

适用于 **Windows 10 / 11 和 Python 3.12**。电脑上需要已有 [ComfyUI][comfy-docs] 和 [Anima 的三个模型文件](#模型和可选组件)。本说明适用于带 `resources/tags` 的独立源码包。[v0.1.1 正式包](https://github.com/m4iii/AnimaStudio/blob/v0.1.1/README.md) 请参阅该版说明。

1. **启动 ComfyUI。** 保持目标实例运行，安装器就能读取它的端口和模型列表。
2. **解压 AnimaStudio，双击 `Install.cmd`。** 安装器会在解压目录旁创建 `MyStudio`，配置模型、LoRA 目录和独立的 Python 环境。无需另行下载 AnimaPromptStudio、安装自定义节点或打开 Manager。
3. **双击 `MyStudio\Start_Studio.cmd`。** 在浏览器打开终端显示的本机地址，通常是 [127.0.0.1:7862](http://127.0.0.1:7862)。以后启动 ComfyUI 和这个脚本即可。

随包提供六份基础词表。缺少的 Python 依赖和三份社区扩展词库会优先从本机缓存补齐，再尝试校验并直连下载。扩展词库暂时不可用时，仍能使用基础词表。关闭 Studio 后再次运行 `Install.cmd` 可补装缺失词库，保留工作区里的个人文件。

<details>
<summary><strong>环境检查、自定义路径与离线安装</strong></summary>

在 `Install.cmd` 所在目录打开 PowerShell。运行 `.\Install.cmd --check` 可查看检测结果，不写入工作区。

| 情况 | 处理方法 |
| --- | --- |
| 有多套 ComfyUI | 用 `--comfy` 指向含 `main.py` 的目录，`--comfy-port` 指定服务端口 |
| 模型位于其他目录 | 确认 ComfyUI 已能选到三个模型。可用 `--models` 指定模型根目录 |
| 改安装位置或网页端口 | 用 `--out` 指定工作区，`--studio-port` 指定网页端口。默认从 7862 开始寻找空闲端口 |
| 网络不可用 | 将符合[依赖清单](requirements.txt)的 Windows Python 3.12 二进制包放到 `wheels` 文件夹，运行 `.\Install.cmd --offline` |
| 已有扩展词库 | 可将 `qianteng.json`、`raven.json`、`composition_style.json` 放入工作区的 `Datasets/extensions`。新装时也可用 `--libraries` 指定独立数据目录 |

```powershell
.\Install.cmd --comfy D:\AI\ComfyUI --comfy-port 8188 --out D:\AI\MyStudio
```

本机路径保存在 `MyStudio\Runtime\studio-paths.json`，服务地址保存在 `MyStudio\PromptStudio\config.json`。安装器不会改写 ComfyUI 的安装目录或下载模型权重。

</details>

### 卸载 Studio，保留个人数据

先退出 Studio，再双击工作区里的 `Uninstall.cmd`。核对目录后输入 `Y` 并回车，直接回车可取消。只想预览时，在工作区运行 `.\Uninstall.cmd --dry-run`。

卸载会保留**模型、LoRA、图库、个人配置、工作流、词库和备份**，也不会改动 ComfyUI。只移除安装清单中未改动的程序文件，以及由安装器创建且未改动的独立 Python 环境。以后用 `Install.cmd` 装回原目录，就能继续使用保留的数据。

## 模型和可选组件

**第一次生图可以先用标准工作流，跳过 LoRA 配置。** 在 [Anima 官方模型目录][weights] 找到下面三个文件，确认 ComfyUI 能选到它们。已有的模型可以复用，安装工具不会下载权重。

| 组件 | 文件名 | ComfyUI 常用目录 |
| --- | --- | --- |
| 扩散模型 | `anima-base-v1.0.safetensors` | `models/diffusion_models` |
| 文本编码器 | `qwen_3_06b_base.safetensors` | `models/text_encoders` |
| VAE | `qwen_image_vae.safetensors` | `models/vae` |

### LoRA 管理器

比较 LoRA 效果时，先从图库复用一张图的全部设置。在「自定义组合 · 多 LoRA」里保持同一组提示词和 Seed，每次只调整一个 LoRA 的权重。

[![深色主题下的 LoRA 管理器。已安装列表以卡片展示样图、作者、版本、文件大小和加载按钮](docs/images/loras.png)](docs/images/loras.png)

在「已安装」查看本地兼容文件。点封面放大，点「加载」把它加入创作面板，再按需开关和调整权重。单击文件夹图标可在资源管理器中选中该文件，右键单击可复制完整路径。单击链条图标可在新标签页打开对应版本的 Civitai 原页，右键单击可复制下载地址。

<details>
<summary><strong>配置多 LoRA、Turbo 和 Civitai 下载</strong></summary>

1. **当前源码版**内置 LoRA 文件索引和下载记录。生成时，Studio 按列表顺序为每个启用且权重非零的 LoRA 串联一个 ComfyUI 原生 `LoraLoaderModelOnly` 节点。无需安装额外节点。使用旧版工作流时，Studio 在提交前转换节点，保留原文件。
2. 将兼容的 LoRA 放到安装器显示的 LoRA 目录。安装器优先使用 ComfyUI 已映射的目录。若使用备用目录 `MyStudio\LoRA` 且 ComfyUI 看不到它们，请在 ComfyUI 原有启动命令后加上 `--extra-model-paths-config "D:\AI\MyStudio\extra_model_paths.yaml"`，按实际路径修改后重启。
3. 「快速生成 · Turbo」还需要 [CircleStone Labs 的加速权重][loras] `anima-turbo-lora-v0.2.safetensors`。
4. 部分 [Civitai](https://civitai.com/) 资源需要授权。在「LoRA 管理器 → 密钥管理」中添加或删除本机凭据。请勿把密钥写入仓库、截图或问题反馈。

</details>

<details>
<summary><strong>在线更新和远程下载</strong></summary>

- 安装工具会在常用目录和 PATH 查找 DirectFetch、[FlowWatch][flow]。运行中的 Studio 检查更新和下载远程资源需要这两个工具，发布包不含它们。也可以在启动前设置 `ANIMA_DIRECT_FETCH`、`ANIMA_FLOWWATCH`，指定各自的可执行文件路径。无法核实直连时，请到 [Releases][releases] 查看版本。
- 安装期间若未配置这两个工具，安装器会检查 Windows 物理网卡和目标路由。无法确认直连时会停止对应下载，可以使用离线包。

</details>

两张截图均来自独立演示环境，点击可看大图。风景由本地 Anima 生成，卡片名称、LoRA 和统计数字用于演示。发布包不含模型、个人图库或第三方预览库。

## 相关项目

| 项目 | 与 AnimaStudio 的关系 |
| --- | --- |
| [amarara69 / AnimaPromptStudio][upstream] | 感谢[原版工作台][base]为本项目早期开发提供基础，尤其是提示词编辑与素材选择的交互思路。当前版本独立安装、运行和更新 |
| [ComfyUI][comfy] · [官方文档][comfy-docs] | 在本机运行工作流，通过原生节点加载 LoRA，向 Studio 返回进度和生成结果 |
| [CircleStone Labs / Anima][anima] · [官方 LoRA][loras] | 提供基础模型、文本编码器、VAE 和可选加速权重 |

## 资料来源与致谢

感谢下列作者和社区。这里列出的是功能和数据出处，首次安装无需逐项下载。

- **基础词表**　画师、角色、角色官方资料、服装、场景与动作六份表从 Comfyui-Anima-Tools 的公开数据转换而来。[数据来源与许可](resources/NOTICE.md) 中列出了对应版本。
- **角色与画师**　[Anima Style Explorer](https://anima.mooshieblob.com/) 提供画师名单和画风样图，Studio 通过 [AnimaTags-DB](https://github.com/nregret/AnimaTags-DB) 查找预览。想了解角色数据库和多维筛选，也可以参考 [AnimaDex](https://github.com/zetaneko/AnimaDex)。
- **词条与翻译**　[danbooru-tags-data-zh](https://github.com/amenorira/danbooru-tags-data-zh) 用于中文对照。[danbooru-tag-list](https://github.com/BetaDoggo/danbooru-tag-list/releases/tag/Model-Tags) 的 `anima-1.0.csv` 用于核对服饰词条。
- **画师常见标签**　[sd-webui-artist-mixer 的离线索引](https://github.com/MnemosyneRin/sd-webui-artist-mixer/releases/tag/v1.0.0) 提供 Danbooru 作品标签统计。
- **服装与作品画风**　[Dressing-doll](https://github.com/nregret/Dressing-doll) 提供服装标签与配图参考。[Bangumi](https://bgm.tv/) 的作品条目用于匹配游戏和动漫封面。封面仅供浏览。
- **扩展词库**　「千藤的衣柜」（叫我千藤就好了）、「渡鸦的构图鉴」（渡鸦）和「凉夏之夜的构图风格」（凉夏之夜）。[Anima Tools 词库说明](https://github.com/nregret/Comfyui-Anima-Tools/blob/0aeab65241893d9783946892c8b215f09f96ab27/README.md#L83-L96) 记录了作者与 [QuickTagCloud](https://novelai.quicktagcloud.com/) 来源。

## 开发与许可

[`src/`](src/) 包含 Studio 完整程序和工作流。[`assembly.json`](assembly.json) 记录文件清单与校验值，[`resources/catalogs.json`](resources/catalogs.json) 记录词库来源、条数与摘要。仅需在本机组装一份程序时，运行 `python assemble.py --out ..\StudioTest`。需要独立环境和启动脚本时使用 `Install.cmd`。

```powershell
python -m unittest test_deploy test_uninstall test_standalone
python release.py --preview --out dist
```

`--preview` 仅在本机生成试用 ZIP。审核源码变更后可加 `--refresh` 刷新文件校验值。正式打包前同步更新 `assembly.json`、`studio_release.py`、`index.html` 与 [CHANGELOG.md](CHANGELOG.md) 中的版本号。正式附件命名为 `AnimaStudio-v0.x.y.zip`。

[MIT 许可](LICENSE) 适用于本项目作者编写的代码与文档。第三方资料与模型的来源见 [NOTICE.md](NOTICE.md)。

[package]: https://github.com/m4iii/AnimaStudio/archive/refs/heads/main.zip
[releases]: https://github.com/m4iii/AnimaStudio/releases
[upstream]: https://github.com/amarara69/AnimaPromptStudio
[base]: https://github.com/amarara69/AnimaPromptStudio/tree/9b034218a5f8cae3eca4eaedafd74bc54e9b2c81
[comfy]: https://github.com/Comfy-Org/ComfyUI
[comfy-docs]: https://docs.comfy.org/
[anima]: https://huggingface.co/circlestone-labs/Anima
[weights]: https://huggingface.co/circlestone-labs/Anima/tree/main/split_files
[loras]: https://huggingface.co/circlestone-labs/Anima-Official-LoRAs
[flow]: https://github.com/m4iii/FlowWatch
