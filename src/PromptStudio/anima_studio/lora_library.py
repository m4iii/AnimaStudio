"""One read-only snapshot for the installed list, catalog matches and local previews."""
from dataclasses import dataclass
from pathlib import Path
from threading import Lock
from time import monotonic
from types import MappingProxyType
from typing import Mapping


@dataclass(frozen=True)
class LocalFile:
    path: Path
    size: int
    signature: tuple
    sha: str


@dataclass(frozen=True)
class Inventory:
    files: Mapping[str, LocalFile]
    by_hash: Mapping[str, str]


def signature(stat):
    return stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns, stat.st_dev, stat.st_ino


class LoRALibrary:
    def __init__(self, folder, list_files, digest, ttl=30):
        self.root = Path(folder).resolve()
        self.list_files = list_files
        self.digest = digest
        self.ttl = ttl
        self._lock = Lock()
        self._next_scan = 0
        self._current = Inventory({}, {})

    def _inspect(self, name):
        path = (self.root / name).resolve()
        if not path.is_relative_to(self.root) or path.suffix.lower() != ".safetensors":
            return None
        info = path.stat()
        stamp = signature(info)
        known = self._current.files.get(name)
        if known and known.path == path and known.signature == stamp:
            return known
        sha = self.digest(path)
        if stamp != signature(path.stat()):
            return None  # The file was replaced while it was being read.
        return LocalFile(path, info.st_size, stamp, sha)

    @staticmethod
    def _snapshot(files):
        return Inventory(MappingProxyType(files), MappingProxyType({f.sha: name for name, f in files.items()}))

    def scan(self, *, refresh=False):
        # A burst of requests should hash a new file once, even on a cold start.
        previous = self._current
        with self._lock:
            # Overlapping manual refreshes can use the scan that just finished.
            if (not refresh or previous is not self._current) and monotonic() < self._next_scan:
                return self._current
            found = {}
            for name in self.list_files():
                try:
                    entry = self._inspect(name)
                except OSError:
                    continue  # A concurrent move must not hide the rest of the library.
                if entry:
                    found[name] = entry
            self._current = self._snapshot(found)
            self._next_scan = monotonic() + self.ttl
            return self._current

    def installed(self, name, verified_stat, sha):
        """Keep the digest of an already verified file across the atomic move."""
        with self._lock:
            self._next_scan = 0
            path = (self.root / name).resolve()
            info = path.stat()
            if (path.is_relative_to(self.root) and info.st_ino and
                    (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns) ==
                    (verified_stat.st_dev, verified_stat.st_ino, verified_stat.st_size, verified_stat.st_mtime_ns)):
                entry = LocalFile(path, info.st_size, signature(info), sha)
                self._current = self._snapshot({**self._current.files, name: entry})
