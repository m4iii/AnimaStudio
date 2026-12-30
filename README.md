<div align="center">

# <img src="src/PromptStudio/static/anima.svg" width="36" height="35" alt=""> AnimaStudio

**为 [Anima][anima] 和 [ComfyUI][comfy] 设计的本地生图工作台**

用中英文搜索素材，点选标签组合提示词，再从图库复用参数，对比不同画风。

[**下载 v0.1.1 正式版**][package]　·　[首次安装](#首次安装)　·　[从旧版升级](#从旧版升级)　·　[相关项目](#相关项目)　·　[致谢](#资料来源与致谢)　·　[版本记录](CHANGELOG.md)

基于 [amarara69 / AnimaPromptStudio][upstream] 开发，多 LoRA 支持来自 [nregret / Comfyui-Anima-Tools][tools]。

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

适用于 **Windows 10 / 11、Python 3.12**。先启动 [ComfyUI][comfy-docs]，确认能选到 [Anima 的三个模型文件](#模型和可选组件)。安装工具会在本机查找服务、节点和模型，并为 Studio 创建独立的 Python 环境。

### 1. 解压两个 ZIP

| 文件 | 解压后怎么放 |
| --- | --- |
| [AnimaStudio v0.1.1 正式包][package] | 保留 `AnimaStudio-v0.1.1` 文件夹，里面有 `Install.cmd` |
| [AnimaPromptStudio 上游源码 ZIP][base-zip] | 把含 `app.py` 的文件夹改名为 `Upstream`，放在上一个文件夹旁边 |

正式包只提供增强代码和安装工具。安装时会校验[指定版本的上游源码][base]，并读取其中的六份基础词表。已有对应版本的干净源码可以直接复用。

```text
D:\AI\
├── AnimaStudio-v0.1.1\
│   ├── Install.cmd
│   └── src\
├── Upstream\
│   ├── app.py
│   └── data\anima_tools\
└── MyStudio\                安装后才会出现，无需手动创建
```

### 2. 检查环境并安装

在含 `Install.cmd` 的文件夹打开 PowerShell。已有适用的 [Python 依赖包](src/PromptStudio/requirements.txt) 时，把 `.whl` 文件放进 `wheels` 目录并跳过下一条命令。否则，确认可以直连 PyPI 后运行以下命令。

```powershell
py -3.12 -m pip download --only-binary=:all: --dest .\wheels -r .\src\PromptStudio\requirements.txt
```

运行只读检查。确认「上游校验」「基础词表」「离线依赖」都显示了路径，并核对 ComfyUI 端口。

```powershell
.\Install.cmd --check --base ..\Upstream
```

确认后运行安装。安装工具会在同级新建 `MyStudio`，从 `wheels` 离线安装依赖。若 `MyStudio` 已存在，请用 `--out` 指定另一个新目录。

```powershell
.\Install.cmd --base ..\Upstream
```

### 3. 启动 Studio

双击 `MyStudio\Start_Studio.cmd`，打开终端显示的地址，通常是 [127.0.0.1:7862](http://127.0.0.1:7862)。以后分别启动 ComfyUI 和这个脚本即可，无需再运行安装程序。

<details>
<summary><strong>没有识别到 ComfyUI、端口被占用，或安装提示缺少依赖？</strong></summary>

| 检查结果 | 处理方式 |
| --- | --- |
| 找到多个 ComfyUI 或服务离线 | 启动目标实例。`--comfy` 指向含 `main.py` 的目录，`--comfy-port` 指定它的 API 端口 |
| 找不到上游源码或词表 | 确认 `Upstream` 内直接可见 `app.py`。用 `--base` 指定源码，用 `--tags` 指定兼容的六份 JSON 所在目录 |
| 模型未识别 | 查看[模型清单](#模型和可选组件)。用 `--models` 指定模型根目录，在 ComfyUI 中确认能选到相应文件 |
| Studio 端口被占用 | 默认从 7862 开始尝试空闲端口，也可以用 `--studio-port` 指定 |
| 只显示「程序已组装」 | 准备好离线依赖后执行下方补装命令，保留已组装的目录 |

**自定义安装路径**（请替换示例路径和端口）

```powershell
.\Install.cmd --base ..\Upstream --comfy D:\AI\ComfyUI --comfy-port 8188 --out D:\AI\MyStudio --wheels D:\AI\wheels
```

**给已组装的工作区补装依赖**

```powershell
.\Install.cmd --dependencies ..\MyStudio --wheels .\wheels
```

本机路径保存在 `MyStudio\Runtime\studio-paths.json`。修改服务器地址或端口前请备份 `MyStudio\PromptStudio\config.json`，服务仅供本机访问。

</details>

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

在「已安装」查看本地兼容文件。点封面放大，点「加载」把它加入创作面板，再按需开关和调整权重。卡片右下角依次提供复制触发词、查看本地位置和查看下载地址，有对应信息才会显示。

<details>
<summary><strong>配置多 LoRA、Turbo 和 Civitai 下载</strong></summary>

1. 将 [Comfyui-Anima-Tools 3.4.2][node] 安装到 ComfyUI 的 `custom_nodes`，重启 ComfyUI。建议在安装 Studio 前完成，检查结果中的「多 LoRA 节点」应为「已注册」。若需手动指定节点，在安装命令中用 `--tools` 指向可信的插件目录，Studio 会加载其中的管理器模块。
2. 将兼容 Anima 的 LoRA 放在 `MyStudio\LoRA`。如果 ComfyUI 看不到它们，请在 ComfyUI 原有启动命令后加上 `--extra-model-paths-config "D:\AI\MyStudio\extra_model_paths.yaml"`，按实际路径修改后重启。
3. 「快速生成 · Turbo」还需要 [CircleStone Labs 的加速权重][loras] `anima-turbo-lora-v0.2.safetensors`。
4. 部分 [Civitai](https://civitai.com/) 资源需要授权。在「LoRA 管理器 → 密钥管理」中添加或删除本机凭据。请勿把密钥写入仓库、截图或问题反馈。

</details>

<details>
<summary><strong>在线更新、预览图与本地词库</strong></summary>

- 安装工具会在常用目录和 PATH 查找 DirectFetch、[FlowWatch][flow]。在线更新和远程下载需要这两个工具，发布包不含它们。也可以在启动前设置 `ANIMA_DIRECT_FETCH`、`ANIMA_FLOWWATCH`，指定各自的可执行文件路径。无法核实直连时，请到 [Releases][releases] 查看版本。
- 如果已在本机准备好获授权的扩展词库，可以在启动 Studio 前设置 `ANIMA_ENABLE_LOCAL_LIBRARIES=1`。部分中文对照、预览图和画师统计依赖本地资料。缺少这些数据时，仍可输入英文提示词生成。

</details>

两张截图均来自独立演示环境，点击可看大图。风景由本地 Anima 生成，卡片名称、LoRA 和统计数字用于演示。发布包不含模型、个人图库或第三方预览库。

## 从旧版升级

点顶栏版本号查看可用更新，也可以在 GitHub 核对[最新正式版](https://github.com/m4iii/AnimaStudio/releases/latest)。**只有点击「更新并重启」才会安装**。正式版只检查正式发布，日常提交不会触发升级。

- **v0.1.1 及后续正式版** 支持在页面内更新。安装前会校验安装包、备份程序。正在生成或下载时会暂缓更新。
- **v0.1.1 Beta** 可在页面选择 v0.1.1 正式版，安装后回到正式渠道。
- **v0.1.0** 的页面只支持下载。首次升级需要按下面的步骤迁移一次。

<details>
<summary><strong>从 v0.1.0 迁移到 v0.1.1</strong></summary>

关闭旧 Studio。按[首次安装](#首次安装)准备好两个 ZIP，保留原工作区。在新版 `Install.cmd` 所在目录打开 PowerShell，把 `..\MyStudio` 换成原工作区的路径，目录里应有 `PromptStudio` 和 `Runtime`。

```powershell
.\Install.cmd --upgrade ..\MyStudio --base ..\Upstream
```

迁移会保留配置、模型、作品、词表、工作流和 Python 环境。遇到本地程序改动时会停止，请另选新目录安装并手动合并定制内容。迁移成功后按原方式启动。

</details>

<details>
<summary><strong>更新失败时，去哪里找备份和日志？</strong></summary>

安装前会核对来源、版本、ZIP 大小和 SHA-256。启动检查失败时，更新程序会尝试恢复旧版。备份位于工作区的 `Backups`，日志路径为 `Backups/Studio-版本号-任务编号/install.log`。请保留 `Runtime/studio-update` 内的安装记录和上游文件。若上游版本或 Python 依赖有变，请按该版发布说明部署。

</details>

## 相关项目

| 项目 | 与 AnimaStudio 的关系 |
| --- | --- |
| [amarara69 / AnimaPromptStudio][upstream] | 原版提示词工作台和基础词表。本项目在[固定提交][base]上扩展了素材检索、随机搭配、图库和 LoRA 管理 |
| [ComfyUI][comfy] · [官方文档][comfy-docs] | 在本机运行工作流，向 Studio 返回进度和生成结果 |
| [CircleStone Labs / Anima][anima] · [官方 LoRA][loras] | 提供基础模型、文本编码器、VAE 和可选加速权重 |
| [nregret / Comfyui-Anima-Tools][tools] | 提供 `AnimaMultiLoraLoader` 节点。管理器复用该项目的 LoRA 索引和下载任务模块 |

## 资料来源与致谢

感谢下列作者和社区。这里列出的是功能和数据出处，首次安装无需逐项下载。

- **角色与画师**　[AnimaDex](https://github.com/zetaneko/AnimaDex) 为 Anima Tools 的角色库和分类筛选提供了设计参考。[Anima Style Explorer](https://anima.mooshieblob.com/) 提供画师名单和画风样图，Studio 通过 [AnimaTags-DB](https://github.com/nregret/AnimaTags-DB) 查找预览。
- **词条与翻译**　[danbooru-tags-data-zh](https://github.com/amenorira/danbooru-tags-data-zh) 用于中文对照。[danbooru-tag-list](https://github.com/BetaDoggo/danbooru-tag-list/releases/tag/Model-Tags) 的 `anima-1.0.csv` 用于核对服饰词条。
- **画师常见标签**　[sd-webui-artist-mixer 的离线索引](https://github.com/MnemosyneRin/sd-webui-artist-mixer/releases/tag/v1.0.0) 提供 Danbooru 作品标签统计。
- **服装与作品画风**　[Dressing-doll](https://github.com/nregret/Dressing-doll) 提供服装标签与配图参考。[Bangumi](https://bgm.tv/) 的作品条目用于匹配游戏和动漫封面。封面仅供浏览。
- **扩展词库**　「千藤的衣柜」（叫我千藤就好了）、「渡鸦的构图鉴」（渡鸦）和「凉夏之夜的构图风格」（凉夏之夜）。[Anima Tools 词库说明](https://github.com/nregret/Comfyui-Anima-Tools/blob/0aeab65241893d9783946892c8b215f09f96ab27/README.md#L83-L96) 记录了作者与 [QuickTagCloud](https://novelai.quicktagcloud.com/) 来源。

## 开发与许可

<details>
<summary><strong>源码结构、离线组装与发版检查</strong></summary>

[`src/`](src/) 存放新增文件，[`changes/`](changes/) 存放改动片段。[`assembly.json`](assembly.json) 记录上游版本和校验值。以下命令只组装程序，虚拟环境和启动方式需自行配置。

```powershell
python assemble.py --base ..\Upstream --out ..\MyStudio
```

发版前同步更新 `assembly.json`、`studio_release.py`、`index.html.part` 和 [CHANGELOG.md](CHANGELOG.md)。审核改动后运行测试并在独立目录验证生成的 ZIP。

```powershell
python -m unittest test_deploy
python release.py --base ..\Upstream --refresh
```

发布附件命名为 `AnimaPromptStudio-v0.x.y.zip`。预发布版本使用 `-alpha.N` 或 `-beta.N` 后缀，并在 GitHub 标记为 Pre-release。

</details>

[MIT 许可](LICENSE) 适用于本项目的新增代码与文档。上游程序、模型及第三方资料的许可范围见 [NOTICE.md](NOTICE.md)。

[package]: https://github.com/m4iii/AnimaStudio/releases/download/v0.1.1/AnimaPromptStudio-v0.1.1.zip
[releases]: https://github.com/m4iii/AnimaStudio/releases
[upstream]: https://github.com/amarara69/AnimaPromptStudio
[base]: https://github.com/amarara69/AnimaPromptStudio/tree/9b034218a5f8cae3eca4eaedafd74bc54e9b2c81
[base-zip]: https://github.com/amarara69/AnimaPromptStudio/archive/9b034218a5f8cae3eca4eaedafd74bc54e9b2c81.zip
[comfy]: https://github.com/Comfy-Org/ComfyUI
[comfy-docs]: https://docs.comfy.org/
[anima]: https://huggingface.co/circlestone-labs/Anima
[weights]: https://huggingface.co/circlestone-labs/Anima/tree/main/split_files
[loras]: https://huggingface.co/circlestone-labs/Anima-Official-LoRAs
[tools]: https://github.com/nregret/Comfyui-Anima-Tools
[node]: https://github.com/nregret/Comfyui-Anima-Tools/tree/0aeab65241893d9783946892c8b215f09f96ab27
[flow]: https://github.com/m4iii/FlowWatch
