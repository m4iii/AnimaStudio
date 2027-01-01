"""Studio catalog queries over the installed local data files."""

import json
import random
import re
from hashlib import sha1
import threading
import unicodedata
from collections import Counter
from functools import lru_cache

from .anima_tools_catalog import GROUP_LABELS, GROUPS, SOURCE_FILES, adapt_split_sources, clean_artist_name
from .artist_library import ArtistLibrary
from .catalog_filters import (
    default_sort, facet_payload, is_sortable_group,
    label_for_value,
    parse_filter_params, sort_options, tag_filter_values,
)
from .config import project_path
from .prompting import _conflict_key, _fields
from .mix_actions import action_index
from .pose_groups import BROWSE_SECTIONS, ORDER as POSE_ORDER, pose_category
from .prompt_labels import build_labels
from .related_terms import related_terms
from .sidebar import BROWSE_GROUPS, Sidebar


def normalize(value):
    value = unicodedata.normalize("NFKC", clean_artist_name(value)).casefold().replace("_", " ")
    return " ".join(value.split()).replace("q 版", "q版")


def query_terms(text):
    # Comma-delimited @artist strings are alternatives. Other words narrow
    # a search, including across fields (e.g. a series plus a hair color).
    text = unicodedata.normalize("NFKC", text)
    parts = [normalize(s) for s in text.split(",") if s.strip()]
    if len(parts)>1 and all(s.startswith("@") for s in parts):
        return (), set(parts)
    tokens = re.findall(r'"([^"]+)"|([^\s,、]+)', text)
    return tuple(dict.fromkeys(normalize(a or b) for a,b in tokens if normalize(a or b)))[:30], set()


STYLE_SYNONYMS = {
    "大块平涂":"平涂 flat color cel shading", "柔和渐变":"柔和过渡 soft shading",
    "深色线条突出":"线条明显 深色轮廓 dark outlines", "线条较淡":"淡线 浅色线条",
    "高饱和":"浓彩 鲜艳 saturated", "低饱和":"淡彩 muted",
    "像素画":"像素风 pixel art", "Q 版":"q版 萌系 chibi", "偏亮":"明亮", "偏暗":"暗调",
}

EXACT_FILTER_TERMS = {
    "clothing": ("trait", {"tie":"tie", "necktie":"tie", "领带":"tie", "bow tie":"bow tie", "bowtie":"bow tie",
                           "领结":"bow tie", "lace":"lace", "蕾丝":"lace", "collar":"collar", "衣领":"collar",
                           "necklace":"necklace", "项链":"necklace", "锁骨":"collarbone", "collarbone":"collarbone"}),
    "character": ("gender", {"male":"1boy", "female":"1girl", "男性":"1boy", "女性":"1girl"}),
}


