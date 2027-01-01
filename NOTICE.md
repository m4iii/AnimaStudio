# 来源及许可范围

MIT 许可适用于本仓库作者编写的新增代码、补丁内容和文档。上游项目、第三方服务、模型、词库和图像各有其权利归属。组装结果中的上游代码仍遵循其原有条件。

| 依赖 | 用途 | 获取方式 |
| --- | --- | --- |
| [AnimaPromptStudio](https://github.com/amarara69/AnimaPromptStudio/tree/9b034218a5f8cae3eca4eaedafd74bc54e9b2c81) | 基础应用与基础数据 | 使用者自行准备对应版本的本地源码 |
| [ComfyUI](https://github.com/Comfy-Org/ComfyUI) | 执行工作流 | 对接本机服务 |
| [Pillow](https://pypi.org/project/pillow/) | 在本机生成图库缩略图 | 安装或更新时从本地依赖包或 PyPI 获取，仓库不包含二进制依赖 |
| [Comfyui-Anima-Tools](https://github.com/nregret/Comfyui-Anima-Tools/tree/0aeab65241893d9783946892c8b215f09f96ab27) | 多 LoRA 节点、管理器索引与任务存储 | 只在本机加载受信任的安装目录 |
| [fflate 0.8.2](https://github.com/101arrowz/fflate/tree/v0.8.2) | 浏览器端打包所选原图 | 仅捆绑 ZIP 写入组件，[源码中保留 MIT 许可](src/PromptStudio/static/fflate-zip.js) |
| [Civitai](https://civitai.com/) | 公开模型索引及授权下载 | 按需访问，具体权限以发布者为准 |

本仓库未包含上游源码快照、第三方扩展词库、外部预览图、模型文件和私人工作区。作品检索只使用名称、标签、公开标识符和本项目编写的说明。公开 ZIP 仅包含仓库文件。

请在本机使用自己的数据与合法取得的依赖。向他人提供组装后的完整副本前，应另行核对各部分的许可。
