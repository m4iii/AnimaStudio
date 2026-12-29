"""Local artist preferences, stored separately from the replaceable tag catalog."""
import json
import sqlite3
from collections import Counter
from contextlib import closing


def collection_names(values):
    if not isinstance(values, list) or len(values) > 16:
        raise ValueError("每位画师最多可加入 16 个分组。")
    names = []
    for value in values:
        if not isinstance(value, str):
            raise ValueError("分组名必须是文本。")
        name = value.strip()
        if not 1 <= len(name) <= 32 or any(c in name for c in ",，\n\r\0"):
            raise ValueError("分组名需为 1 至 32 个字符，不能含逗号或换行。")
        if name not in names:
            names.append(name)
    return names


class ArtistLibrary:
    def __init__(self, folder, tags):
        self.path = folder / "artist-library.sqlite3"
        self.artists = {t["id"]: t for t in tags if t["type"] == "artist"}
        self.records = {}
        index = folder / "artist-profiles.json"
        if index.is_file():
            profiles = json.loads(index.read_bytes())["profiles"]
        else:
            profiles = {}
        for tag in self.artists.values():
            info = profiles.get(tag["source_id"], {})
            tag["auto_rating"] = tag["rating"] = info.get("stars", 0)
            tag["personal_rating"] = 0
            tag["rating_signals"] = info.get("signals", [])
            visual = info.get("visual", {})
            render = info.get("render", [])
            tag["filter_values"].update(visual, render=render)
            tag["keywords"].extend([*render, *visual.values()])
        media = folder / "artist-media.json"
        if media.is_file():
            associations = json.loads(media.read_bytes())["artists"]
            for tag in self.artists.values():
                for field, label, raw, count, total in associations.get(tag["source_id"], []):
                    frequent = count >= 8 and count * 4 >= total
                    if frequent:
                        tag["filter_values"].setdefault(field, []).append(label)
                        tag["keywords"].extend((label, raw))
                    tag.setdefault("media", []).append(dict(label=label, tag=raw, count=count, total=total, frequent=frequent))
        if self.path.is_file() and self.path.stat().st_size:
            with closing(sqlite3.connect(self.path)) as db:
                for key, fav, stars, names in db.execute("SELECT id, favorite, rating, groups_json FROM artists"):
                    if key in self.artists:
                        self._apply(key, dict(favorite=bool(fav), rating=stars, collections=json.loads(names)))

    def _apply(self, key, record):
        self.records[key] = record
        tag = self.artists[key]
        tag.update(record)
        tag["personal_rating"] = record["rating"]
        tag["rating"] = record["rating"] or tag["auto_rating"]
        tag["filter_values"] = dict(tag["filter_values"], collection=record["collections"])

    def summary(self):
        counts = Counter(name for item in self.records.values() for name in item["collections"])
        return dict(favorites=sum(r["favorite"] for r in self.records.values()),
                    rated=sum(bool(r["rating"]) for r in self.records.values()),
                    collections=[dict(name=k, count=v) for k,v in counts.most_common()])

    def save(self, payload):
        if "legacy_likes" in payload:
            # First visit from an older browser profile. Never revive a removed favorite.
            ids = payload["legacy_likes"]
            if not isinstance(ids, list) or not all(isinstance(k, str) for k in ids):
                raise ValueError("收藏列表格式不正确。")
            changes = {k: dict(favorite=True, rating=0, collections=[])
                       for k in ids if k in self.artists and k not in self.records}
        else:
            key = payload.get("id")
            if not isinstance(key, str) or key not in self.artists:
                raise ValueError("画师不在本地标签库中。")
            current = self.records.get(key, dict(favorite=False, rating=0, collections=[]))
            record = {field: payload.get(field, current[field]) for field in current}
            if type(record["favorite"]) is not bool:
                raise ValueError("收藏状态必须是真或假。")
            if type(record["rating"]) is not int or not 0 <= record["rating"] <= 5:
                raise ValueError("请选择 1 至 5 星，或使用 0 清除评分。")
            record["collections"] = collection_names(record["collections"])
            changes = {key: record}
        if changes:
            with closing(sqlite3.connect(self.path)) as db, db:
                db.execute("""CREATE TABLE IF NOT EXISTS artists (
                    id TEXT PRIMARY KEY, favorite INTEGER NOT NULL, rating INTEGER NOT NULL,
                    groups_json TEXT NOT NULL)""")
                db.executemany("INSERT OR REPLACE INTO artists VALUES (?, ?, ?, ?)", [
                    (key, item["favorite"], item["rating"], json.dumps(item["collections"], ensure_ascii=False))
                    for key, item in changes.items()
                ])
            for key, item in changes.items():
                self._apply(key, item)
        saved = None
        if "legacy_likes" not in payload:
            tag = self.artists[payload["id"]]
            saved = {k:tag[k] for k in ("favorite","collections","personal_rating","rating","auto_rating")}
        return dict(library=self.summary(), record=saved, saved=len(changes))