class TagRepository:
    def __init__(self, config, log):
        self.config, self.log = config, log
        self.sources = {}
        self.tags = []
        self.image_urls = set()
        self.library_lock = threading.RLock()
        # Cache only order and matched tag references, never UI payloads or file status.
        self._ordered = lru_cache(maxsize=8)(self._order)
        self._default_order = {}
        self._browse_sections = {}
        self._sidebars = {}
        self._scope_mask = lru_cache(maxsize=8)(self._base_mask)
        self.search_index = {}
        self.facet_text = {}
        self.group_text = {}
        self.filter_keys = {}
        self.display_names = {}
        self.display_terms = {}
        self.gallery_terms = {}
        self.reload()

    def reload(self):
        with self.library_lock:
            self._ordered.cache_clear()
            self._scope_mask.cache_clear()
            self._default_order.clear()
            self._sidebars.clear()
            self._reload()
            self._cards = {tag["id"]: tag for tag in self.tags}
            # Classify the prompt that a click actually inserts. Related tags
            # on the hover panel are independent of the card's prompt.
            self._single_ids = []
            self._card_positions = {}
            group_sizes = Counter()
            for tag in self.tags:
                if tag["type"] == "artist":
                    continue
                # Same per-group positions as browse_index(), before single
                # cards are removed from the deduplicated overview.
                self._card_positions[tag["id"]] = group_sizes[tag["type"]]
                group_sizes[tag["type"]] += 1
                fields = (part for _, part in _fields(tag["raw"]) if part.strip())
                if next(fields, None) and next(fields, None) is None:
                    self._single_ids.append(tag["id"])

    def _reload(self):
        folder = self.config.get("data", {}).get("tag_dir", "data/anima_tools")
        data_dir = project_path(folder)
        if not data_dir.is_dir():
            self.library = ArtistLibrary(data_dir.parent, [])
            self.artist_literals = {}
            self.character_names = {}
            self.moves = {}
            self.prompt_labels = build_labels({},[])
            self._related_terms = {}
            self.tags = []
            self.sources = {}
            self.image_urls = set()
            self._default_order.update({key: [] for key in GROUPS})
            self._browse_sections = {}
            self.search_index = {}
            self.action_names, self.action_parts = {}, {}
            self.facet_text, self.filter_keys, self.group_text = {}, {}, {}
            self.display_names, self.display_terms, self.gallery_terms = {}, {}, {}
            self.log.info("未找到词库目录", path=str(data_dir))
            return

        sources = {}
        for key, filename in SOURCE_FILES.items():
            path = data_dir / filename
            container = dict if key == "character_official" else list
            rows = json.loads(path.read_bytes()) if path.is_file() else container()
            if not isinstance(rows, container):
                raise ValueError(f"词库 {filename} 格式错误，应为 {container.__name__}")
            sources[key] = rows
        self.sources = sources
        tags = adapt_split_sources(sources)
        # Use original action categories before reducing them for the sidebar.
        self._related_terms = related_terms(tags)
        self.library = ArtistLibrary(data_dir.parent, tags)
        words = data_dir.parent / "catalog-zh.json"
        lexicon = json.loads(words.read_bytes()) if words.is_file() else {}
        self.facet_text = lexicon.get("facets", {})
        self.group_text = lexicon.get("group_facets", {})
        if not self.group_text and lexicon.get("action_traits"):
            self.group_text["action"] = {"trait": lexicon["action_traits"]}
        self.filter_keys = {
            (group, facet): {alias:key for key, spec in options.items() for alias in spec["aliases"]}
            for group, fields in self.group_text.items() for facet, options in fields.items()
        }
        corrections = lexicon.get("filter_corrections", {})
        names, terms = lexicon.get("names",{}), lexicon.get("terms",{})
        aliases = lexicon.get("aliases",{})
        index = {}
        for tag in tags:
            key = tag["id"]
            zh = names.get(key, "")
            if zh:
                tag["name_zh"] = zh
            if tag["type"] != "artist":
                tag["tooltip_zh"] = {s:terms[s] for s in tag["tooltip_tags"] if terms.get(s)}
            fields = tag["filter_values"]
            group = tag["type"]
            facets = []
            if key in corrections:
                fields.update(corrections[key])
            keywords = tag["keywords"]
            if group == "action":
                # Only change the browse index. Keep the prompt, identity and
                # upstream categories available to existing workflows.
                fields["category"] = [pose_category(tag)]
                keywords = [w for w in keywords if w not in tag["categories"]]
                facets.extend(fields["category"])
            if group == "clothing" and not fields.get("category"):
                fields["category"] = ["Other outfits · 其他穿搭"]
            # Group filter values only. Never rewrite the source, card ID or prompt.
            text = self.group_text.get(group, self.facet_text)
            for f, values in fields.items():
                if f not in text:
                    continue
                keys = self.filter_keys.get((group, f), {})
                fields[f] = list(dict.fromkeys(keys.get(v, v) for v in values))
                for v in fields[f]:
                    spec = text[f].get(v)
                    facets.append(label_for_value(f, v, text))
                    if isinstance(spec, dict):
                        facets.extend(spec["aliases"])
                        facets.extend(spec.get("search", []))
            extras = [STYLE_SYNONYMS[s] for s in tag["keywords"] if s in STYLE_SYNONYMS]
            primary = (normalize(tag["name"]),normalize(zh),normalize(tag["raw"]))
            raw = [*primary, tag["source_id"], tag.get("original_id",""), *tag["aliases"],
                   *keywords, *tag["tooltip_tags"], *tag.get("tooltip_zh",{}).values(),
                   *facets, *extras, *aliases.get(key,[])]
            index[key] = (primary, normalize(" \n ".join(dict.fromkeys(s for s in raw if s))))
        self.search_index = index
        # A named pose can also occur in a bilingual category caption, e.g.
        # "Sitting & Kneeling". Keep exact pose aliases out of category matches.
        self.action_names = {}
        for item in tags:
            if item["type"] != "action":
                continue
            primary = index[item["id"]][0]
            for term in (*primary[:2], *primary[2].split(",")):
                if term.strip():
                    self.action_names.setdefault(term.strip(), set()).add(item["id"])
        # A body part is still searchable even though it no longer needs a menu.
        self.action_parts = {
            normalize(word): key
            for key, spec in self.group_text.get("action", {}).get("trait", {}).items()
            if key in {"hand", "arm", "finger", "leg", "foot", "knee", "head", "hair", "face", "elbow"}
            for word in (key, spec["zh"], *spec["aliases"])
        }
        self.display_names = names
        self.display_terms = terms
        self.prompt_labels = build_labels(terms,tags)
        self.gallery_terms = {normalize(word):label for word,label in terms.items() if label}
        self.tags = tags
        # Assign one position per card while retaining every filter membership.
        self._browse_sections = {}
        for group in ("character", "clothing", "scene", "action"):
            field = "series" if group == "character" else "category"
            if group == "action":
                order = {key: (i, title) for i, (title, _, keys) in enumerate(BROWSE_SECTIONS)
                         for key in keys}
            else:
                fields = self.facets(group, field)["facets"]
                values = fields[0]["values"] if fields else []
                # Hundreds of series would overlap on a single scrubber.
                # Keep common series as stops and all series in the sidebar.
                if group == "character":
                    values = sorted(values, key=lambda v: -v["count"])[:12]
                order = {v["value"]: (i, v["label"].split(" · ")[-1].split(" (")[0])
                         for i, v in enumerate(values)}
            for tag in self._group_items(group):
                keys = tag_filter_values(tag, field)
                other = (len(order), "未分类")
                if group == "character":
                    other = (len(order), "其他作品") if keys else (len(order)+1, "未标注作品")
                self._browse_sections[tag["id"]] = next((order[k] for k in keys if k in order), other)
        # The default order does not depend on likes, stars or a search.
        # Build it once, independently of the cache of recent filtered views.
        for group in GROUPS:
            self._default_order[group] = self._sort(self._group_items(group), default_sort(group), group)
        self.character_names = {_conflict_key(t["name"]): t for t in tags if t["type"] == "character"}
        self.moves = action_index(tags)
        self.artist_literals = {
            normalize(t["raw"]): t["raw"]
            for t in self.tags if t["type"] == "artist"
        }
        self.image_urls = {
            tag[field] for tag in self.tags
            for field in ("image", "image_p2") if tag.get(field)
        }
        self.log.info("本地词库载入完成", path=str(data_dir), count=len(tags))

    def update_library(self, payload):
        with self.library_lock:
            result = self.library.save(payload)
            self._ordered.cache_clear()
            self._scope_mask.cache_clear()
            return result

    def localize_gallery(self, runs, tag_options=None):
        # Only annotate the transient API payload. Old metadata, revisions and
        # final prompt strings remain byte-for-byte identical on disk.
        if not runs and not tag_options:
            return
        # Keep the private glossary out of the regular catalog and search index.
        # Older saves may contain only English text, even with source_group=r18.
        glossary = {}
        path = project_path(self.config["data"].get("tag_dir", "data/anima_tools")).parent / "r18-tags.json"
        try:
            rows = json.loads(path.read_bytes()).get("items", [])
            glossary = {normalize(t["en"]): t["zh"] for t in rows if t.get("en") and t.get("zh")}
        except (OSError, ValueError, TypeError, AttributeError):
            pass

        def term_label(word):
            key = normalize(word)
            return self.prompt_labels.get(_conflict_key(word)) or self.gallery_terms.get(key) or glossary.get(key)

        for option in tag_options or ():
            if not option["zh"]:
                option["zh"] = term_label(option["value"]) or ""

        for run in runs:
            labels = {}
            metadata = run.get("metadata") or {}
            tags = metadata.get("tags") or run.get("tags") or []
            tags = [tag for tag in tags if isinstance(tag, dict)]
            for tag in tags:
                raw = str(tag.get("raw") or tag.get("name") or "")
                private = tag.get("source_group") == "r18" or str(tag.get("id","")).startswith("r18-")
                label = glossary.get(normalize(raw)) if private else self.display_names.get(tag.get("id"))
                label = label or tag.get("name_zh")
                if not label and tag.get("type") != "artist":
                    label = term_label(raw)
                if label:
                    tag["name_zh"] = label
                    if tag.get("type") == "tag" and "," not in raw:
                        labels.setdefault(raw.strip(), label)
                for word,zh in (tag.get("tooltip_zh") or {}).items():
                    if zh and word in raw:
                        labels.setdefault(word,zh)
            # Older records and edited/queued prompts can contain fields which
            # aren't represented by any original selection.
            selected = run.get("selected_tags") or metadata.get("selected_tags") or []
            if isinstance(selected, str):
                selected = [selected]
            texts = [run.get("final_prompt") or metadata.get("final_prompt") or "",
                     *(s.get("raw","") if isinstance(s, dict) else s for s in selected),
                     *(tag.get("raw","") for tag in tags)]
            for raw in texts:
                for _, part in _fields(str(raw)):
                    word = part.strip()
                    if word and word not in labels:
                        label = term_label(word)
                        if label:
                            labels[word] = label
            run["tooltip_zh"] = labels

    def library_summary(self):
        with self.library_lock:
            return self.library.summary()

    def escape_artist_tags(self, prompt):
        # Also cover manually typed text and prompts saved before the fix.
        # Match only registered names. Leave external weighting syntax intact.
        def replace(match):
            token = re.sub(r":[+-]?(?:\d+(?:\.\d*)?|\.\d+)\)\s*$", "", match.group()).rstrip()
            value = self.artist_literals.get(normalize(token))
            return value + match.group()[len(token):] if value else match.group()
        return re.sub(r"(?<![\w@])@[^,，\r\n]+", replace, prompt)

    def catalog(self):
        totals = Counter(tag["type"] for tag in self.tags)
        totals["all"] = len(self.tags)
        sections = [dict(id=key, label=GROUP_LABELS[key], count=totals[key]) for key in GROUPS]
        return {
            "total": totals["all"],
            "groups": sections,
            "defaults": dict(zip(GROUPS, map(default_sort, GROUPS))),
            "sorts": dict(zip(GROUPS, map(sort_options, GROUPS))),
            "pose_directory": BROWSE_SECTIONS,
            "library": self.library_summary(),
        }

    def _sidebar(self, group):
        if group not in self._sidebars:
            self._sidebars[group] = Sidebar(group, self.facets(group)["facets"], self._default_order[group])
        return self._sidebars[group]

    def _base_mask(self, group, q, extra):
        if not q and not extra:
            return self._sidebar(group).all
        criteria = query_terms(q) if q else None
        filters = dict(extra)
        items = self._default_order[group]
        bits = bytearray((len(items) + 7) // 8)
        for i, tag in enumerate(items):
            if criteria and not self._matches(tag, criteria):
                continue
            if filters and not self._matches_filters(tag, filters, group):
                continue
            bits[i // 8] |= 1 << (i % 8)
        return int.from_bytes(bits, "little")

    def facets(self, group="all", facet=None, q="", sidebar=False):
        group = str(group or "all").strip().lower()
        if sidebar and group in BROWSE_GROUPS:
            with self.library_lock:
                return {"facets": self._sidebar(group).fields}
        items = self._group_items(group)
        text = self.group_text.get(group, self.facet_text)
        facets = facet_payload(items, group, facet=facet, query=q, translations=text)
        if group == "action":
            ranks = {name: i for i, name in enumerate(POSE_ORDER)}
            for field in facets:
                if field["id"] == "category":
                    field["values"].sort(key=lambda v: ranks.get(v["value"], len(ranks)))
        return {"facets": facets}

    def _parse_filters(self, group, values):
        filters = parse_filter_params(values)
        for facet, values in filters.items():
            keys = self.filter_keys.get((group, facet), {})
            filters[facet] = {keys.get(s, s) for s in values}
        return filters

    def _action_scope(self, q):
        # Switching a category replaces the previous trait. Count possible
        # choices before either filter, using the same text match as the grid.
        criteria = query_terms(q) if q else None
        scope = {"": {"total": 0, "traits": Counter()}}
        for tag in self._default_order.get("action", ()):
            if criteria and not self._matches(tag, criteria):
                continue
            traits = set(tag_filter_values(tag, "trait"))
            for category in {"", *tag_filter_values(tag, "category")}:
                if category not in scope:
                    scope[category] = {"total": 0, "traits": Counter()}
                scope[category]["total"] += 1
                scope[category]["traits"].update(traits)
        return scope

    def query(self, group="all", q="", page=1, page_size=30, source="all", image="all", sort=None, filters=None, seed=None, liked_ids=None, grid_slots=None, sidebar=False, card_order=False,
              cards_only=False):
        group = str(group or "all").strip().lower()
        q = str(q or "").strip().lower()
        page = max(int(page or 1), 1)
        page_size = min(200, max(int(page_size or 30), 1))
        fallback = default_sort(group)
        sort = (sort or ("relevance" if q else fallback)).lower()
        valid = {option["id"] for option in sort_options(group)}
        if group == "artist":
            valid.add("unique-desc")
        if q:
            valid.add("relevance")
        if sort not in valid:
            sort = fallback
        # Concurrent page requests from one drag share the same computation.
        with self.library_lock:
            items, counts = self._ordered(group, q, sort, tuple(filters or ()),
                                          str(seed or "") if sort == "random" else "",
                                          frozenset(liked_ids or ()) if sort.startswith("favorite-") else None)
            if cards_only:
                # Search exposes single-field cards through the shared term view.
                # Filter before pagination so page boundaries and atlas slots agree.
                singles = set(self._single_ids)
                items = [item for item in items if item["id"] not in singles]
                counts = Counter(item["type"] for item in items)
                counts["all"] = len(items)
            scope = self._action_scope(q) if group == "action" and page == 1 and not sidebar else None
            sections = self._browse_sections
            card_positions = self._card_positions
            sidebar_counts = None
            if sidebar and page == 1 and group in BROWSE_GROUPS:
                def base(others):
                    extra = tuple(sorted((k, tuple(sorted(v))) for k, v in others.items()))
                    return self._scope_mask(group, q, extra)
                sidebar_counts = self._sidebar(group).counts(self._parse_filters(group, filters or ()), base)
        page = min(page, max(1, (len(items) + page_size - 1) // page_size))
        end = page * page_size
        start = end - page_size
        payload = {
            "items": items[start:end],
            "matches": dict(counts),
            "total": len(items),
            "sort": sort,
            "page": page,
            "page_size": page_size,
            "has_more": len(items) > end,
        }
        if sidebar_counts is not None:
            payload["sidebar_counts"] = sidebar_counts
        if scope is not None:
            payload["action_scope"] = scope
        if (grid_slots is not None and page == 1 and sort == "catalog"
                and group in ("character", "clothing", "scene", "action")
                and ("series" if group == "character" else "category") not in parse_filter_params(filters)):
            # Recompute offsets against this exact filtered sequence, once per view.
            markers = []
            for index, tag in enumerate(items):
                title = sections[tag["id"]][1]
                if not markers or markers[-1]["title"] != title:
                    markers.append({"start": index, "title": title})
            payload["markers"] = markers
        if card_order and page == 1 and group in ("character", "clothing", "scene", "action"):
            # Mixed collections page by ID. Send only compact offsets in
            # the local card index, in the native filter/sort order.
            payload["card_order"] = [card_positions[tag["id"]] for tag in items]
        elif grid_slots and page == 1:
            # One compact position map for this exact result, never on page turns.
            payload["positions"] = [grid_slots.get(tag["id"], 0) for tag in items]
        return payload

    def _order(self, group, q, sort, filters, seed, liked_ids):
        fallback = default_sort(group)
        if not q and not filters and sort == fallback and group in self._default_order:
            return self._default_order[group], {}
        parsed_filters = self._parse_filters(group, filters)
        counts = {}
        if q:
            criteria = query_terms(q)
            matching = [t for t in self.tags if self._matches(t, criteria)]
            counts = Counter(t["type"] for t in matching)
            counts["all"] = len(matching)
            items = matching if group=="all" else [t for t in matching if t["type"]==group]
        else:
            items = self._group_items(group)
        if parsed_filters:
            items = [tag for tag in items if self._matches_filters(tag, parsed_filters, group)]
        # Rank the whole filtered set before slicing. A user-selected order
        # takes priority over search relevance, even for the default field.
        if sort == "relevance" and group in ("character", "clothing", "scene", "action"):
            fallback = "works-desc" if group == "character" else "id-desc"
        items = self._sort(items, fallback if sort == "relevance" else sort,
                           group=group, seed=seed, liked_ids=liked_ids)
        if q and sort == "relevance" and not criteria[1]:
            phrase = " ".join(criteria[0])
            def relevance(tag):
                names, text = self.search_index[tag["id"]]
                if phrase in names: return 0
                if any(s.startswith(phrase) for s in names): return 1
                if any(phrase in s for s in names): return 2
                return 3 if phrase in text else 4
            items.sort(key=relevance)

        return items, counts

    def browse_index(self, slots, q="", *, include_artists=True):
        """Small catalog keys only. Keep full prompts and image checks off the scroll path."""
        with self.library_lock:
            q = q.strip().lower()
            if q:
                matches, _ = self._ordered("all", q, "relevance", (), "", None)
                return {"matches": [tag["id"] for tag in matches if include_artists or tag["type"] != "artist"]}
            labels, groups, favorites = {}, {}, []
            for tag in self.tags:
                kind, key = tag["type"], tag["id"]
                if kind == "artist" and not include_artists:
                    continue
                fields = {"artist": ("render", "genre", "medium", "technique"),
                          "character": ("series",)}.get(kind, ("category",))
                text = self.group_text.get(kind, self.facet_text)
                details = []
                for field in fields:
                    for value in tag_filter_values(tag, field):
                        label = label_for_value(field, value, text)
                        details.append(labels.setdefault(label, len(labels)))
                groups.setdefault(kind, []).append([key, tag["name"], slots.get(key, 0), *details])
                if tag.get("favorite"):
                    favorites.append(key)
            result = {"groups": groups, "labels": list(labels), "favorites": favorites}
            if not include_artists:
                result["single_ids"] = self._single_ids
                result["related_terms"] = self._related_terms
            return result

    def by_ids(self, ids):
        ids = tuple(ids or ())
        lookup = self._cards
        if any(key.startswith("outfit-") for key in ids):
            lookup = lookup.copy()
            lookup.update((item["id"], item) for tag in self.tags for item in tag.get("outfits", ()))
        return [lookup[item_id] for item_id in ids if item_id in lookup]

    def has_image_url(self, url):
        candidate = str(url or "").strip()
        return bool(candidate) and candidate in self.image_urls

    def random_tags(self, counts, fixed_tags=None, filters_by_group=None, queries_by_group=None, *, plan=None):
        # Only the generator uses the per-image planner. Library and agent
        # callers can still request any number of distinct search results.
        if plan is not None and plan.pools is not None:
            return plan.draw()
        if plan is not None:
            plan.identify_character(self.character_names)
        selected = list(fixed_tags or ())
        selected_ids = {tag.get("id") for tag in selected}
        filters_by_group = filters_by_group or {}
        queries_by_group = queries_by_group or {}
        pools = {}
        for group, requested in (counts or {}).items():
            count = int(requested or 0)
            if count <= 0 or (plan is not None and not plan.additive and group in plan.pinned):
                continue
            group_filters = self._parse_filters(group, filters_by_group.get(group, []))
            group_query = str(queries_by_group.get(group) or "").strip().lower()
            pool = [
                item for item in self.tags
                if item["type"] == group and item["id"] not in selected_ids
                and (not group_filters or self._matches_filters(item, group_filters, group))
            ]
            if group_query:
                criteria = query_terms(group_query)
                pool = [tag for tag in pool if self._matches(tag, criteria)]
            if plan is not None:
                pools[group] = pool
                continue
            picks = random.sample(pool, k=min(len(pool), count))
            selected.extend(picks)
            selected_ids.update(item["id"] for item in picks)
        if plan is not None:
            ids = [t["id"] for t in selected if t.get("type") == "character" and t.get("id")]
            plan.prepare(pools, self.by_ids(ids) if ids else [], self.moves, self.prompt_labels)
            return plan.draw()
        return selected

    def _matches(self, tag, criteria):
        tokens, artists = criteria
        primary, text = self.search_index[tag["id"]]
        if artists:
            return tag["type"]=="artist" and primary[2] in artists
        if tag.get("collections"):
            text += " " + normalize(" ".join(tag["collections"]))
        if tag["type"] == "action":
            named = self.action_names.get(" ".join(tokens))
            if named:
                return tag["id"] in named
            part = self.action_parts.get(" ".join(tokens))
            if part:
                return part in tag["filter_values"].get("trait", ())
        if tag["type"] in EXACT_FILTER_TERMS:
            field, lookup = EXACT_FILTER_TERMS[tag["type"]]
            exact = lookup.get(" ".join(tokens))
            if exact:
                return exact in tag["filter_values"][field]
        for token in tokens:
            if token not in text:
                return False
        return bool(tokens)

    @staticmethod
    def _matches_filters(tag, filters, group):
        for facet, selected in filters.items():
            if group == "artist" and facet == "favorite":
                if not tag.get("favorite"):
                    return False
                continue
            if group == "artist" and facet == "stars":
                rating = tag.get("rating", 0)
                if not any((val == "unrated" and not tag.get("personal_rating")) or
                           (val == "mine" and tag.get("personal_rating")) or
                           (val in {"1","2","3","4","5"} and rating >= int(val)) for val in selected):
                    return False
                continue
            values = set(tag_filter_values(tag, facet))
            if group == "action" and facet == "category":
                # Accept the original category keys from an already-open page
                # or a saved API request without listing them as extra choices.
                values.update(key for key in tag.get("categories", ()) if key not in POSE_ORDER)
            if facet == "trait" and group in ("clothing", "scene", "action"):
                if not values.issuperset(selected):
                    return False
            elif values.isdisjoint(selected):
                return False
        return True

    def _group_items(self, group):
        if group == "all":
            return self.tags.copy()
        return [card for card in self.tags if card["type"] == group]

    def _sort(self, items, sort, group="all", seed=None, liked_ids=None):
        if not is_sortable_group(group):
            return list(items)
        liked_ids = liked_ids or frozenset()

        def name_key(tag):
            return str(tag.get("name") or "").casefold(), tag.get("id", "")

        def works(tag):
            return int(tag.get("post_count") or 0)

        if sort == "catalog" and group in ("character", "clothing", "scene", "action"):
            recent = self._sort(items, "works-desc" if group == "character" else "id-desc", group)
            return sorted(recent, key=lambda tag: self._browse_sections[tag["id"]])
        descending = sort.endswith("-desc")
        sign = -1 if descending else 1
        if sort == "random":
            salt = (str(seed or "default") + ":").encode("utf-8")

            def shuffle_key(card):
                return sha1(salt + card["id"].encode("utf-8"), usedforsecurity=False).digest()

            return sorted(items, key=shuffle_key)
        if sort.startswith("name-"):
            return sorted(items, key=name_key, reverse=descending)
        if sort.startswith("favorite-"):
            def favorite_key(tag):
                liked = tag.get("favorite") if tag.get("type") == "artist" else tag.get("id") in liked_ids
                return sign * int(bool(liked)), -works(tag), name_key(tag)
            return sorted(items, key=favorite_key)
        if sort.startswith("works-"):
            return sorted(items, key=lambda t: (sign * works(t), name_key(t)))
        if sort.startswith("rating-"):
            return sorted(items, key=lambda t: (sign * (t.get("rating") or 0),
                          -(t.get("personal_rating") or 0), -works(t), name_key(t)))
        if sort.startswith("id-"):
            return sorted(items, key=lambda t: (str(t.get("source_id") or t["id"]), t["id"]), reverse=descending)
        if sort == "unique-desc":  # Retain the original artist API option.
            return sorted(items, key=lambda t: (-float(t.get("uniqueness_score") or 0), name_key(t)))
        return list(items)
