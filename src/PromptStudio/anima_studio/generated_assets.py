import hashlib
import json
import mimetypes
import os
import re
import stat
from datetime import datetime
from itertools import count
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import RLock
from zipfile import ZIP_STORED, ZipFile

import requests

from .comfyui import comfyui_base_url, image_parameters
from . import gallery_previews
from .config import project_path
from .prompting import _conflict_key, _fields


IMAGE_EXTENSIONS = frozenset(".png .apng .jpg .jpeg .gif .webp .avif".split())
RUN_NAME = re.compile(r"[0-9]{8}-[0-9]{6}-[a-zA-Z0-9_-]{1,180}")


def linked(path):
    return path.is_symlink() or bool(getattr(path.lstat(), "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def run_revision(files):
    snapshot = []
    for path in sorted(files):
        attrs = path.lstat()
        snapshot.append((path.name,attrs.st_size,attrs.st_mtime_ns,attrs.st_ino))
    return hashlib.sha256(json.dumps(snapshot).encode("utf8")).hexdigest()


def output_key(prompt, workflow, images):
    """A repeated ComfyUI output is a candidate only. Verify its bytes too."""
    seed = workflow.get("seed") if isinstance(workflow, dict) else None
    if (not str(seed).isdigit() or not isinstance(prompt, str) or not prompt
            or not isinstance(images, list) or not images):
        return None
    sources = []
    for image in images:
        if not isinstance(image, dict) or image.get("type") != "output" or not image.get("filename"):
            return None
        sources.append((str(image.get("subfolder", "")), str(image["filename"])))
    return str(seed), hashlib.sha256(prompt.encode("utf-8")).digest(), tuple(sources)


def check_deletable(path):
    attrs = path.lstat()
    if (getattr(attrs, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_READONLY or
            not os.access(path, os.W_OK)):
        raise ValueError("所选文件含有只读文件，已取消整批删除。")


def fetch_comfy_image(config, image):
    """Only forward the three ComfyUI selectors, never a URL from a record."""
    url = comfyui_base_url(config) + "/view"
    reply = requests.get(url, params=image_parameters(image), timeout=60)
    reply.raise_for_status()
    return reply


class GeneratedAssetStore:
    """Keep each Studio generation in its own directory under the local gallery."""

    def __init__(self, config, log):
        self.config, self.log = config, log
        self.gallery_lock = RLock()
        self._search_index = {}
        self._time_index = {}
        self._last_output = None
        self._image_digests = {}

    def root_dir(self):
        data = self.config.get("data") or {}
        return project_path(data.get("generated_dir") or "data/generated")

    def gallery_dir(self, trash=False):
        gallery = self.root_dir()
        root = gallery.parent.resolve() / (gallery.name + ("Trash" if trash else ""))
        if root.is_symlink() or (root.exists() and (linked(root) or not root.is_dir())):
            raise ValueError("图库路径无效，未操作文件。")
        return root

    def _favorites_path(self):
        gallery = self.gallery_dir()
        path = gallery.with_name(gallery.name + "Favorites.json")
        if path.is_symlink() or (path.exists() and (linked(path) or not path.is_file())):
            raise ValueError("图库收藏文件路径无效。")
        return path

    def favorite_names(self):
        # A separate index keeps the generation metadata, revision and images intact.
        with self.gallery_lock:
            path = self._favorites_path()
            if not path.exists():
                return []
            names = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(names, list) or not all(isinstance(s, str) and RUN_NAME.fullmatch(s) for s in names):
                raise ValueError("图库收藏记录格式无效。")
            return names

    def set_favorites(self, names, favorite):
        if (type(favorite) is not bool or not isinstance(names, list) or not names
                or not all(isinstance(s, str) and RUN_NAME.fullmatch(s) for s in names)):
            raise ValueError("无效的收藏记录。")
        with self.gallery_lock:
            root = self.gallery_dir()
            previous = set(self.favorite_names())
            updated = previous.copy()
            if favorite:
                for name in set(names):
                    folder = root / name
                    if folder.is_dir() and not linked(folder) and (folder / "metadata.json").is_file():
                        updated.add(name)
            else:
                updated.difference_update(names)
            if updated != previous:
                path = self._favorites_path()
                # Replace only after the new index has been written successfully.
                tmp = NamedTemporaryFile(dir=path.parent, mode="w", encoding="utf-8", delete=False)
                try:
                    with tmp:
                        json.dump(sorted(updated), tmp)
                    os.replace(tmp.name, path)
                finally:
                    Path(tmp.name).unlink(missing_ok=True)
            return sorted(updated)

    def gallery_image(self, asset_path, trash=False):
        # Resolve exactly one Studio record and one existing image. Never pass
        # absolute paths, metadata paths or links supplied by a client to Explorer.
        parts = asset_path.split("/") if isinstance(asset_path, str) else []
        if (len(parts) != 2 or not RUN_NAME.fullmatch(parts[0])
                or any(c in parts[1] for c in "\\:\0")
                or Path(parts[1]).suffix.lower() not in IMAGE_EXTENSIONS):
            raise ValueError("无效的图库图片。")
        folder = self.gallery_dir(trash) / parts[0]
        path = folder / parts[1]
        if (not folder.is_dir() or linked(folder) or not path.is_file()
                or linked(path) or path.resolve(strict=True) != path):
            raise ValueError("图片已移动或不存在，请刷新图库。")
        return path

    def get_run(self, name, trash=False):
        with self.gallery_lock:
            if not isinstance(name, str) or not RUN_NAME.fullmatch(name):
                raise ValueError("图库记录编号无效")
            root = self.gallery_dir(trash)
            folder = root / name
            if (not folder.is_dir() or linked(folder) or folder.resolve(strict=True) != folder
                    or not (folder / "metadata.json").is_file() or linked(folder / "metadata.json")):
                raise ValueError("作品已移动或不存在")
            return self._run_payload(folder, root)

    def _checked_files(self, root, item):
        if not isinstance(item,dict) or not isinstance(item.get("name"),str) or not RUN_NAME.fullmatch(item["name"]):
            raise ValueError("图库记录编号无效。")
        folder = root/item["name"]
        if not folder.is_dir() or linked(folder) or folder.resolve(strict=True) != folder:
            raise ValueError("记录已移动或不存在，请刷新图库。")
        files = list(folder.iterdir())
        if any(linked(p) or not p.is_file() or p.resolve(strict=True).parent != folder for p in files):
            raise ValueError("目录中有链接或其他目录，已取消操作。")
        metadata = folder/"metadata.json"
        if not metadata.is_file() or run_revision(files) != item.get("revision"):
            raise ValueError("作品已变更，请重新选择。")
        return folder, files

    def archive_images(self, output, items, *, trash=False):
        # Check the entire selection, including other pages, before copying bytes.
        # Resolve files from Studio records only. Never accept a client file list.
        with self.gallery_lock:
            root = self.gallery_dir(trash)
            folders = set()
            photos = []
            for item in items:
                folder, files = self._checked_files(root, item)
                if folder in folders:
                    raise ValueError("同一作品被重复选择。")
                folders.add(folder)
                images = sorted(p for p in files if p.suffix.lower() in IMAGE_EXTENSIONS)
                if not images:
                    raise ValueError("作品没有可下载的图片，请刷新图库后重新选择。")
                photos.extend(images)

        # Avoid blocking gallery browsing while writing a large archive. Originals
        # are already compressed. A sequence number keeps identical names distinct.
        with ZipFile(output, "w", compression=ZIP_STORED, strict_timestamps=False) as archive:
            for index, image in enumerate(photos, 1):
                path = self.gallery_image(image.relative_to(root).as_posix(), trash)
                archive.write(path, arcname=f"{index:03d}-{path.name}")
        output.seek(0)

    def _checked_run(self, root, item):
        folder, files = self._checked_files(root, item)
        info = read_json(folder/"metadata.json")
        if not isinstance(info,dict) or not isinstance(info.get("saved_images"),list) or not info.get("created_at"):
            raise ValueError("工作台记录不完整，已取消操作。")
        saved = {}
        for image in info["saved_images"]:
            if not isinstance(image,dict) or not isinstance(image.get("filename"),str):
                raise ValueError("图片记录已变更，已取消操作。")
            filename = image["filename"]
            if Path(filename).suffix.lower() not in IMAGE_EXTENSIONS or filename in saved:
                raise ValueError("图片记录不匹配，已取消操作。")
            saved[filename] = image.get("source") or {}
        expected = {"metadata.json","prompt.txt",*saved}
        if {p.name for p in files} != expected:
            raise ValueError("目录中有其他文件或缺少已登记的文件，已取消操作。")
        return folder, files, saved

    def _originals(self, records):
        # Only this Anima profile's direct output files. Never take a path
        # from the request or use the absolute path embedded in saved_images.
        base = self.gallery_dir().parent/"ComfyUI"
        if not base.is_dir() or linked(base) or base.resolve(strict=True) != base:
            raise ValueError("无法核实原图目录。可以取消勾选，只删除图库副本。")
        originals = set()
        mismatch = "无法核实原图或内容已改变。请取消勾选，只删除图库副本。"
        for folder, _, saved in records:
            for filename, source in saved.items():
                if not isinstance(source,dict):
                    raise ValueError(mismatch)
                name = source.get("filename")
                if (source.get("type")!="output" or source.get("subfolder") or
                        not isinstance(name,str) or not name or any(c in name for c in "/\\:") or
                        not re.fullmatch(r"[0-9]{3,}-"+re.escape(name),filename)):
                    raise ValueError(mismatch)
                path = base/name
                if not path.is_file() or linked(path) or path.resolve(strict=True) != path:
                    raise ValueError(mismatch)
                with path.open("rb") as original, (folder/filename).open("rb") as copy:
                    if hashlib.file_digest(original,"sha256").digest() != hashlib.file_digest(copy,"sha256").digest():
                        raise ValueError(mismatch)
                originals.add(path)
        if not originals:
            return originals
        # A cached ComfyUI result can appear in more than one Studio run.
        selected = {record[0] for record in records}
        names = {p.name.casefold() for p in originals}
        for root in (self.gallery_dir(), self.gallery_dir(True)):
            if not root.exists():
                continue
            for other in root.iterdir():
                if other in selected or not RUN_NAME.fullmatch(other.name) or not other.is_dir():
                    continue
                meta = other/"metadata.json"
                if linked(other) or not meta.is_file() or linked(meta):
                    raise ValueError("其他作品尚未保存完毕或无法核实。请稍后重试，或只删除图库副本。")
                info = read_json(meta)
                if not isinstance(info,dict) or not isinstance(info.get("saved_images"),list):
                    raise ValueError(mismatch)
                for image in info["saved_images"]:
                    ref = image.get("source") if isinstance(image,dict) else None
                    if isinstance(ref,dict) and str(ref.get("filename","")).casefold() in names:
                        raise ValueError("原图仍被其他作品引用。请取消勾选，只删除图库副本。")
        return originals

    def change_runs(self, action, items, *, trash=False, originals=False):
        if not isinstance(items,list) or not items or not isinstance(trash,bool) or not isinstance(originals,bool):
            raise ValueError("请选择要处理的作品。")
        if action not in {"restore","delete"} or (action=="restore" and (not trash or originals)):
            raise ValueError("无效的图库操作。")
        with self.gallery_lock:
            source = self.gallery_dir(trash)
            # Validate the full selection before touching the first file.
            records = [self._checked_run(source,item) for item in items]
            if len(set(r[0] for r in records)) != len(records):
                raise ValueError("同一作品被重复选择。")
            if action=="restore":
                destination = self.gallery_dir()
                for folder, _, _ in records:
                    target = destination/folder.name
                    if target.exists() or target.is_symlink() or target.resolve() != target:
                        raise ValueError("图库中已有同名记录，已取消恢复。")
                destination.mkdir(exist_ok=True)
                for folder, files, _ in records:
                    os.rename(folder,destination/folder.name)
                    for path in files:
                        if path.suffix.lower() in IMAGE_EXTENSIONS:
                            gallery_previews.discard(path)
                    self._search_index.pop(folder, None)
                    self._time_index.pop(folder, None)
                return {"count":len(records)}
            paths = self._originals(records) if originals else set()
            for path in paths:
                check_deletable(path)
            for (folder, files, _), item in zip(records, items):
                if linked(folder) or run_revision(folder.iterdir()) != item["revision"]:
                    raise ValueError("作品已变更，请重新选择。")
                for path in files:
                    check_deletable(path)
            # The JPEG/PNG files, text and metadata were individually checked.
            # Remove only those exact files. Never recursively delete a folder.
            for folder, files, _ in records:
                for path in sorted(files,key=lambda p:p.name=="metadata.json"):
                    path.unlink()
                    if path.suffix.lower() in IMAGE_EXTENSIONS:
                        gallery_previews.discard(path)
                folder.rmdir()
                self._search_index.pop(folder, None)
                self._time_index.pop(folder, None)
            for path in paths:
                path.unlink()
            if not trash:
                try:
                    self.set_favorites([folder.name for folder, _, _ in records], False)
                except (OSError, ValueError):
                    self.log.error("Could not prune removed works from gallery favorites.")
            return {"count":len(records),"originals":len(paths)}

    def trash_count(self):
        with self.gallery_lock:
            root = self.gallery_dir(True)
            if not root.exists():
                return 0
            return sum(1 for p in root.iterdir() if RUN_NAME.fullmatch(p.name) and p.is_dir() and not linked(p))

    def _verified_output(self, folder, key):
        """Only complete, local runs qualify for cache reuse. Never follow saved paths."""
        try:
            if linked(folder) or linked(folder / "metadata.json"):
                return None
            metadata = read_json(folder / "metadata.json")
            saved = metadata.get("saved_images") or []
            if not saved or metadata.get("errors") or not all(isinstance(img, dict) for img in saved):
                return None
            if output_key(metadata.get("final_prompt"), metadata.get("workflow"),
                          [img.get("source") for img in saved]) != key:
                return None
            photos = {p.name for p in folder.iterdir() if p.suffix.lower() in IMAGE_EXTENSIONS}
            if len(photos) != len(saved) or any(item.get("filename") not in photos for item in saved):
                return None
            hashes = []
            for item in saved:
                path = self.gallery_image(item.get("asset_path"))
                if path.parent != folder or path.name != item.get("filename"):
                    return None
                attrs = path.stat()
                if attrs.st_size == 0:
                    return None
                version = attrs.st_size, attrs.st_mtime_ns, attrs.st_ino
                cached = self._image_digests.get(path)
                if not cached or cached[0] != version:
                    with path.open("rb") as image:
                        digest = hashlib.file_digest(image, "sha256").digest()
                    self._image_digests[path] = version, digest
                hashes.append(self._image_digests[path][1])
                item["preview_version"] = gallery_previews.version(path)
            return tuple(hashes), saved
        except (OSError, ValueError, TypeError):
            return None

    def _unique_outputs(self, folders):
        # Only read actual image content for a repeated source, prompt and seed.
        groups = {}
        for folder in folders:
            key = self._time_index[folder][2]
            if key:
                groups.setdefault(key, []).append(folder)
        hidden = set()
        for key, candidates in groups.items():
            if len(candidates) < 2:
                continue
            seen = set()
            for folder in sorted(candidates, key=lambda p: self._time_index[p][3]):
                verified = self._verified_output(folder, key)
                if verified:
                    if verified[0] in seen:
                        hidden.add(folder)
                    seen.add(verified[0])
        return {p: stamp for p, stamp in folders.items() if p not in hidden}

    def _time_entry(self, folder, folder_stamp, timeline):
        # Key by creation time, even if a backup or an edit changed the file mtime.
        meta = folder / "metadata.json"
        try:
            attrs = meta.lstat()
        except FileNotFoundError:
            attrs = None
        signature = (folder_stamp, attrs and (attrs.st_mtime_ns, attrs.st_size, attrs.st_ino))
        cached = self._time_index.get(folder)
        if cached and cached[0] == signature:
            entry = cached[1][1]
            if not timeline or not entry.get("asset_path"):
                return cached[1]
            # Replacing file contents in place need not touch the folder.
            try:
                stamp = gallery_previews.version(folder.parent / entry["asset_path"])
                if stamp == entry["version"]:
                    return cached[1]
            except FileNotFoundError:
                pass
        record = read_json(meta) if attrs and not linked(meta) else {}
        try:
            created = datetime.fromisoformat(record.get("created_at")).timestamp()
        except (TypeError, ValueError, OSError, OverflowError):
            created = attrs.st_mtime if attrs else folder_stamp / 1e9
        entry = {"name": folder.name, "created_at": datetime.fromtimestamp(created).isoformat(timespec="seconds")}
        if RUN_NAME.fullmatch(folder.name):
            with os.scandir(folder) as files:
                photos = [f.name for f in files if os.path.splitext(f.name)[1].lower() in IMAGE_EXTENSIONS
                          and f.is_file(follow_symlinks=False)]
            # The common single-photo case needs no extra field in the timeline.
            if len(photos) != 1:
                entry["image_count"] = len(photos)
            cover = min(photos, default=None)
            if cover and not linked(folder / cover):
                entry["asset_path"] = folder.name + "/" + cover
                entry["version"] = gallery_previews.version(folder / cover)
        comfy = record.get("comfyui") or {}
        key = output_key(record.get("final_prompt"), record.get("workflow"), comfy.get("images")) if isinstance(comfy, dict) else None
        self._time_index[folder] = signature, (created, entry), key, (created, attrs.st_mtime_ns if attrs else folder_stamp)
        return created, entry

    def list_runs(self, *, limit=100, query="", page=1, page_size=None, trash=False, timeline=False,
                  tags=(), tag_options=False, favorites=False):
        with self.gallery_lock:
            if favorites and trash:
                raise ValueError("收藏页不包括旧回收区。")
            names = self.favorite_names() if favorites else None
            return self._list_runs(self.gallery_dir(trash),limit,query,page,page_size,timeline,tags,tag_options,
                                   set(names) if names is not None else None)

    def _list_runs(self, output_dir, limit, query, page, page_size, timeline, tags, tag_options, favorites=None):
        page_size = normalize_page_size(page_size or limit)
        directory = relative_to_project(output_dir)
        if not output_dir.exists():
            return {
                **({"timeline": []} if timeline else {}),
                **({"tag_options": []} if tag_options else {}),
                "dir": directory, "items": [], "total": 0,
                "page": 1, "page_count": 1, "page_size": page_size,
            }

        query = str(query or "").strip().lower()
        # Search and pagination share one ordered catalogue. Only materialise
        # images, safe paths and delete revisions for the visible window.
        folders = {}
        with os.scandir(output_dir) as listing:
            for f in listing:
                if not f.is_dir(follow_symlinks=False):
                    continue
                attrs = f.stat(follow_symlinks=False)
                if not getattr(attrs, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                    folders[output_dir / f.name] = attrs.st_mtime_ns
        for cache in (self._time_index, self._search_index):
            for old in tuple(cache):
                if old.parent == output_dir and old not in folders:
                    del cache[old]
        for path in tuple(self._image_digests):
            if path.parent.parent == output_dir and path.parent not in folders:
                del self._image_digests[path]
        if favorites is not None:
            folders = {p: stamp for p, stamp in folders.items() if p.name in favorites}
        index = {p: self._time_entry(p, stamp, timeline) for p, stamp in folders.items()}
        if output_dir == self.gallery_dir():
            folders = self._unique_outputs(folders)
        required = {_conflict_key(tag) for tag in tags if tag.strip()}
        options = {}
        if query or required or tag_options:
            matches = {}
            for folder, stamp in folders.items():
                text, words = self._search_entry(folder)
                if required and any(key not in words for key in required):
                    continue
                # Suggestions follow the confirmed chips. The user can replace
                # a free-text query without losing alternatives to that query.
                if tag_options:
                    for word, zh in words.items():
                        if word in required:
                            continue
                        if word not in options:
                            options[word] = dict(value=word, zh=zh, count=1)
                        else:
                            item = options[word]
                            item["count"] += 1
                            if not item["zh"] and zh:
                                item["zh"] = zh
                if not query or query in text:
                    matches[folder] = stamp
            folders = matches
        folders = sorted(folders, key=lambda p: (index[p][0], p.name), reverse=True)

        total = len(folders)
        page_count = 1 + (max(total, 1) - 1) // page_size
        page = normalize_page(page, page_count)
        end = page_size * page
        start = end - page_size
        runs = [self._run_payload(p, output_dir) for p in folders[start:end]]
        for folder, run in zip(folders[start:end], runs):
            # NTFS directory timestamps can lag a file addition. Reconcile
            # visible records with the image list already read for this page.
            entry = index[folder][1]
            if len(run["images"]) != 1:
                entry["image_count"] = len(run["images"])
            else:
                entry.pop("image_count", None)
            comfy = run["metadata"]["comfyui"]
            saved = getattr(self.log,"timings",{}).get(comfy.get("prompt_id"))
            if saved and not comfy.get("timing"):
                comfy["timing"] = saved
        return {
            **({"timeline": [index[p][1] for p in folders], "outputs_deduplicated": True} if timeline else {}),
            **({"tag_options": list(options.values())} if tag_options else {}),
            "items": runs,
            "dir": directory, "total": total, "page_count": page_count,
            "page_size": page_size, "page": page,
        }

    def save_run(self, *, final_prompt, mode, selected_tags, workflow_path, comfy_payload, label="selected", tags=None, image_size=None, sampling=None, workflow=None, prompt_parts=None, workflow_graph=None, random_plan=None):
        # Collect outside the gallery lock. Do not publish a folder until the
        # output is known, so a cache hit never enters the timeline.
        files = []
        errors = []
        sources = comfy_payload.get("images") or []
        for index, image in enumerate(sources, 1):
            try:
                files.append(self._read_image(index, image))
            except Exception as exc:
                failure = dict(image=image, error=str(exc))
                self.log.error("Failed to save generated image.", **failure)
                errors.append(failure)

        metadata = {
            "created_at": datetime.now().replace(microsecond=0).isoformat(),
            "mode": mode, "label": label, "final_prompt": final_prompt,
            "prompt_parts": prompt_parts or {},
            "tags": tags or [], "selected_tags": selected_tags,
            "sampling": sampling or {}, "image_size": image_size or {},
            "workflow_path": workflow_path,
            # The shared generated workflow file is overwritten on the next run.
            # Keep this exact submitted graph on disk only, out of gallery lists.
            "workflow_graph": workflow_graph,
            "workflow": workflow or {},
            "comfyui": {
                "prompt_id": comfy_payload.get("prompt_id"),
                "submitted": comfy_payload.get("submitted", False),
                "timing": comfy_payload.get("timing") or {},
                "images": sources,
            },
            "saved_images": [],
            "errors": errors,
        }
        if random_plan is not None:
            metadata["random_plan"] = random_plan
        with self.gallery_lock:
            return self._commit_run(metadata, files)

    def _commit_run(self, metadata, files):
        comfy = metadata["comfyui"]
        errors = metadata["errors"]
        key = None if errors else output_key(metadata["final_prompt"], metadata["workflow"], comfy["images"])
        if key:
            root = self.gallery_dir()
            candidates = [p for p, entry in self._time_index.items() if entry[2] == key and p.parent == root]
            candidates.sort(key=lambda p: self._time_index[p][3])
            if self._last_output and self._last_output[0] == key:
                candidates.append(self._last_output[1])
            elif not self._last_output and not candidates and root.exists():
                # The first job after restart can precede the first gallery read.
                latest = max((p for p in root.iterdir() if RUN_NAME.fullmatch(p.name) and p.is_dir() and not linked(p)),
                             key=lambda p: p.stat().st_mtime_ns, default=None)
                if latest:
                    candidates.append(latest)
            incoming = None
            for folder in dict.fromkeys(candidates):
                verified = self._verified_output(folder, key)
                if not verified:
                    continue
                if incoming is None:
                    incoming = tuple(hashlib.sha256(content).digest() for _, content in files)
                if verified[0] == incoming:
                    self._last_output = key, folder
                    self.log.info("Reused cached generation output.", path=relative_to_project(folder))
                    return dict(dir=relative_to_project(folder), prompt=relative_to_project(folder/"prompt.txt"),
                                metadata=relative_to_project(folder/"metadata.json"), images=verified[1],
                                errors=[], reused=True)
        run_dir = self._create_run_dir(metadata["label"], comfy.get("prompt_id"))
        prompt_path = run_dir / "prompt.txt"
        prompt_path.write_text(metadata["final_prompt"] or "", encoding="utf-8")
        saved_images = metadata["saved_images"]
        for info, content in files:
            target = run_dir / info["filename"]
            try:
                target.write_bytes(content)
                saved_images.append(dict(info, path=relative_to_project(target), asset_path=f"{run_dir.name}/{target.name}"))
            except OSError as exc:
                error = {"image": info["source"], "error": str(exc)}
                errors.append(error)
                self.log.error("Failed to save generated image.", **error)
        metadata_path = run_dir / "metadata.json"
        with metadata_path.open("w", encoding="utf-8") as stream:
            json.dump(metadata, stream, indent=2, ensure_ascii=False)
        if key and not errors:
            self._last_output = key, run_dir.resolve()
        directory = relative_to_project(run_dir)
        self.log.info("Saved generation output.", path=directory,
                      error_count=len(errors), image_count=len(saved_images))
        # Preview stamps depend on the current files, not on the saved graph.
        images = [dict(item, preview_version=gallery_previews.version(run_dir / item["filename"]))
                  for item in saved_images]
        return dict(dir=directory, images=images, errors=errors, prompt=relative_to_project(prompt_path),
                    metadata=relative_to_project(metadata_path))

    def _read_image(self, index, image):
        response = fetch_comfy_image(self.config, image)
        content_type = response.headers.get("Content-Type", "")
        filename = safe_filename(image.get("filename")) or f"image-{index:03d}"
        if not Path(filename).suffix:
            mime = content_type.partition(";")[0].strip()
            filename += mimetypes.guess_extension(mime) or ".png"
        return {
            "filename": f"{index:03d}-{filename}",
            "source": image, "bytes": len(response.content), "content_type": content_type,
        }, response.content

    def _create_run_dir(self, label, prompt_id=None):
        gallery = self.gallery_dir()
        gallery.mkdir(parents=True, exist_ok=True)
        title = safe_filename(label) or "selected"
        identity = safe_filename(prompt_id)
        slug = (title + ("-" + identity if identity else "")).replace(".", "-")[:164]
        prefix = f"{datetime.now():%Y%m%d-%H%M%S}-{slug}"
        for number in count(1):
            folder = gallery / (prefix if number == 1 else f"{prefix}-{number}")
            try:
                folder.mkdir()
            except FileExistsError:
                continue
            return folder

    def _search_entry(self, run_dir):
        signature = []
        for name in ("metadata.json", "prompt.txt"):
            try:
                attrs = (run_dir / name).stat()
                signature.append((attrs.st_size, attrs.st_mtime_ns, attrs.st_ino))
            except FileNotFoundError:
                signature.append(None)
        cached = self._search_index.get(run_dir)
        if cached and cached[0] == signature:
            return cached[1]
        record, prompt = self._read_record(run_dir)
        value = (searchable_run_text(dict(record, name=run_dir.name, final_prompt=prompt)),
                 gallery_search_tags(record, prompt))
        if len(self._search_index) >= 8192:
            self._search_index.pop(next(iter(self._search_index)))
        self._search_index[run_dir] = signature, value
        return value

    @staticmethod
    def _read_record(run_dir):
        metadata = read_json(run_dir / "metadata.json")
        prompt = str(metadata.get("final_prompt") or "")
        if not prompt:
            text = run_dir / "prompt.txt"
            if text.is_file() and not linked(text):
                prompt = text.read_text(encoding="utf-8")
        return metadata, prompt

    def _run_payload(self, run_dir, output_dir):
        metadata, prompt = self._read_record(run_dir)
        prompt_path = run_dir / "prompt.txt"
        images = self._run_images(run_dir, output_dir, metadata)
        for image in images:
            image["preview_version"] = gallery_previews.version(output_dir / image["asset_path"])
        metadata_path = run_dir / "metadata.json"
        created = metadata.get("created_at")
        if not created:
            created = datetime.fromtimestamp(dir_sort_time(run_dir)).isoformat(timespec="seconds")
        # Whitelist public fields. Full graphs and personal tag attributes stay on disk.
        summary = {
            "created_at": created, "final_prompt": prompt,
            "mode": metadata.get("mode") or "", "label": metadata.get("label") or run_dir.name,
            "prompt_parts": metadata.get("prompt_parts") or {},
            "workflow_path": metadata.get("workflow_path") or "",
            "tags": compact_tags(metadata.get("tags") or []),
            **{field: metadata.get(field) or [] for field in ("selected_tags", "saved_images", "errors")},
            **{field: metadata.get(field) or {} for field in ("image_size", "sampling", "workflow", "comfyui")},
            "random_plan": metadata.get("random_plan") or {},
        }
        return {
            "name": run_dir.name,
            "revision": run_revision(run_dir.iterdir()) if metadata else "",
            "dir": relative_to_project(run_dir),
            "prompt_path": relative_to_project(prompt_path) if prompt_path.is_file() else "",
            "metadata_path": relative_to_project(metadata_path) if metadata_path.is_file() else "",
            "metadata": summary, "images": images,
            **{key: summary[key] for key in ("created_at", "label", "mode", "final_prompt",
                                            "selected_tags", "image_size", "sampling", "workflow", "errors")},
        }

    def _run_images(self, run_dir, output_dir, metadata):
        # Resolve the directory once. Stale recorded absolute paths (especially in
        # the old trash) must neither hide a local photo nor redirect a file read.
        photos = {p.name: p for p in run_dir.iterdir()
                  if p.suffix.lower() in IMAGE_EXTENSIONS and p.is_file() and not linked(p)}
        rows = []

        def append(path, info):
            mime = info.get("content_type") or mimetypes.guess_type(path.name)[0] or ""
            rows.append(dict(filename=path.name, bytes=path.stat().st_size, content_type=mime,
                             asset_path=path.relative_to(output_dir).as_posix(),
                             path=relative_to_project(path), source=info.get("source") or {}))

        for image in metadata.get("saved_images") or ():
            if not isinstance(image, dict):
                continue
            name = image.get("filename") or Path(str(image.get("path") or "")).name
            if isinstance(name, str) and name in photos:
                append(photos.pop(name), image)
        for name in sorted(photos):
            append(photos[name], {})
        return rows


def safe_filename(value):
    leaf = Path(str(value or "")).name
    clean = re.sub(r"[^\w.-]+", "-", leaf, flags=re.ASCII)
    return clean.strip(".-")[:120]


def _integer(value, fallback):
    try:
        return int(value)
    except (TypeError, ValueError, OverflowError):
        return fallback


def normalize_page(value, page_count):
    last = max(1, _integer(page_count, 1))
    return max(1, min(last, _integer(value, 1)))


def normalize_page_size(value):
    return min(100, max(1, _integer(value, 24)))


def relative_to_project(path):
    base = project_path(".").resolve()
    resolved = Path(path).resolve()
    if resolved.is_relative_to(base):
        return resolved.relative_to(base).as_posix()
    return str(path)


def read_json(path):
    try:
        if linked(path) or not path.is_file():
            return {}
        value = json.loads(path.read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def dir_sort_time(path):
    record = path / "metadata.json"
    return (record if record.is_file() and not linked(record) else path).stat().st_mtime


def asset_relative_path(path_value, output_dir):
    if path_value:
        try:
            return project_path(path_value).resolve().relative_to(output_dir.resolve()).as_posix()
        except (OSError, ValueError, TypeError):
            pass
    return ""


def compact_tags(tags):
    fields = ("id", "type", "name", "raw", "source", "source_group")
    return [
        {
            **{name: tag.get(name, "") for name in fields},
            "name_zh": tag.get("name_zh") or "",
        }
        for tag in tags if isinstance(tag, dict)
    ]


def gallery_search_tags(record, prompt):
    """Use the saved chips and final positive prompt, counting a tag once per work."""
    words = {}
    def add(text, label=""):
        if not isinstance(text, str):
            return
        parts = [part for _, part in _fields(text) if part.strip()]
        for part in parts:
            key = _conflict_key(part)
            if key:
                words.setdefault(key, "")
                if label and len(parts) == 1 and isinstance(label, str):
                    words[key] = label
    add(prompt)
    saved = record.get("selected_tags") or []
    for tag in ([saved] if isinstance(saved, str) else saved):
        if isinstance(tag, dict):
            add(tag.get("raw") or tag.get("name"), tag.get("name_zh"))
        else:
            add(tag)
    for tag in record.get("tags") or []:
        if not isinstance(tag, dict):
            continue
        raw = tag.get("raw") or tag.get("name")
        if not saved or (isinstance(raw, str) and _conflict_key(raw) in words):
            add(raw, tag.get("name_zh"))
        labels = tag.get("tooltip_zh")
        if not isinstance(labels, dict):
            continue
        for word, zh in labels.items():
            key = _conflict_key(word)
            if key in words and not words[key] and isinstance(zh, str):
                words[key] = zh
    return words


def searchable_run_text(run):
    workflow = run.get("workflow") or {}
    parts = [
        *(run.get(key, "") for key in ("name", "label", "mode", "final_prompt")),
        workflow.get("id", ""), workflow.get("label", ""),
        (run.get("workflow") or {}).get("seed", ""),
        *[item.get("name", "") for item in (run.get("workflow") or {}).get("loras") or [] if isinstance(item, dict)],
        *[item.get("name_zh", "") for item in run.get("tags") or [] if isinstance(item, dict)],
        *(run.get("selected_tags") or []),
    ]
    return "\n".join(map(str, parts)).lower()
