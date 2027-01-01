"""Local controls shared by single generation, random batch and the LoRA picker."""
from functools import lru_cache
import json
import math
import os
from pathlib import Path
import re
import secrets
import struct
import subprocess

SETTING_BOUNDS = {"image_width": (64, 4096), "image_height": (64, 4096),
                  "steps": (1, 150), "cfg": (0, 30)}
MAX_SEED = 2**64 - 1
MAX_LORA_WEIGHT = 10


def generation_limits():
    # Keep the upper bound exact across the JSON / JavaScript boundary.
    return {"bounds": SETTING_BOUNDS, "max_seed": str(MAX_SEED), "max_lora_weight": MAX_LORA_WEIGHT}


ROOT = Path(__file__).resolve().parents[2]


def find_node():
    """Keep the optional ComfyUI node outside the source tree."""
    if os.getenv("ANIMA_TOOLS_DIR"):
        return Path(os.environ["ANIMA_TOOLS_DIR"]).expanduser().resolve()
    comfy = Path(os.getenv("ANIMA_COMFYUI") or Path.home() / "Documents/comfy/ComfyUI")
    candidates = [ROOT / "CustomNodes", comfy / "custom_nodes"]
    for folder in candidates:
        path = folder / "Comfyui-Anima-Tools"
        if path.is_dir():
            return path
    return candidates[0] / "Comfyui-Anima-Tools"


TOOLS = find_node()
LORAS = ROOT / "LoRA"
BASE = ROOT / "Models/diffusion_models/anima-base-v1.0.safetensors"

def show_in_explorer(path, *, select=True):
    """Open a directory or select a file already validated by its owning store."""
    explorer = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "explorer.exe"
    args = ["/select,", str(path)] if select else [str(path)]
    subprocess.Popen([str(explorer), *args], shell=False)


def header(path):
    with path.open("rb") as f:
        length = struct.unpack("<Q", f.read(8))[0]
        if not 0 < length <= 16 * 1024 * 1024:
            raise ValueError("Invalid safetensors header")
        data = json.loads(f.read(length))
        data.pop("__metadata__", None)
        return data

@lru_cache(maxsize=1)
def base_shapes():
    return {k.removeprefix("net.").removesuffix(".weight"): v["shape"]
            for k, v in header(BASE).items() if k.endswith(".weight")}

@lru_cache(maxsize=1)
def kohya_targets():
    # ComfyUI's generic diffusion_model.* -> lora_unet_* key mapping.
    names = {}
    for module in base_shapes():
        key = "lora_unet_" + module.replace(".", "_")
        names[key] = module if key not in names else None
    return names

@lru_cache(maxsize=256)
def compatible(path, size, updated):
    # Check both sides of every low-rank pair against the installed Anima network.
    weights = header(path)
    targets = base_shapes()
    known = set()
    specific = False
    for key, value in weights.items():
        for suffix, mate in ((".lora_A.weight", ".lora_B.weight"),
                             (".lora_down.weight", ".lora_up.weight")):
            if not key.endswith(suffix):
                continue
            prefix = key.removesuffix(suffix)
            module = prefix.removeprefix("diffusion_model.").removeprefix("net.")
            if prefix.startswith("lora_unet_"):
                module = kohya_targets().get(prefix) or ""
            shape = targets.get(module)
            down, up = value["shape"], weights.get(prefix + mate, {}).get("shape", [])
            if not shape or len(down)!=2 or len(up)!=2 or down[0]!=up[1] or [up[0],down[1]]!=shape:
                return False
            known.update((key, prefix+mate, prefix+".alpha"))
            specific |= module.startswith(("blocks.", "llm_adapter."))
    return specific and not (weights.keys()-known)

def available():
    files = []
    for path in sorted(LORAS.rglob("*.safetensors")):
        try:
            if not path.resolve().is_relative_to(LORAS.resolve()) or not path.is_file():
                continue
            stat = path.stat()
            if compatible(path, stat.st_size, stat.st_mtime_ns):
                files.append(path.relative_to(LORAS).as_posix())
        except (OSError, ValueError, KeyError, TypeError, AttributeError, struct.error):
            continue
    return files

def normalize_setting(key, value, *, allow_text=True):
    lo, hi = SETTING_BOUNDS[key]
    try:
        if allow_text and isinstance(value, str):
            value = float(value) if key == "cfg" else int(value)
        if type(value) is int or (key == "cfg" and type(value) is float):
            if lo <= value <= hi:
                return int(value) if type(value) is float and value.is_integer() else value
    except (ValueError, OverflowError):
        pass
    unit = "的数值" if key == "cfg" else "的整数"
    raise ValueError(f"{key} 必须是 {lo} 到 {hi} 之间{unit}")


def seed_text(value):
    if type(value) not in (int, str) or not re.fullmatch(r"[0-9]{1,20}", str(value)) or int(value) > MAX_SEED:
        raise ValueError(f"Seed 必须为 0 至 {MAX_SEED} 之间的整数。")
    return str(value)


def parse_seed(value):
    if value is None or value == "" or value == "random":
        return secrets.randbits(63)
    return int(seed_text(value))


def bind_loras(workflow, mode, supplied):
    if mode == "base":
        if supplied:
            raise ValueError("请切换到「自定义组合」使用 LoRA。")
        return []
    node = workflow["27"]["inputs"]
    if mode == "turbo" and supplied:
        raise ValueError("快速模式使用官方 Turbo 预设。请在自定义组合中调节。")
    entries = supplied if mode == "custom" and supplied is not None else json.loads(node["lora_list_json"])
    if not isinstance(entries, list):
        raise ValueError("LoRA 列表无效。")
    allowed, used, output = set(available()), set(), []
    for entry in entries:
        if not isinstance(entry, dict):
            raise ValueError("无效的 LoRA 选项。")
        name = entry.get("name")
        if not isinstance(name,str) or name not in allowed or name in used:
            raise ValueError(f"LoRA 不存在、架构不兼容或重复：{name}")
        used.add(name)
        enabled = entry.get("enabled", True)
        raw = entry.get("strength_model", 1)
        try:
            weight = float(raw) if type(raw) in (int, float, str) else math.nan
        except (ValueError, OverflowError):
            weight = math.nan
        if type(enabled) is not bool or not math.isfinite(weight) or abs(weight) > MAX_LORA_WEIGHT:
            raise ValueError(f"请检查 LoRA 开关和权重（-{MAX_LORA_WEIGHT} 至 {MAX_LORA_WEIGHT}）。")
        output.append(dict(name=name, enabled=enabled, strength_model=weight))
    node["lora_list_json"] = json.dumps(output, ensure_ascii=False)
    return output
