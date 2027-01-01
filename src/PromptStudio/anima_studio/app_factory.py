"""Local HTTP surface for Studio's catalog, generation queue and gallery."""
import json
from pathlib import Path
from tempfile import TemporaryFile

from flask import Flask, jsonify, request, send_file, send_from_directory, Response, stream_with_context

from .comfyui import ComfyUIClient
from .generated_assets import GeneratedAssetStore, fetch_comfy_image
from .image_cache import ImageCache, read_metadata
from .preview_batch import ScrubIndex, preview_batch
from .llm import LLMClient
from . import local_controls
from .local_controls import ROOT
from .tools_library import read_library, read_my_tags, preview_key
from .generation import GenerationService, gallery_tags
from .tags import TagRepository
from .run_log import RunLog
from .tasks import generation_count, register_tasks
from .workspace import MAX_BODY as AGENT_MAX_BODY, register_workspace
from .workflow import WorkflowService


# Hand-matched by meaning and source ID. A trait alone (for example, a
# gesture or the seated yoga pose) does not establish a matching example.
WORD_EXAMPLES = {
    "undressing":   ("pose_1792200000017", "undressing"),
    "on all fours": ("pose_1792200000211", "on all fours"),
    "arched back":  ("pose_1792200000212", "arched back"),
    "bent over":    ("pose_1792200000213", "bent over"),
    "leg lift":     ("pose_1792200000221", "leg lift"),
    "legs up":      ("pose_1792200000222", "legs up"),
    "spread legs":  ("pose_1792200000228", "spread legs"),
    "holding legs": ("pose_1792200000217", "hugging own legs"),
    "condom":       ("pose_1792200000085", "holding condom"),
    "bed":          ("bg_1782255870820", "bed"),
    "bedroom":      ("bg_1782250715458", "bedroom"),
    "sofa":         ("bg_1782250407493", "sofa"),
    "bathroom":     ("bg_1782250424897", "bathroom"),
    "shower":       ("bg_1782251180350", "showering"),
    "bath":         ("bg_1782250579958", "bathtub"),
    "car":          ("bg_1782255552964", "car"),
    "outdoors":     ("bg_1782247480954", "outdoors"),
    "from above":   ("bg_1782253696119", "from above"),
    "steam":        ("bg_1782250779699", "steam"),
}


