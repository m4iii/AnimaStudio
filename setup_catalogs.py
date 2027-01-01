"""Install immutable bundled tables and optionally fetch public community data, never plugin code."""
from hashlib import sha256
import json
from pathlib import Path
import tempfile

RESOURCES = Path(__file__).resolve().parent / "resources"
CATALOGS = json.loads((RESOURCES / "catalogs.json").read_bytes())
BUILTIN = RESOURCES / "tags"
NAMES = ("artist", "character", "character_official", "clothing", "scene", "action")
OPTIONAL = ("qianteng", "raven", "composition_style")


def encode(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()


def tag_bytes(name, folder=BUILTIN):
    path = folder / (name + ".json")
    data = json.loads(path.read_bytes())
    if not data or not isinstance(data, dict if name == "character_official" else list):
        raise ValueError("基础词表格式不匹配 " + path.name)
    content = encode(data)
    spec = CATALOGS["tags"][name]
    if folder == BUILTIN and (len(data) != spec["count"] or sha256(content).hexdigest() != spec["sha256"]):
        raise ValueError("内置词表校验失败 " + name)
    return content


def install_tags(root, tags=None):
    folder = root / "Datasets/tags"
    folder.mkdir(parents=True, exist_ok=True)
    for name in NAMES:
        path = folder / (name + ".json")
        if not path.exists():
            with path.open("xb") as file:
                file.write(tag_bytes(name, tags or BUILTIN))


def decode_extension(name, raw, *, script=False):
    spec = CATALOGS["extensions"][name]
    if script:
        if len(raw) != spec["size"] or sha256(raw).hexdigest() != spec["source_sha256"]:
            raise ValueError("来源文件校验失败")
        text = raw.decode("utf-8-sig")
        # Consume exactly one JSON array. No script is saved, evaluated or imported.
        records, _ = json.JSONDecoder().raw_decode(text, text.index("["))
    else:
        records = json.loads(raw)
    data = encode(records)
    if (not isinstance(records, list) or len(records) != spec["count"]
            or sha256(data).hexdigest() != spec["sha256"]):
        raise ValueError("词条数据校验失败")
    return data


def cached_extension(name, folders):
    for directory in folders:
        for path, script in ((directory / (name + ".json"), False),
                             (directory / "js" / (name + "_data.js"), True)):
            try:
                if path.is_file() and path.stat().st_size < 12 * 1024**2:
                    return decode_extension(name, path.read_bytes(), script=script)
            except (ValueError, OSError):
                continue


def fetch_extension(name):
    from anima_studio.install_transport import receive
    spec = CATALOGS["extensions"][name]
    url = ("https://raw.githubusercontent.com/nregret/Comfyui-Anima-Tools/"
           + CATALOGS["revision"] + "/js/" + name + "_data.js")
    with tempfile.TemporaryDirectory() as tmp:
        raw = receive(url, Path(tmp), maximum=spec["size"], timeout=18).read_bytes()
    return decode_extension(name, raw, script=True)


def install_extensions(root, caches, *, offline=False):
    folder = root / "Datasets/extensions"
    if folder.resolve() != folder:
        raise ValueError("扩展词库目录不能是链接。")
    missing = []
    for name in OPTIONAL:
        dest = folder / (name + ".json")
        if dest.exists() or dest.is_symlink():
            continue  # Preserve hand-edited libraries on reinstall.
        data = cached_extension(name, caches)
        if data is None and not offline:
            try:
                data = fetch_extension(name)
            except (OSError, ValueError, RuntimeError) as error:
                print("扩展词库", name, "暂不可用", str(error)[:100])
        if data is None:
            missing.append(name)
            continue
        folder.mkdir(parents=True, exist_ok=True)
        # Create once. Never overwrite an existing user's file.
        with tempfile.TemporaryDirectory(dir=folder) as tmp:
            temp = Path(tmp) / name
            temp.write_bytes(data)
            if not dest.exists():
                temp.rename(dest)
        print("扩展词库", name, CATALOGS["extensions"][name]["count"], "条")
    if missing:
        print("未安装的扩展词库", "、".join(missing), "。内置词表可用，再次运行安装程序可补齐。")
    return missing
