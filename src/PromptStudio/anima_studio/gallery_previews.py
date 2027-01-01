"""Private, replaceable thumbnails. No prompt metadata or files in work folders."""
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock

from PIL import Image, ImageOps

CACHE = Path(__file__).resolve().parents[2] / "Runtime" / "Cache" / "gallery-v1"
_locks = [Lock() for _ in range(16)]


def version(path):
    s = path.lstat()
    return f"{s.st_mtime_ns:x}-{s.st_size:x}-{s.st_ino:x}"


def _slot(path):
    key = sha256(str(path).encode("utf8")).hexdigest()
    return CACHE / (key + ".thumb"), _locks[int(key[0], 16)]


def discard(path):
    target, lock = _slot(path)
    with lock:
        try:
            target.unlink(missing_ok=True)
        except OSError:
            pass


def _encode(path):
    with Image.open(path, formats=("PNG", "JPEG", "WEBP", "GIF", "AVIF")) as source:
        if source.width * source.height > 4096 * 4096:
            raise ValueError("Image too large for automatic preview")
        source.thumbnail((512, 512), Image.Resampling.LANCZOS, reducing_gap=2)
        image = ImageOps.exif_transpose(source).convert("RGB")
    card, small = BytesIO(), BytesIO()
    image.save(card, "JPEG", quality=87)
    image.thumbnail((144, 144), Image.Resampling.BILINEAR)
    image.save(small, "JPEG", quality=74)
    return small.getvalue(), card.getvalue()


def thumbnail(path, stamp, small=False):
    # Callers must resolve the source through gallery_image on every request.
    target, lock = _slot(path)
    with lock:
        if version(path) != stamp:
            return None
        header = (stamp + "\n").encode("ascii")
        try:
            if not target.is_symlink() and target.stat().st_size <= 1024 * 1024:
                with target.open("rb") as stream:
                    if stream.read(len(header)) == header:
                        n = int.from_bytes(stream.read(4), "little")
                        if 0 < n < 65536:
                            if not small:
                                stream.seek(n, 1)
                            data = stream.read(n if small else -1)
                            if data.startswith(b"\xff\xd8") and data.endswith(b"\xff\xd9"):
                                return data
        except OSError:
            pass
        try:
            tiny, card = _encode(path)
        except (OSError, ValueError, Image.DecompressionBombError):
            return None
        if version(path) != stamp:
            return None
        temp = None
        try:
            CACHE.mkdir(parents=True, exist_ok=True)
            with NamedTemporaryFile(dir=CACHE, delete=False) as stream:
                temp = Path(stream.name)
                stream.write(header + len(tiny).to_bytes(4, "little") + tiny + card)
            temp.replace(target)
        except OSError:
            if temp:
                temp.unlink(missing_ok=True)
        return tiny if small else card
