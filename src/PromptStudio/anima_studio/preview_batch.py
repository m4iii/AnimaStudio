"""Small in-memory responses for visible library cards. Never fetch missing files."""
from base64 import b64encode
import json
import re
from pathlib import Path
from urllib.parse import unquote

from flask import jsonify, send_file

from . import gallery_previews
from .image_cache import read_metadata, url_digest
from .tools_library import preview_key

MAX_COUNT = 40
MAX_IMAGE = 512 * 1024
MAX_BYTES = 6 * 1024 * 1024
WARDROBE = Path(__file__).resolve().parents[1] / "static" / "wardrobe"


class ScrubIndex:
    """Optional local contact sheets. Only fixed public cache names are served."""

    def __init__(self, cache):
        self.slots = {}
        self.files = {}
        root = cache.cache_dir.resolve()
        primary = None
        for name in ("p1", "p2", "cards", "tools", "wardrobe"):
            try:
                path = (root / "scrub-v1" / (name + ".pack")).resolve(strict=True)
                if not path.is_relative_to(root):
                    continue
                stat = path.stat()
                with path.open("rb") as file:
                    n = int.from_bytes(file.read(4), "little")
                    if not 0 < n <= 8 * 1024 * 1024:
                        continue
                    header = json.loads(file.read(n))
                ids = header["ids"]
                if not isinstance(ids, list) or not all(i is None or isinstance(i, str) for i in ids):
                    continue
                if n + 4 + sum(header["sizes"]) != stat.st_size:
                    continue
                if name == "p1":
                    primary = ids
                if name == "p2" and (not primary or len(ids) != len(primary) or
                                     any(a and b and a != b for a, b in zip(primary, ids))):
                    continue
                self.files[name] = (path, stat.st_mtime_ns)
                if name not in ("tools", "wardrobe"):
                    # Positive slots are artists, negative ones ordinary cards.
                    sign = -1 if name == "cards" else 1
                    self.slots.update((key, sign*i) for i, key in enumerate(ids, 1) if key)
            except (OSError, ValueError, RuntimeError, TypeError, KeyError):
                continue

    def send(self, name):
        if name in self.files:
            path, stamp = self.files[name]
            try:
                if path.stat().st_mtime_ns == stamp:
                    response = send_file(path, mimetype="application/octet-stream", conditional=True)
                    response.headers["Cache-Control"] = "private, no-cache"
                    return response
            except OSError:
                pass
        return "", 404


def _preview(path, cache, tags, root, remaining):
    # Allow only the same public preview IDs as the individual routes.
    garment = re.fullmatch(r"/static/wardrobe/((?:sb-)?[0-9]{1,16}\.jpg)", path)
    if garment:
        image = (WARDROBE / garment[1]).resolve(strict=True)
        if image.parent != WARDROBE:
            return None
        limit = min(MAX_IMAGE, remaining)
        with image.open("rb") as f:
            raw = f.read(limit + 1)
        return ("image/jpeg", raw) if len(raw) <= limit and raw.startswith(b"\xff\xd8\xff") else None
    tool = re.fullmatch(r"/api/tools-preview/([a-z_]+)/([a-zA-Z0-9_-]+)\.webp", path)
    if tool:
        key = preview_key(*tool.groups())
        if not key:
            return None
    else:
        match = re.fullmatch(r"/api/cached-image/([0-9a-f]{64})\?url=([^&]+)", path)
        if not match:
            return None
        key = unquote(match[2])
        if not tags.has_image_url(key) or url_digest(key) != match[1]:
            return None
    image, meta = cache._paths_for(key)
    if not image.resolve(strict=True).is_relative_to(root):
        return None
    if tool:
        if not meta.resolve(strict=True).is_relative_to(root):
            return None
        info = read_metadata(meta)
        if info.get("source_url") != key or info.get("content_type") != "image/webp":
            return None
    limit = min(MAX_IMAGE, remaining)
    with image.open("rb") as f:
        raw = f.read(limit + 1)
    if len(raw) > limit:
        return None
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        mime = "image/webp"
    elif not tool and raw.startswith(b"\x89PNG\r\n\x1a\n"):
        mime = "image/png"
    elif not tool and raw.startswith(b"\xff\xd8\xff"):
        mime = "image/jpeg"
    else:
        return None
    return mime, raw


GALLERY_THUMB = re.compile(r"/generated-(assets|trash)/([^?]+)\?thumb=(small|card)&v=([0-9a-f-]{1,80})")


def preview_batch(paths, cache, tags, gallery=None):
    if not isinstance(paths, list) or not 0 < len(paths) <= MAX_COUNT or not all(
        isinstance(p, str) and 0 < len(p) <= 2048 for p in paths
    ):
        return jsonify(error="Invalid preview list"), 400
    root = cache.cache_dir.resolve()
    remaining = MAX_BYTES
    images = []
    for path in paths:
        try:
            match = GALLERY_THUMB.fullmatch(path) if gallery and remaining else None
            if match:
                source = gallery.gallery_image(unquote(match[2]), trash=match[1] == "trash")
                data = gallery_previews.thumbnail(source, match[4], small=match[3] == "small")
                result = ("image/jpeg", data) if data and len(data) <= min(MAX_IMAGE, remaining) else None
            else:
                result = _preview(path, cache, tags, root, remaining) if remaining else None
        except (OSError, ValueError, RuntimeError, AttributeError):
            result = None
        if result is None:
            images.append(None)
            continue
        mime, raw = result
        remaining -= len(raw)
        images.append("data:" + mime + ";base64," + b64encode(raw).decode("ascii"))
    return jsonify(images=images), 200, {"Cache-Control": "private, no-store"}
