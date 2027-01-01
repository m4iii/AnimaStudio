"""Copy a verified single-source checkout into an empty Studio directory, offline."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import tempfile

from setup_catalogs import install_tags

HERE = Path(__file__).resolve().parent


def inside(root, name):
    path = (root / name).resolve()
    if not path.is_relative_to(root) or path == root:
        raise ValueError(f"文件超出工作目录 {name}")
    return path


def read(path):
    return path.read_text(encoding="utf-8-sig").replace("\r\n", "\n")


def digest(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def entries(recipe):
    if recipe.get("format") != 2:
        raise ValueError("请使用完整的独立版源码目录。")
    for section in ("files", "tests"):
        for name, entry in recipe.get(section, {}).items():
            if section == "tests" and (name in recipe["files"] or not re.fullmatch(r"Scripts/test_[a-z_0-9]+\.py", name)):
                raise ValueError("无效的测试文件 " + name)
            if set(entry) != {"file", "sha256"} or entry["file"] != "src/" + name:
                raise ValueError("无效的独立源码路径 " + name)
            yield name, entry


def materialize(output, recipe, *, refresh=False):
    for rel, record in entries(recipe):
        text = read(inside(HERE, record["file"]))
        actual = digest(text)
        if refresh:
            record["sha256"] = actual
        if actual != record["sha256"]:
            raise ValueError("安装包文件校验失败 " + rel)
        dest = inside(output, rel)
        dest.parent.mkdir(exist_ok=True, parents=True)
        dest.write_text(text, encoding="utf-8", newline="\n")


def prepare(output, tags=None):
    for name in ("Logs", "Runtime", "LoRA", "Models/diffusion_models", "Models/text_encoders",
                 "Models/vae", "Outputs/Gallery", "Datasets/previews"):
        (output / name).mkdir(exist_ok=True, parents=True)
    install_tags(output, tags)
    studio = output / "PromptStudio"
    shutil.copyfile(studio / "config.json.example", studio / "config.json")


def save_installation(output, recipe):
    location = output / "Runtime/studio-update"
    location.mkdir(exist_ok=True, parents=True)
    (location / "assembly.json").write_text(json.dumps(recipe, ensure_ascii=False, indent=2)+"\n",
                                             encoding="utf-8", newline="\n")


def main():
    parser = argparse.ArgumentParser(description="离线复制程序和内置基础词表到新目录，不安装 Python 依赖")
    parser.add_argument("--out", type=Path, required=True, help="尚不存在的输出目录")
    parser.add_argument("--tags", type=Path, help="可选的六份本地基础词表目录")
    args = parser.parse_args()
    dest = args.out.resolve()
    if dest.exists() or dest.is_relative_to(HERE):
        parser.error("请指定独立的新目录。")
    recipe = json.loads((HERE / "assembly.json").read_bytes())
    dest.parent.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        output = Path(tmp).resolve() / "Studio"
        output.mkdir()
        materialize(output, recipe)
        prepare(output, args.tags)
        save_installation(output, recipe)
        if dest.exists():
            raise FileExistsError(dest)
        output.rename(dest)
    print("已准备", recipe["version"], dest)


if __name__ == "__main__":
    main()
