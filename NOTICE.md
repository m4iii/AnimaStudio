# 来源及许可范围

[MIT 许可](LICENSE) 适用于本项目作者编写的代码和文档。模型、词库、图像和其他第三方资料各有其权利归属。

感谢 amarara69 的 [AnimaPromptStudio](https://github.com/amarara69/AnimaPromptStudio/tree/9b034218a5f8cae3eca4eaedafd74bc54e9b2c81) 为本项目早期开发提供基础和交互参考。现有安装包提供完整程序文件，安装、运行及更新均无需原项目的源码或服务。

随包的画师、角色、角色官方资料、服装、场景和动作词表由 Comfyui-Anima-Tools 3.4.2 的数据转换而来。来源、版本、贡献者与许可见 [基础词表说明](resources/NOTICE.md) 和 [数据清单](resources/catalogs.json)。

| 项目 | 用途 | 获取方式 |
| --- | --- | --- |
| [ComfyUI](https://github.com/Comfy-Org/ComfyUI) | 执行工作流 | 对接本机服务 |
| [Pillow](https://pypi.org/project/pillow/) | 在本机生成图库缩略图 | 安装或更新时从本地依赖包或 PyPI 获取，仓库不包含二进制依赖 |
| [fflate 0.8.2](https://github.com/101arrowz/fflate/tree/v0.8.2) | 浏览器端打包所选原图 | 仅捆绑 ZIP 写入组件，[源码中保留 MIT 许可](src/PromptStudio/static/fflate-zip.js) |
| [Civitai](https://civitai.com/) | 公开模型索引及授权下载 | 按需访问，具体权限以发布者为准 |

Studio 自行维护本地 LoRA 索引和下载记录，使用 ComfyUI 原生节点加载模型。旧工作流中的多 LoRA 配置仅用于读取文件名、开关与权重。

可选的「千藤的衣柜」「渡鸦的构图鉴」「凉夏之夜的构图风格」由各自作者提供。作者与数据来源见 [Anima Tools 词库说明](https://github.com/nregret/Comfyui-Anima-Tools/blob/0aeab65241893d9783946892c8b215f09f96ab27/README.md#L83-L96) 和 [README 致谢](README.md#资料来源与致谢)。安装时优先使用已有数据，缺失时按清单从固定版本下载、校验并提取 JSON 数组。Studio 不执行插件脚本。

本仓库未包含原项目源码快照、三份社区扩展词库、外部预览图库、模型文件和私人工作区。作品检索只使用名称、标签、公开标识符和本项目编写的说明。公开 ZIP 仅包含仓库文件。

请在本机使用自己的数据与合法取得的依赖。向他人提供包含额外数据的副本前，应另行核对各部分的许可。
