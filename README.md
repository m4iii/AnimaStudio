# AnimaStudio

为本机 ComfyUI 准备的 Anima Prompt Studio 增强版。浏览素材、组合提示词、提交生成任务、检查结果和管理 LoRA 都在同一页面完成。

[正式版](https://github.com/m4iii/AnimaStudio/releases/latest) · [所有版本及测试版](https://github.com/m4iii/AnimaStudio/releases) · [版本记录](CHANGELOG.md) · [来源及许可范围](NOTICE.md)

**使用前请先准备上游源码。** 本仓库提供 MIT 许可的新增代码和离线组装工具。组装时从本机读取指定版本的上游文件。模型、样图、扩展词库、个人配置和下载记录由使用者自行保管。

## 准备环境

面向 Windows 10/11 和 Python 3.12。建议使用独立虚拟环境。先准备以下目录，示例命令从本仓库根目录运行。

| 路径 | 内容 |
| --- | --- |
| `..\Upstream` | [上游 AnimaPromptStudio 固定版本](https://github.com/amarara69/AnimaPromptStudio/tree/9b034218a5f8cae3eca4eaedafd74bc54e9b2c81) 的干净源码，目录内含 app.py 和 data/anima_tools |
| `..\ComfyUI` | 已经可以运行的 ComfyUI。默认接口为 `http://127.0.0.1:8188` |
| `..\ComfyUI\custom_nodes\Comfyui-Anima-Tools` | [测试过的节点版本](https://github.com/nregret/Comfyui-Anima-Tools/tree/0aeab65241893d9783946892c8b215f09f96ab27)，提供 LoRA 索引和多 LoRA 节点 |
| `..\MyStudio` | 即将创建的新目录。请勿指向正在使用的安装 |

只从可信来源安装 ComfyUI 节点。Studio 会在本机导入指定节点的管理器模块。

## 组装和启动

在 PowerShell 中运行。组装只读上游目录，逐项核对文件摘要，再写入一个新目录。已有目标目录会被拒绝。

```powershell
py -3.12 .\assemble.py --base ..\Upstream --out ..\MyStudio
$env:ANIMA_TOOLS_DIR = (Resolve-Path ..\ComfyUI\custom_nodes\Comfyui-Anima-Tools).Path
Set-Location ..\MyStudio
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r .\PromptStudio\requirements.txt
.\.venv\Scripts\python.exe .\PromptStudio\app.py
```

打开 [本机 Studio](http://127.0.0.1:7862)。以后启动时在同一终端设置节点目录并运行最后一条命令。更改服务端口、ComfyUI 地址或默认工作流前请先备份 `PromptStudio/config.json`。只在回环地址使用。

## 模型与资料

- 标准工作流引用 `anima-base-v1.0.safetensors`、`qwen_3_06b_base.safetensors` 和 `qwen_image_vae.safetensors`。请先确认 ComfyUI 能找到对应的扩散模型、文本编码器和 VAE。Turbo 模式另外需要对应加速权重。
- Studio 使用 `Models/diffusion_models/anima-base-v1.0.safetensors` 的文件头校验 LoRA 结构。可用本地文件链接复用已有模型。LoRA 放到 `LoRA` 或它的子目录。可在 ComfyUI 启动参数中加上 `--extra-model-paths-config` 及组装目录内 `extra_model_paths.yaml` 的绝对路径。请检查是否已有同名节点。
- 默认读取上游自带的六份基础词表。可用 `--tags 本地词表目录` 指定同格式文件。外部扩展库默认关闭，已有授权本地库的用户可设置 `ANIMA_ENABLE_LOCAL_LIBRARIES=1`。缺少补充索引、翻译、封面或样图时，相应内容可能为空。
- 远程下载需要本机的 DirectFetch 和 FlowWatch。可分别通过 `ANIMA_DIRECT_FETCH` 和 `ANIMA_FLOWWATCH` 指定可执行文件绝对路径。它们属于外部工具，未随包分发。未配置时可使用本地素材和 GitHub 发布页。公开配置默认关闭样图代理回退。
- Civitai 授权下载可在 LoRA 管理器的「密钥管理」中设置和删除本机凭据。请勿将 API Key 写入源码、截图或故障报告。

## 获取更新

从 v0.1.1-beta.1 起，点击顶栏版本号即可检查 GitHub 更新。出现新版时点击 **更新并重启**。Studio 通过本机直连工具下载发布包，检查版本、大小、SHA-256 与组装结果，然后备份变更文件、安装、重启并自动刷新页面。安装会运行新版本代码，请先确认发布来源。

正式版只检查 GitHub 的最新正式发布。Beta 安装会从最近 30 次发布中查找 Beta 或正式版，Alpha 安装还可收到 Alpha 版。相同版本号优先选择正式版。安装正式版后自动切回正式渠道。

只更新 Studio 的 Python 和界面程序。保持 ComfyUI 运行，保留配置、模型、工作流、词库及作品。正在生成或下载 LoRA 时会暂缓安装。拟替换的文件有本地修改时会停止。请保留 `Runtime/studio-update` 下的安装记录和基础文本。新版本启动检查失败时自动恢复旧版。备份和安装日志位于 `Backups/Studio-版本号-任务编号`。

首次从 v0.1.0 迁移、基础源码或依赖变更、未配备直连工具时，请从 [Releases](https://github.com/m4iii/AnimaStudio/releases) 获取 `AnimaPromptStudio-v0.x.y.zip`，解压后按上文在新目录组装。备份并按需迁入个人数据，确认新版正常后再决定是否保留旧目录。

## 开发与发布

`src/` 存放新增文件，`changes/` 存放可读的改动片段。`@@ANIMA_BASE i j` 表示从 `assembly.json` 指定的上游文件取第 i 到 j 行，行号从 0 开始且不包含 j。所有文本统一按照 UTF-8 和 LF 校验。

1. 修改源码或片段。发版时同步更新 `assembly.json` 中的 version、`studio_release.py` 中的 VERSION、`index.html.part` 中的 studioVersion 和 `CHANGELOG.md`。
2. 从仓库根目录运行 `py -3.12 release.py --base ..\Upstream --refresh`，检查摘要变动并使用新目录进行组装测试。仅复核或复现时去掉 `--refresh`，使用 `--out` 指定空的包目录。
3. 在新组装目录的虚拟环境中执行 `python Scripts/test_studio_release.py` 和 `python Scripts/test_lora_hub.py`。后者使用模拟模型文件，需先配置节点目录。
4. 为通过验证的提交创建对应的 GitHub Release，附上生成的 ZIP，保留文件名。测试标签使用 `v0.x.y-alpha.N` 或 `v0.x.y-beta.N`，发布时勾选 Pre-release。正式标签使用 `v0.x.y`。主分支的新提交不会被当作已发行版本。

[MIT 许可](LICENSE) 适用于本项目的新增部分。请同时阅读 [NOTICE.md](NOTICE.md)。