def create_app(config):
    assets = Path(__file__).resolve().parents[1] / "static"
    app = Flask(__name__, static_url_path="/static", static_folder=str(assets))
    log = RunLog(timing_log=ROOT/"Logs/generation-times.jsonl")
    # All HTTP handlers and background jobs share one local set of services.
    image_cache = ImageCache(config, log)
    tags = TagRepository(config, log)
    generated_assets = GeneratedAssetStore(config, log)
    comfyui = ComfyUIClient(config, log)
    workflow_service = WorkflowService(config, log)
    scrub_index = ScrubIndex(image_cache)
    generation = GenerationService(config, tags, workflow_service, comfyui, generated_assets, LLMClient(config, log))

    @app.get("/api/health")
    def health():
        return jsonify(app="Anima Prompt Studio", root=str(ROOT), ok=True)

    @app.get("/api/loras")
    def loras():
        return jsonify(items=local_controls.available())

    @app.get("/api/tools-library")
    def tools_library():
        response = jsonify(read_library(labels=tags.prompt_labels))
        response.headers["Cache-Control"] = "private, no-store"
        return response

    @app.get("/api/my-tags")
    def my_tags():
        try:
            response = jsonify(read_my_tags(labels=tags.prompt_labels))
        except (OSError, ValueError):
            response = jsonify(ok=False, error="无法读取「我的 Tag」，请检查 Anima Tools 的个人词库文件。")
            response.status_code = 500
        response.headers["Cache-Control"] = "private, no-store"
        return response

    @app.post("/api/preview-batch")
    def local_previews():
        return preview_batch(request.get_json().get("paths"), image_cache, tags, generated_assets)

    @app.get("/api/grid-atlas/<name>")
    def grid_atlas(name):
        return scrub_index.send(name)

    @app.get("/api/tools-preview/<source>/<uid>.webp")
    def tools_preview(source, uid):
        # Use the same local cache as the selector. A miss must never start a download.
        key = preview_key(source, uid)
        if key:
            image, meta = image_cache._paths_for(key)
            root = image_cache.cache_dir.resolve()
            if (image.is_file() and image.resolve().is_relative_to(root)
                    and meta.is_file() and meta.resolve().is_relative_to(root)):
                info = read_metadata(meta)
                if info.get("source_url") == key and info.get("content_type") == "image/webp":
                    return send_from_directory(image.parent, image.name, mimetype="image/webp", max_age=3600)
        return "", 404, {"Cache-Control": "no-store"}

    def local_examples(only=None):
        sources = {t["source_id"]: t for t in tags.tags if t["type"] in ("action","scene")}
        cache_root = image_cache.cache_dir.resolve()
        for word, (sid, term) in WORD_EXAMPLES.items():
            if only is not None and sid != only:
                continue
            tag = sources.get(sid)
            if not tag or not tag.get("image") or term not in tag["tooltip_tags"]:
                continue
            path, info = image_cache._paths_for(tag["image"])
            if not path.is_file() or not path.resolve().is_relative_to(cache_root) or not info.resolve().is_relative_to(cache_root):
                continue
            mime = read_metadata(info).get("content_type")
            if mime in ("image/webp", "image/png", "image/jpeg"):
                yield word, tag, path, mime

    @app.get("/api/r18-examples/<source_id>")
    def r18_example(source_id):
        # Never download on a miss, and never accept a path supplied by a client.
        for _, _, path, mime in local_examples(source_id):
            return send_from_directory(path.parent, path.name, mimetype=mime, max_age=86400)
        return jsonify(error="本地例图不可用"), 404

    @app.get("/api/r18-tags")
    def r18_tags():
        # This lookup uses local metadata only. It stays outside the random pool.
        source = ROOT / "Datasets" / "r18-tags.json"
        if not source.is_file():
            return jsonify(items=[], categories={}, stages={}, origins={}, negative_defaults=generation.negative_defaults())
        data = json.loads(source.read_bytes())
        examples = {word:dict(url="/api/r18-examples/"+tag["source_id"], group=tag["type"],
                              name=tag.get("name_zh") or tag["name"], extension=mime.split("/")[1])
                    for word, tag, _, mime in local_examples()}
        for row in data["items"]:
            if row["en"] in examples:
                row["example"] = examples[row["en"]]
        return jsonify(**data, negative_defaults=generation.negative_defaults())

    @app.before_request
    def local_requests():
        if request.blueprint == "studio_mcp":
            # Its endpoint enforces loopback, origin, JSON size and RPC errors.
            return
        if request.host.split(":")[0] not in ("127.0.0.1", "localhost"):
            return jsonify(error="Local clients only"), 403
        if request.method == "POST":
            if request.endpoint == "local_previews":
                request.max_content_length = 96 * 1024
            if request.blueprint == "agent":
                request.max_content_length = AGENT_MAX_BODY
            if request.headers.get("Sec-Fetch-Site") == "cross-site" or not request.is_json:
                return jsonify(error="Expected local JSON request"), 403
            payload = request.get_json(silent=True)
            if not isinstance(payload, dict):
                return jsonify(error="Expected a JSON object"), 400
            if payload.get("use_llm", False):
                return jsonify(error="当前本地部署已关闭外部 LLM。"), 400

    @app.after_request
    def local_assets(response):
        response.headers["Content-Security-Policy"] = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; frame-ancestors 'none'"
        return response

    @app.post("/api/random-preview")
    def random_preview():
        # Text-only preview. No prompt files, GPU jobs, gallery entries or task state.
        try:
            return jsonify(generation.preview(request.get_json()))
        except (ValueError, TypeError, KeyError) as exc:
            return jsonify(ok=False, error=str(exc)), 400

    def failure(message, exc, **details):
        log.error(message, exc=exc, **details)
        return jsonify(ok=False, error=str(exc)), 500

    @app.get("/")
    def index():
        return app.send_static_file("index.html")

    def gallery_favorites():
        try:
            return generated_assets.favorite_names()
        except (OSError, ValueError):
            # A broken personal index must not prevent normal browsing or generation.
            return None

    @app.get("/api/catalog")
    def catalog():
        payload = dict(tags.catalog())
        payload["gallery_favorites"] = gallery_favorites()
        payload["task_tracking"] = True
        payload["result_feed"] = True
        payload["task_cancellation"] = True
        payload["task_queue"] = True
        payload["task_queue_events"] = True
        payload["task_queue_prompts"] = True
        payload["task_queue_preview_edit"] = True
        payload["task_queue_move"] = True
        payload["task_queue_cancel_many"] = True
        payload["active_tasks"] = active_tasks()
        payload.update(generation.editor_defaults())
        payload.update(comfyui=comfyui.status())
        return jsonify(payload)

    @app.get("/api/prompt-labels")
    def prompt_labels():
        return jsonify(terms=tags.prompt_labels, includes_phrases=True)

    @app.post("/api/reload-data")
    def reload_data():
        tags.reload()
        return jsonify(dict(tags.catalog(), ok=True))

    @app.get("/api/catalog-index")
    def catalog_index():
        # Only the local All view joins this index with optional libraries.
        # Do not add personal presets or extensions to the generation pool.
        response = jsonify(tags.browse_index(scrub_index.slots, request.args.get("q", ""),
                                             include_artists=request.args.get("scope") != "materials"))
        response.headers["Cache-Control"] = "private, no-store"
        return response

    @app.get("/api/catalog-cards")
    def catalog_cards():
        ids = request.args.getlist("id")
        if not 1 <= len(ids) <= 200:
            return jsonify(ok=False, error="请一次读取 1 至 200 张素材卡"), 400
        cards = tags.by_ids(ids)
        if len(cards) != len(ids):
            return jsonify(ok=False, error="素材库已变动，请刷新索引"), 409
        response = jsonify(items=[image_cache.tag_payload(tag) for tag in cards])
        response.headers["Cache-Control"] = "private, no-store"
        return response

    @app.get("/api/tags")
    def query_tags():
        args = request.args
        options = {k: args.get(k, "all") for k in ("group", "source", "image")}
        options.update(q=args.get("q", ""), sort=args.get("sort"), seed=args.get("seed"),
                       page=args.get("page", 1), page_size=args.get("page_size", 30),
                       filters=args.getlist("filter"), liked_ids=args.getlist("liked"))
        page = tags.query(
            **options,
            sidebar=request.args.get("sidebar") == "1",
            grid_slots=scrub_index.slots if request.args.get("rail") == "1" else None,
            card_order=request.args.get("card_order") == "1",
            cards_only=request.args.get("cards_only") == "1",
        )
        cards = [image_cache.tag_payload(item) for item in page.get("items", ())]
        return jsonify(dict(page, items=cards))

    @app.post("/api/artist-library")
    def update_artist_library():
        try:
            return jsonify(ok=True, **tags.update_library(request.get_json()))
        except ValueError as exc:
            return jsonify(ok=False, error=str(exc)), 400
        except Exception as exc:
            log.error("Saving artist library failed.", exc=exc)
            return jsonify(ok=False, error="画师记录未能保存，请检查本地数据目录。"), 500

    @app.get("/api/facets")
    def query_facets():
        data = tags.facets(
            group=request.args.get("group", "all"),
            sidebar=request.args.get("sidebar") == "1",
        )
        return jsonify(data)

    @app.get("/api/facet")
    def query_facet():
        args = request.args
        data = tags.facets(group=args.get("group", "all"), q=args.get("q", ""), facet=args.get("facet"))
        return jsonify(data)

    @app.post("/api/prepare-prompt")
    def prepare_prompt():
        payload = request.get_json()
        try:
            return jsonify(generation.prepare_prompt(payload))
        except Exception as exc:
            return failure("Prompt preparation failed.", exc)

    @app.post("/api/generate")
    def generate():
        try:
            payload = request.get_json(force=True)
            items = legacy_results("generate", payload, 1) if payload.get("submit_to_comfyui") else generation.items("generate", payload, 1)
            return jsonify(next(items))
        except Exception as exc:
            return failure("Generation failed.", exc)

    app.extensions["studio_results_gallery"] = generated_assets
    active_tasks, legacy_results = register_tasks(app, generation.items, log, generation.validate_queue_edit)

    def random_items(payload, count):
        if payload.get("submit_to_comfyui"):
            return legacy_results("random", payload, count)
        return generation.items("random", payload, count)

    @app.post("/api/random-batch")
    def random_batch():
        payload = request.get_json()
        try:
            count = generation_count("random", payload)
        except ValueError as exc:
            return jsonify(ok=False, error=str(exc)), 400
        try:
            return jsonify({"ok": True, "results": list(random_items(payload, count))})
        except Exception as exc:
            return failure("Random batch failed.", exc)

    @app.post("/api/random-batch-stream")
    def random_batch_stream():
        payload = request.get_json()
        try:
            count = generation_count("random", payload)
        except ValueError as exc:
            return jsonify(ok=False, error=str(exc)), 400

        def stream_results():
            completed = 0
            try:
                for result in random_items(payload, count):
                    completed += 1
                    yield json.dumps(dict(type="result", result=result), ensure_ascii=False) + "\n"
            except Exception as exc:
                log.error("Random batch item failed.", exc=exc)
                yield json.dumps({"type": "error", "ok": False, "index": completed + 1,
                                  "error": str(exc)}, ensure_ascii=False) + "\n"
                return
            yield json.dumps(dict(type="done", ok=True, count=completed)) + "\n"

        return Response(stream_with_context(stream_results()), mimetype="application/x-ndjson")

    @app.get("/api/comfy-image")
    def comfy_image():
        try:
            image = fetch_comfy_image(config, request.args)
            return Response(image.content, content_type=image.headers.get("Content-Type") or "image/png")
        except Exception as exc:
            return failure("Image proxy failed.", exc)

    @app.get("/api/cached-image/<digest>")
    def cached_image(digest):
        source = request.args.get("url", "")
        try:
            if tags.has_image_url(source):
                return image_cache.send(digest, source)
            return jsonify(ok=False, error="该图片未登记在当前素材库中。"), 403
        except Exception as exc:
            return failure("Cached image request failed.", exc, url=source)

    @app.post("/api/generated/selection-prompts")
    def selection_prompts():
        if (request.headers.get("X-Anima-Studio") != "gallery" or
                request.headers.get("Sec-Fetch-Site", "same-origin") not in {"same-origin", "none"}):
            return jsonify(error="请从本机图库操作"), 403
        data = request.get_json()
        if not isinstance(data, dict) or not isinstance(data.get("trash", False), bool):
            return jsonify(error="图库参数无效"), 400
        items = data.get("items")
        if not isinstance(items, list) or not 1 <= len(items) <= 500:
            return jsonify(error="请选择 1 至 500 条记录"), 400
        try:
            prompts = []
            for item in items:
                if not isinstance(item, dict):
                    raise ValueError
                row = generated_assets.get_run(item.get("name"), data.get("trash", False))
                if not row["revision"] or row["revision"] != item.get("revision"):
                    raise ValueError
                prompts.append(row["final_prompt"])
            return jsonify(prompts=prompts)
        except (OSError, ValueError):
            return jsonify(error="作品已变化，请重新选择"), 409

    @app.get("/api/generated/record")
    def gallery_record():
        try:
            item = generated_assets.get_run(request.args.get("name"), request.args.get("trash") == "1")
            return jsonify(ok=True, item=item)
        except (OSError, ValueError):
            return jsonify(ok=False, error="图库记录无效或不存在"), 404

    @app.get("/api/generated")
    def generated_runs():
        favorites = request.args.get("favorites") == "1"
        if favorites and request.args.get("trash") == "1":
            return jsonify(ok=False, error="收藏页不包括旧回收区。"), 400
        try:
            page = generated_assets.list_runs(
                favorites=favorites,
                limit=request.args.get("limit", 100),
                query=request.args.get("q", ""),
                page=request.args.get("page", 1),
                page_size=request.args.get("page_size"),
                trash=request.args.get("trash")=="1",
                timeline=request.args.get("timeline")=="1",
                tags=request.args.getlist("tag"),
                tag_options=request.args.get("tag_options")=="1",
            )
            tags.localize_gallery(page["items"], page.get("tag_options"))
            if "timeline" in page:
                page["gallery_favorites"] = gallery_favorites()
            return jsonify(ok=True, archive_available=True, trash_count=generated_assets.trash_count(), **page)
        except Exception as exc:
            return failure("Generated gallery scan failed.", exc)

    def local_gallery_request():
        return (request.remote_addr in {"127.0.0.1", "::1"} and
                request.headers.get("Origin") == request.host_url.rstrip("/") and
                request.headers.get("Sec-Fetch-Site", "same-origin") == "same-origin" and
                request.headers.get("X-Anima-Studio") == "gallery")

    @app.post("/api/generated/favorites")
    def update_gallery_favorites():
        if not local_gallery_request():
            return jsonify(ok=False, error="请从本机图库操作。"), 403
        body = request.get_json(silent=True)
        if not isinstance(body, dict) or set(body) != {"names", "favorite"}:
            return jsonify(ok=False, error="请指定作品和收藏状态。"), 400
        try:
            names = generated_assets.set_favorites(body["names"], body["favorite"])
            return jsonify(ok=True, gallery_favorites=names)
        except (OSError, ValueError):
            return jsonify(ok=False, error="保存收藏失败，请刷新图库后重试。"), 409

    @app.post("/api/generated/download")
    def download_gallery():
        if not local_gallery_request():
            return jsonify(error="请从本机 Studio 下载图片。"), 403
        data = request.get_json()
        items, trash = data.get("items"), data.get("trash", False)
        if (not isinstance(items, list) or not items or not isinstance(trash, bool)
                or set(data) - {"items", "trash"}):
            return jsonify(error="请选择要下载的作品。"), 400
        try:
            # send_file owns the handle on success. Closing it removes the
            # temporary ZIP, including when the browser cancels the transfer.
            stream = TemporaryFile()
            try:
                generated_assets.archive_images(stream, items, trash=trash)
                response = send_file(stream, mimetype="application/zip", as_attachment=True,
                                     download_name="AnimaStudio.zip")
                response.cache_control.no_store = True
                return response
            except Exception:
                stream.close()
                raise
        except ValueError as exc:
            return jsonify(error=str(exc)), 409
        except OSError as exc:
            log.error("Gallery download failed.", exc=exc)
            return jsonify(error="打包失败，请检查图片是否存在以及临时磁盘空间是否充足。"), 503

    @app.post("/api/generated/reveal")
    def reveal_gallery():
        if not local_gallery_request():
            return jsonify(error="请从本机 Studio 打开文件夹。"), 403
        data = request.get_json()
        trash = data.get("trash", False)
        if not isinstance(trash, bool) or set(data) - {"trash", "asset_path"}:
            return jsonify(error="图库位置无效。"), 400
        select = "asset_path" in data
        try:
            with generated_assets.gallery_lock:
                if select:
                    path = generated_assets.gallery_image(data["asset_path"], trash)
                else:
                    path = generated_assets.gallery_dir(trash)
                    if not path.is_dir():
                        return jsonify(error="当前图库目录尚未创建。"), 404
                local_controls.show_in_explorer(path, select=select)
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        except OSError:
            return jsonify(error="无法打开文件夹，请刷新图库后重试。"), 503
        return jsonify(ok=True)

    @app.post("/api/generated/<action>")
    def change_gallery(action):
        if action not in {"delete","restore"}:
            return jsonify(ok=False,error="未知图库操作。"),404
        if (request.headers.get("X-Anima-Studio")!="gallery" or
                request.headers.get("Sec-Fetch-Site","same-origin") not in {"same-origin","none"}):
            return jsonify(ok=False,error="请从本机图库操作。"),403
        data=request.get_json()
        if action=="delete" and data.get("confirm")!="permanent":
            return jsonify(ok=False,error="请先确认永久删除。"),400
        try:
            result=generated_assets.change_runs(action,data.get("items"),trash=data.get("trash",False),
                                               originals=data.get("originals",False))
            return jsonify(ok=True,**result)
        except ValueError as exc:
            return jsonify(ok=False,error=str(exc)),409
        except OSError as exc:
            log.error("Gallery operation failed.",exc=exc)
            return jsonify(ok=False,error="操作未全部完成，请刷新图库并检查文件是否被占用。"),409

    @app.get("/generated-trash/<path:asset_path>")
    def trash_asset(asset_path):
        try:
            path=generated_assets.gallery_image(asset_path, trash=True)
            return send_from_directory(path.parent,path.name)
        except (ValueError,OSError):
            return "",404

    @app.get("/generated-assets/<path:asset_path>")
    def generated_asset(asset_path):
        # Older galleries can have user-named folders. Keep read access separate
        # from the stricter record IDs used for reveal, archive and deletion.
        try:
            directory = generated_assets.gallery_dir()
            parts = asset_path.split("/")
            if any(name in ("", ".", "..") for name in parts) or any(c in asset_path for c in "\\:\0"):
                return "", 404
            target = directory.joinpath(*parts)
            if not target.is_file() or target.resolve(strict=True) != target:
                return "", 404
            return send_from_directory(directory, asset_path)
        except (ValueError, OSError):
            return "", 404

    @app.get("/compare")
    @app.get("/static/compare.html")
    def compare_page():
        from .compare_page import PAGE
        return PAGE

    @app.get("/api/compare")
    def comparison():
        from .studio_lab import compare, saved_sources
        if request.headers.get("X-Anima-Studio")!="queue" or request.remote_addr not in ("127.0.0.1","::1"):
            return jsonify(error="仅供本机查看"),403
        try:
            if request.args.get("trace"):
                data=saved_sources(generated_assets,request.args["trace"])
            else:
                data=compare(generated_assets,app.extensions["studio_queue"].records,
                             names=request.args.getlist("name"),batch_id=request.args.get("batch"),
                             workspace_id=request.args.get("workspace"),
                             limit=100,after=max(0,request.args.get("after",0,type=int)))
            return jsonify(data),200,{"Cache-Control":"no-store"}
        except (ValueError,OSError):
            return jsonify(error="请重新选择要对比的作品"),400

    @app.get("/api/performance")
    def performance():
        from .performance import report_status
        if request.headers.get("X-Anima-Studio")!="queue" or request.remote_addr not in ("127.0.0.1","::1"):
            return jsonify(error="仅供本机查看"),403
        return jsonify(report_status(app.extensions["studio_queue"].records,config,5)),200,{"Cache-Control":"no-store"}

    @app.get("/api/logs")
    def logs():
        return jsonify(items=log.list())

    from .lora_hub import register as register_lora_hub
    register_lora_hub(app,tags)
    from .studio_release import register as register_releases
    register_releases(app, active_tasks)
    register_workspace(app, tags, active_tasks, config=config)
    from .studio_mcp import register_mcp
    register_mcp(app, generation, tags, generated_assets)
    return app
