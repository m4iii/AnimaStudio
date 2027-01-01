"""Build a new Studio workspace from local sources. No Git, shell or network access."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import tempfile

HERE = Path(__file__).resolve().parent
BASE_MARK = re.compile(r"@@ANIMA_BASE (\d+) (\d+)\n?")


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
    # Development tests ship in source installs, outside the running program's update set.
    yield from recipe["files"].items()
    for name, entry in recipe.get("tests", {}).items():
        if name in recipe["files"] or not re.fullmatch(r"Scripts/test_[a-z_0-9]+\.py", name):
            raise ValueError("无效的测试文件 " + name)
        yield name, entry


def materialize(source, output, recipe, *, refresh=False):
    original = {}
    for rel, expected in recipe["base"].items():
        body = read(inside(source, rel))
        if digest(body) != expected:
            raise ValueError(f"上游文件不匹配 {rel}，请使用提交 {recipe['commit']} 的干净源码。")
        original[rel] = body
    for rel, record in entries(recipe):
        dest = inside(output, rel)
        dest.parent.mkdir(exist_ok=True, parents=True)
        if "base" in record:
            text = original[record["base"]]
        else:
            text = read(inside(HERE, record["file"]))
            if "lines" in record:
                lines = original[record["lines"]].splitlines(keepends=True)
                chunks = []
                for line in text.splitlines(keepends=True):
                    mark = BASE_MARK.fullmatch(line)
                    if mark:
                        left, right = map(int, mark.groups())
                        if not 0 <= left < right <= len(lines):
                            raise ValueError("无效行号 " + rel)
                        chunks.extend(lines[left:right])
                    else:
                        chunks.append(line)
                text = "".join(chunks)
        if refresh and "file" in record:
            record["sha256"] = digest(text)
        if digest(text) != record["sha256"]:
            raise ValueError("组装结果校验失败 " + rel)
        dest.write_text(text, encoding="utf-8", newline="\n")


def prepare(output, tags):
    for name in ("Logs", "Runtime", "LoRA", "Models/diffusion_models", "Models/text_encoders",
                 "Models/vae", "Outputs/Gallery", "Datasets/tags", "Datasets/previews"):
        (output / name).mkdir(exist_ok=True, parents=True)
    for name in ("artist", "character", "character_official", "clothing", "scene", "action"):
        filename = name + ".json"
        data = json.loads(inside(tags, filename).read_bytes())
        if not data or not isinstance(data, dict if name == "character_official" else list):
            raise ValueError("基础词库格式不匹配 " + filename)
        (output / "Datasets/tags" / filename).write_text(
            json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    studio = output / "PromptStudio"
    shutil.copyfile(studio / "config.json.example", studio / "config.json")


def save_installation(base, output, recipe):
    """Keep only the verified, immutable input text needed for later offline assembly."""
    location = output / "Runtime/studio-update"
    for rel, checksum in recipe["base"].items():
        body = read(inside(base, rel))
        if digest(body) != checksum:
            raise ValueError("基础文件已变化 " + rel)
        dest = inside((location / "base").resolve(), rel)
        dest.parent.mkdir(exist_ok=True, parents=True)
        dest.write_text(body, encoding="utf-8", newline="\n")
    (location / "assembly.json").write_text(json.dumps(recipe, ensure_ascii=False, indent=2)+"\n",
                                             encoding="utf-8", newline="\n")


def main():
    parser = argparse.ArgumentParser(description="从指定版本的上游目录离线组装到新目录")
    parser.add_argument("--base", type=Path, required=True, help="解压后的上游源码目录")
    parser.add_argument("--out", type=Path, required=True, help="尚不存在的输出目录")
    parser.add_argument("--tags", type=Path, help="本地六个基础词表的目录，默认读上游 data/anima_tools")
    args = parser.parse_args()
    base, dest = args.base.resolve(), args.out.resolve()
    if dest.exists() or dest.is_relative_to(base) or dest.is_relative_to(HERE):
        parser.error("请指定独立的新目录，保留现有安装和源码。")
    recipe = json.loads((HERE / "assembly.json").read_bytes())
    tags = (args.tags or base / "data/anima_tools").resolve()
    dest.parent.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        output = Path(tmp).resolve() / "Studio"
        output.mkdir()
        materialize(base, output, recipe)
        prepare(output, tags)
        save_installation(base, output, recipe)
        if dest.exists():
            raise FileExistsError(dest)
        output.rename(dest)
    print("已组装", recipe["version"], dest)


if __name__ == "__main__":
    main()
