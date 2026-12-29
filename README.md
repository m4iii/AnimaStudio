# AnimaStudio

**在浏览器里挑素材、组合提示词，用本机 ComfyUI 生成图片，再回到图库复用参数、比较效果。**

AnimaStudio 基于 [amarara69 的 Anima Prompt Studio](https://github.com/amarara69/AnimaPromptStudio) 开发，扩展了中英素材检索、随机搭配、生成图库和 LoRA 管理。生图时，[ComfyUI](https://github.com/Comfy-Org/ComfyUI) 在本机运行 [CircleStone Labs 的 Anima](https://huggingface.co/circlestone-labs/Anima) 工作流。多 LoRA 加载和管理器接入了 [nregret 的 Comfyui-Anima-Tools](https://github.com/nregret/Comfyui-Anima-Tools)。

[下载 v0.1.1 正式版](https://github.com/m4iii/AnimaStudio/releases/download/v0.1.1/AnimaPromptStudio-v0.1.1.zip) · [首次安装](#首次安装) · [从旧版升级](#从旧版升级) · [相关项目](#相关项目) · [资料来源与致谢](#资料来源与致谢) · [版本记录](CHANGELOG.md)

## 素材库与创作面板

[![素材库与创作面板。左侧筛选场景，中间浏览素材，右侧查看中英标签、编辑最终提示词并提交到 ComfyUI](docs/images/studio.png)](docs/images/studio.png)

1. **挑素材。** 在「场景」搜索海岸，点击卡片加入整组提示词。悬停后可以只选海洋、帆船或白云。右侧橙色标签再点即可移除。
2. **确定想保留的内容。** 手动模式可编辑最终提示词和负向提示词。切到随机模式，勾选固定标签，再指定画师、服装、场景和动作的搭配范围。
3. **生成并比较。** 确认顶栏显示 ComfyUI 在线，先用「标准质量」生成一张。打开「生成图库」放大查看，复用提示词或 Seed，每次只改一个因素，方便比较效果。

## LoRA 管理器

在「已安装」查看本地兼容文件。点封面放大，点「加载」把它加入创作面板，再按需开关和调整权重。卡片右下角依次提供复制触发词、查看本地位置和查看下载地址，有对应信息才会显示。

[![深色模式的 LoRA 管理器。每张卡片显示样图、名称、作者、版本、文件大小与加载操作](docs/images/loras.png)](docs/images/loras.png)

点击截图可以查看原图。两张图均来自独立演示环境，风景由本地 Anima 生成，卡片名称、LoRA 和统计数据用于演示。安装包不含示例模型或预览库。

## 相关项目

| 用途 | 项目与依赖 | 在 Studio 中的作用 |
| --- | --- | --- |
| 安装工作台 | [AnimaPromptStudio 指定提交](https://github.com/amarara69/AnimaPromptStudio/tree/9b034218a5f8cae3eca4eaedafd74bc54e9b2c81) | 提供上游应用和基础词表。安装工具在本机校验源码，再合入本项目的改动 |
| 启动网页 | Python 3.12 和 [Python 依赖清单](src/PromptStudio/requirements.txt) | Flask 提供本地网页和接口，Requests 与 websocket-client 用于通信 |
| 标准生图 | [ComfyUI](https://github.com/Comfy-Org/ComfyUI) · [安装文档](https://docs.comfy.org/) · [Anima 模型文件](https://huggingface.co/circlestone-labs/Anima/tree/main/split_files) | Studio 向本机 ComfyUI 提交工作流，ComfyUI 加载模型并返回结果 |
| 多 LoRA 和 Turbo | [Comfyui-Anima-Tools 3.4.2](https://github.com/nregret/Comfyui-Anima-Tools/tree/0aeab65241893d9783946892c8b215f09f96ab27) · [官方 LoRA](https://huggingface.co/circlestone-labs/Anima-Official-LoRAs) | 自定义和 Turbo 工作流使用 `AnimaMultiLoraLoader` 节点。管理器复用 Anima Tools 的模型索引和下载任务模块 |
| 在线更新与下载 | DirectFetch 和 [FlowWatch](https://github.com/m4iii/FlowWatch) | 分别负责直连下载和线路核验，需另行准备 |
| 查找 LoRA | [Civitai](https://civitai.com/) | 提供模型信息、样图和下载。部分资源需要账号授权 |

## 资料来源与致谢

以下项目为素材检索、分类和预览提供参考。首次安装无需逐项下载。第三方扩展词库、图片和统计索引由使用者按需在本机准备，详见 [来源及许可范围](NOTICE.md)。

| 功能 | 来源与用途 |
| --- | --- |
| 角色与画师 | [AnimaDex](https://github.com/zetaneko/AnimaDex) 是 Anima Tools 角色库和筛选设计的参考。[Anima Style Explorer](https://anima.mooshieblob.com/) 提供画师名单与画风样图，Studio 通过 [AnimaTags-DB](https://github.com/nregret/AnimaTags-DB) 的资源路径查找预览 |
| 中英词条 | [danbooru-tags-data-zh](https://github.com/amenorira/danbooru-tags-data-zh) 用于本地中文对照。[danbooru-tag-list](https://github.com/BetaDoggo/danbooru-tag-list/releases/tag/Model-Tags) 的 `anima-1.0.csv` 用于核对补充服饰词条 |
| 画师常见标签 | [sd-webui-artist-mixer 的离线索引](https://github.com/MnemosyneRin/sd-webui-artist-mixer/releases/tag/v1.0.0) 提供 Danbooru 作品标签统计，用于筛选画师常见的题材和画法 |
| 服装与作品画风 | [Dressing-doll](https://github.com/nregret/Dressing-doll) 提供服装标签与配图参考。[Bangumi](https://bgm.tv/) 的作品条目用于匹配游戏和动漫封面，封面只用于浏览 |
| 扩展词库 | 「千藤的衣柜」（叫我千藤就好了）、「渡鸦的构图鉴」（渡鸦）和「凉夏之夜的构图风格」（凉夏之夜）。[Anima Tools 的词库说明](https://github.com/nregret/Comfyui-Anima-Tools/blob/0aeab65241893d9783946892c8b215f09f96ab27/README.md#L83-L96) 记录了各词库的作者和 [QuickTagCloud](https://novelai.quicktagcloud.com/) 来源 |

## 首次安装

适用于 **Windows 10/11、Python 3.12** 和能独立运行的 ComfyUI。建议先打开 ComfyUI，安装工具便能从本机 API 确认端口、节点和模型名称。工具只在本机查找文件，不修改 ComfyUI 环境，不下载模型。

### 1. 准备文件

- 解压 [正式版附件](https://github.com/m4iii/AnimaStudio/releases/latest) 中的 `AnimaPromptStudio-v0.1.1.zip`。下列 PowerShell 命令在解压后包含 `Install.cmd` 的目录执行。
- 准备 [AnimaPromptStudio 指定提交](https://github.com/amarara69/AnimaPromptStudio/tree/9b034218a5f8cae3eca4eaedafd74bc54e9b2c81) 的干净源码。将包含 `app.py` 和 `data/anima_tools` 的目录放在本项目旁边，命名为 `Upstream`，或保留该提交 ZIP 解压后的原目录名。已有匹配的上游源码可直接复用。组装前会逐项核对摘要。
- 将可信的 Python 依赖轮子放在本项目的 `wheels` 目录，也可用 `--wheels` 指定现有目录。环境与安装目标一致、已确认能直连 PyPI 时，可以预先准备这些包。

```powershell
python -m pip download --only-binary=:all: --dest .\wheels --requirement .\src\PromptStudio\requirements.txt
```

### 2. 检测并安装

```powershell
.\Install.cmd --check
.\Install.cmd
```

第一条只做检查。第二条也可双击运行，默认在同级新建 `MyStudio`，使用独立的 `.venv` 离线安装依赖。已存在的工作区不会被覆盖。发现多个运行实例时，用 `--comfy-port` 指定目标。

| 自动检测项目 | 找不到时 |
| --- | --- |
| 本机 ComfyUI 服务、常规目录、便携版目录 | 用 `--comfy` 指向含 `main.py` 的目录，用 `--comfy-port` 指定 API 端口 |
| 上游源码和六份基础词表 | 用 `--base` 指定上游目录，或加 `--tags` 指定兼容的本地词表 |
| Anima Tools、多 LoRA 节点 | 需要多 LoRA 时，安装并启用[对应版本的节点](#相关项目)后重启 ComfyUI。仅对信任的其他版本使用 `--tools` 指定目录，因为 Studio 会导入其管理器模块 |
| 模型与子目录 | 用 `--models` 指向模型根目录。API 返回的模型相对路径会写入新建的工作流 |
| 离线依赖包、DirectFetch、FlowWatch | 缺少轮子可在组装后补装。直连工具由使用者另行准备，详见下文 |

自定义安装示例，路径仅作示意。

```powershell
.\Install.cmd --base ..\Upstream --comfy D:\AI\ComfyUI --comfy-port 8188 --out D:\AI\MyStudio --wheels D:\AI\wheels
```

如果提示「程序已组装」但虚拟环境尚未就绪，准备好轮子后补装，无须重复组装。

```powershell
.\Install.cmd --dependencies ..\MyStudio --wheels .\wheels
```

### 3. 启动

双击新工作区的 `Start_Studio.cmd`，打开它打印的本机地址，通常是 [http://127.0.0.1:7862](http://127.0.0.1:7862)。端口占用时安装工具会选择其他空闲端口，也可在安装时指定 `--studio-port`。启动器只启动 Studio，ComfyUI 保留原来的启动方式。

本机路径保存在工作区的 `Runtime/studio-paths.json`。如需调整端口或服务地址，先备份 `PromptStudio/config.json`。请仅在回环地址运行。

## 模型和可选组件

标准工作流使用 [Anima 官方模型仓库](https://huggingface.co/circlestone-labs/Anima/tree/main/split_files) 中对应的三个 Safetensors 文件。检测到已有文件会复用原路径。API 能列出名称只说明模型已注册，实际生成仍取决于权重和显存等运行条件。

| 组件 | 文件名 | ComfyUI 常用目录 |
| --- | --- | --- |
| 扩散模型 | `anima-base-v1.0.safetensors` | `models/diffusion_models` |
| 文本编码器 | `qwen_3_06b_base.safetensors` | `models/text_encoders` |
| VAE | `qwen_image_vae.safetensors` | `models/vae` |

- **多 LoRA。** 把 Anima LoRA 放入工作区的 `LoRA` 文件夹。ComfyUI 也需要能找到它们。若尚未映射，请在原有启动命令中加入 `--extra-model-paths-config` 和工作区内 `extra_model_paths.yaml` 的绝对路径。Studio 使用基础模型文件头核对兼容性。Turbo 工作流还需对应的加速权重。
- **在线功能。** 页面检查更新、下载安装包和远程素材需要本机的 DirectFetch 与 FlowWatch。程序会检查常用工具目录和 PATH，也可在启动前设置 `ANIMA_DIRECT_FETCH`、`ANIMA_FLOWWATCH` 指向可信的可执行文件。它们未随仓库分发。无法验证直连时暂停下载，可从 [GitHub Releases](https://github.com/m4iii/AnimaStudio/releases) 核对版本。
- **Civitai。** 需要账号授权的资源可在「LoRA 管理器 → 密钥管理」添加或删除本机凭据。请勿把密钥写进配置示例、截图或问题反馈。
- **可选词库。** 已有授权的本地扩展资源可用 `ANIMA_ENABLE_LOCAL_LIBRARIES=1` 启用。封面、中文补充索引和预览依赖本机资料，首次安装可能不完整。

## 从旧版升级

**检查与安装分开。** 点顶栏版本号查询 GitHub，查看发布说明。只有点击「更新并重启」才会下载安装包。打开网页、刷新页面或查看新版本不会启动升级。

| 当前安装 | 操作 |
| --- | --- |
| v0.1.0 正式版 | 在原页面检查正式版并下载 ZIP。该版本只支持下载，首次迁移需执行下方命令 |
| v0.1.1 Beta | 点版本号，确认目标为 `v0.1.1` 后点击「更新并重启」，随后切回正式渠道 |
| v0.1.1 及后续正式版 | 同样由你点击安装。只检查正式发布，普通代码提交及预发布不会触发升级 |

### v0.1.0 一次性迁移

关闭旧 Studio，保留旧工作区和指定的上游源码。解压 v0.1.1 后，在新版发布包目录运行以下命令，将 `..\MyStudio` 替换为原工作区根目录，里面应有 `PromptStudio` 和 `Runtime`。

```powershell
.\Install.cmd --upgrade ..\MyStudio --base ..\Upstream
```

工具核对旧版程序文件，在 `Backups` 留存备份，补齐安装记录。配置、模型、作品、词表、工作流和原 Python 环境都会保留。迁移后按原方式启动。遇到本地程序改动时会停止，请另选新目录安装并自行合并定制内容。

### 更新保护

点击安装后会校验来源、版本、ZIP 大小和 SHA-256，再备份并替换程序。生成或下载任务占用期间会暂缓。启动检查失败时会尝试恢复旧版。保留 `Runtime/studio-update` 中的安装记录及组装所需文本。安装日志位于 `Backups/Studio-版本号-任务编号/install.log`。如发布说明要求更换上游基础或 Python 依赖，请依该版本说明另行部署。

## 开发与许可

`src/` 存放新增文件，`changes/` 存放本项目编写的改动片段。组装工具按 `assembly.json` 逐项校验上游基础文件与结果。只想离线组装时可以运行 `python assemble.py --base ..\Upstream --out ..\MyStudio`，随后自行配置虚拟环境和启动方式。

发布时同步维护 `assembly.json`、`studio_release.py`、`index.html.part` 的版本号与 [CHANGELOG.md](CHANGELOG.md)。运行 `python -m unittest test_deploy` 和 `python release.py --base ..\Upstream --refresh`，在独立目录验证发布包。普通改动可累积到同一次发布。附加包名称使用 `AnimaPromptStudio-v0.x.y.zip`，预发布需带 `-alpha.N` 或 `-beta.N` 并标记 Pre-release。

[MIT 许可](LICENSE) 适用于本项目的新增部分。上游程序、模型及第三方资料的许可见 [NOTICE.md](NOTICE.md) 与各项目说明。
