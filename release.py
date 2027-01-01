"""Validate and package a source release. Works offline and never pushes to GitHub."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import tempfile
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
from assemble import HERE, inside, read, digest, materialize, entries
from setup_catalogs import NAMES, tag_bytes

ROOT_FILES = ("README.md", "CHANGELOG.md", "LICENSE", "NOTICE.md", ".gitignore", ".gitattributes",
              "assemble.py", "assembly.json", "release.py", "Install.cmd", "deploy.py", "setup_catalogs.py",
              "resources/catalogs.json", "resources/NOTICE.md", "test_standalone.py",
              "Uninstall.cmd", "uninstall.py", "test_uninstall.py",
              "test_deploy.py", "requirements.txt", "migration-0.1.0.json", "docs/images/studio.png", "docs/images/loras.png")
VERSION = re.compile(r"v(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}(?:-(?:alpha|beta)\.(?:0|[1-9][0-9]{0,4}))?")
JSON_FILES = {"Workflows/base.json", "Workflows/custom.json", "Workflows/turbo.json",
              "PromptStudio/anima_studio/tools_zh.json", "PromptStudio/static/wardrobe.json",
              "PromptStudio/static/catalog-paths.json"}


def inputs(recipe):
    paths = set(ROOT_FILES)
    for name in NAMES:
        tag_bytes(name)
        paths.add("resources/tags/" + name + ".json")
    for dest, entry in entries(recipe):
        if "file" not in entry:
            continue
        path = entry["file"]
        if path != "src/"+dest:
            raise ValueError("未识别的源文件路径 " + path)
        if not (dest in JSON_FILES or dest in {"PromptStudio/config.json.example",
                                               "PromptStudio/requirements.txt", "PromptStudio/prompt.txt",
                                               "extra_model_paths.yaml"} or
                dest == "PromptStudio/app.py" or
                re.fullmatch(r"(Scripts|PromptStudio/(anima_studio|static))/[\w.-]+\.(py|css|js|html|svg)", dest)):
            raise ValueError("请先审核新增文件 " + dest)
        paths.add(path)
    return sorted(paths)


def main():
    parser = argparse.ArgumentParser(description="复核版本号和源文件，再生成可复现的公开 ZIP")
    parser.add_argument("--out", type=Path, default=HERE.parent / "dist")
    parser.add_argument("--preview", action="store_true", help="只生成本地试用包，和正式附件分开命名")
    parser.add_argument("--refresh", action="store_true", help="开发时按已审核的源码刷新组装校验值")
    args = parser.parse_args()
    recipe = json.loads((HERE / "assembly.json").read_bytes())
    tag = recipe["version"]
    if not VERSION.fullmatch(tag) or "## "+tag+"\n" not in read(HERE/"CHANGELOG.md"):
        parser.error("请检查版本号及变更记录")
    paths = inputs(recipe)
    with tempfile.TemporaryDirectory() as tmp:
        built = Path(tmp).resolve()
        materialize(built, recipe, refresh=args.refresh)
        studio = built / "PromptStudio"
        if ('VERSION = "'+tag+'"') not in read(studio/"anima_studio/studio_release.py"):
            parser.error("服务端版本不一致")
        if not re.search(r'id="studioVersion"[^>]*>'+re.escape(tag)+r'</button>', read(studio/"static/index.html")):
            parser.error("前端版本不一致")
        for source in built.rglob("*.py"):
            compile(read(source), str(source), "exec")
        for file in JSON_FILES:
            json.loads(read(built / file))
        for file in ("PromptStudio/anima_studio/tools_zh.json", "PromptStudio/static/wardrobe.json",
                     "PromptStudio/static/catalog-paths.json"):
            data = json.loads(read(built / file))
            if any(data.get(k) for k in ("items","aliases","terms","paths")) or any(data.get("sections",{}).values()):
                raise ValueError("请移除外部词库数据 " + file)
    if args.refresh:
        (HERE/"assembly.json").write_text(json.dumps(recipe, ensure_ascii=False, indent=2)+"\n",
                                          encoding="utf-8", newline="\n")
    args.out.mkdir(parents=True, exist_ok=True)
    name = "AnimaStudio-Standalone" if args.preview else f"AnimaStudio-{tag}"
    target = args.out / f"{name}.zip"
    with ZipFile(target, "x") as archive:
        for path in paths:
            header = ZipInfo(f"{name}/{path}")
            header.external_attr = 0o100644 << 16
            header.compress_type = ZIP_DEFLATED
            source = inside(HERE, path)
            if path.endswith(".png"):
                data = source.read_bytes()
                if not data.startswith(b"\x89PNG\r\n\x1a\n") or len(data)>4*1024**2:
                    raise ValueError("文档图片无效 " + path)
            else:
                text = read(source)
                if path.endswith(".py"):
                    compile(text,path,"exec")
                data = (text.replace("\n","\r\n") if path.endswith(".cmd") else text).encode("utf-8")
            archive.writestr(header, data)
    print(target, len(paths), "files")
    print("SHA-256", hashlib.sha256(target.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()
