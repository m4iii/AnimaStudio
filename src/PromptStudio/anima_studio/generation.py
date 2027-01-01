"""One generation pipeline for direct, streamed, and reconnectable tasks.

Prompt selection and queue policy differ by mode. Graph binding, record creation,
saving and the public response are shared by every generated frame.
"""
import json
from collections import deque
from time import monotonic
from .performance import policy

from .config import project_path, workflow_option_by_id, workflow_option_payload, workflow_option_payloads
from .local_controls import generation_limits
from .prompting import build_raw_prompt, effective_prompt, tag_values
from .smart_random import LABELS as RANDOM_GROUPS, RandomPlan, apply_preview_edit
from .tasks import MAX_MANUAL_COUNT, TaskCancelled
from .workflow import normalize_cfg, normalize_steps, normalize_dimension, workflow_components, workflow_negative


def gallery_tags(items):
    """Keep personal library information out of shareable generation metadata."""
    result = []
    for item in items:
        if isinstance(item, dict) and item.get("type") == "artist":
            item = {k:v for k,v in item.items() if k not in {"rating", "favorite", "collections", "personal_rating", "auto_rating", "rating_signals"}}
            if isinstance(item.get("filter_values"), dict):
                item["filter_values"] = {k:v for k,v in item["filter_values"].items() if k != "collection"}
        result.append(item)
    return result


def workflow_config_from_payload(payload, config):
    return workflow_option_by_id(config, payload.get("workflow_id") or payload.get("workflow"))


def default_image_size(config, workflow_id=None):
    workflow_config = workflow_option_by_id(config, workflow_id)
    defaults = workflow_config.get("defaults", {})
    return {
        "width": normalize_dimension(defaults.get("width", workflow_config.get("default_width") or 1024), "width"),
        "height": normalize_dimension(defaults.get("height", workflow_config.get("default_height") or 1536), "height"),
    }


def default_sampling(config, workflow_id=None):
    workflow_config = workflow_option_by_id(config, workflow_id)
    defaults = workflow_config.get("defaults", {})
    return {
        "steps": normalize_steps(defaults.get("steps", 10)),
        "cfg": normalize_cfg(defaults.get("cfg", 1)),
    }


def image_size_from_payload(payload, config, workflow_id=None):
    default_size = default_image_size(config, workflow_id)
    return {
        "width": normalize_dimension(payload.get("image_width") if payload.get("image_width") not in (None, "") else default_size["width"], "width"),
        "height": normalize_dimension(payload.get("image_height") if payload.get("image_height") not in (None, "") else default_size["height"], "height"),
    }


def sampling_from_payload(payload, config, workflow_id=None):
    defaults = default_sampling(config, workflow_id)
    return {
        "steps": normalize_steps(payload.get("steps", defaults["steps"])),
        "cfg": normalize_cfg(payload.get("cfg", defaults["cfg"])),
    }


class GenerationService:
    def __init__(self, config, tags, workflow_service, comfyui, generated_assets, llm):
        self.config = config
        self.tags = tags
        self.workflow_service = workflow_service
        self.comfyui = comfyui
        self.generated_assets = generated_assets
        self.llm = llm

    def editor_defaults(self):
        default = workflow_option_by_id(self.config)
        options = workflow_option_payloads(self.config)
        negatives = self.negative_defaults(options)
        return {
            "default_prefix": self.config["raw_prompt"]["default_prefix"],
            "workflow": workflow_option_payload(default),
            "workflows": options,
            "negative_defaults": negatives,
            "image_size": default_image_size(self.config, default.get("id")),
            "sampling": default_sampling(self.config, default.get("id")),
            "generation_limits": generation_limits(),
            "manual_count_limit": MAX_MANUAL_COUNT,
        }

    def negative_defaults(self, options=None):
        if options is None:
            options = workflow_option_payloads(self.config)
        # Read the same CLIPTextEncode input that the workflow uses on a default run.
        defaults = {}
        for option in options:
            try:
                workflow = json.loads(project_path(option["source"]).read_bytes())
                option["components"] = workflow_components(workflow)
                if option["id"] == "turbo":
                    option["preset_loras"] = json.loads(workflow["27"]["inputs"]["lora_list_json"])
                text = workflow_negative(workflow)
                if isinstance(text, str):
                    defaults[option["id"]] = text
            except (OSError, ValueError, KeyError, TypeError, AttributeError):
                continue
        return defaults

    def prompt_negative(self, payload, workflow_id):
        if "negative_prompt" in payload:
            return payload["negative_prompt"]
        option = workflow_option_by_id(self.config, workflow_id)
        return workflow_negative(json.loads(project_path(option["source"]).read_bytes()))

    def resolve_prompt(self, payload, positive, workflow_id, *, random=False, negative=None):
        # The gallery retains the unfiltered edit for later reuse. Only the
        # effective positive text goes into the workflow, including random runs.
        if negative is None:
            negative = self.prompt_negative(payload, workflow_id)
        picks = payload.get("base_tags" if "base_prompt" in payload else "fixed_tags") if random else payload.get("tags")
        filtered = effective_prompt(positive, negative, picks)
        parts = {"raw_prefix": payload.get("raw_prefix", self.config["raw_prompt"]["default_prefix"]),
                 "extra_direction": payload.get("extra_direction", "")}
        source = positive if random else payload.get("positive_source", positive)
        if isinstance(source, str) and source != filtered and effective_prompt(source, negative, picks) == filtered:
            parts["positive_source"] = source
        return self.tags.escape_artist_tags(filtered), parts

    def random_plan(self, payload, workflow_id):
        prefix = payload.get("raw_prefix", self.config["raw_prompt"]["default_prefix"])
        return RandomPlan(payload, prefix, self.prompt_negative(payload, workflow_id))

    def validate_queue_edit(self, kind, payload, changes):
        from .batches import check_workflow

        workflow_id = workflow_config_from_payload(payload, self.config)["id"]
        if changes.keys() & {"workflow_id", "loras"}:
            check_workflow(self.config, dict(payload, workflow_id=workflow_id, loras=payload.get("loras", [])))
        if kind == "random":
            self.random_plan(payload, workflow_id)

    def label_result(self, items, values):
        # Annotate an API copy only. Keep the graph, source cards and captured
        # gallery metadata unchanged, even for restored, partially edited cards.
        entry = {"metadata":{"tags":[dict(t) for t in items if isinstance(t,dict)]}, "selected_tags":values}
        self.tags.localize_gallery([entry])
        return entry.get("tooltip_zh", {})

    def random_prompt(self, payload, plan, workflow_id, index=0):
        selected = self.tags.random_tags(
            {group: payload.get(group+"_count", 0) for group in RANDOM_GROUPS},
            fixed_tags=plan.fixed,
            filters_by_group=payload.get("random_filters") or {},
            queries_by_group=payload.get("random_queries") or {},
            plan=plan,
        )
        source, summary = plan.compose(selected)
        final, parts = self.resolve_prompt(payload, source, workflow_id, random=True, negative=plan.negative)
        if plan.additive and payload.get("random_extra"):
            parts["extra_direction"] = ", ".join(x for x in (parts["extra_direction"],payload["random_extra"]) if x)
        if index == 0 and "random_preview_edit" in payload:
            if not plan.additive or not payload.get("random_plan_seed"):
                raise ValueError("缺少试搭编号，请重新试搭")
            selected, final, parts, summary = apply_preview_edit(
                payload["random_preview_edit"], selected, final, parts, summary)
        return selected, final, parts, summary

    def preview(self, payload):
        workflow_id = workflow_config_from_payload(payload, self.config).get("id")
        plan = self.random_plan(payload, workflow_id)
        selected, final, _, summary = self.random_prompt(payload, plan, workflow_id)
        return dict(ok=True, final_prompt=final, plan=summary, preview_edits=True,
                    tooltip_zh=self.label_result(selected, [final]))

    def manual_prompt(self, payload, workflow_id):
        selected = payload.get("tags", [])
        if payload.get("prompt_prepared") and payload.get("final_prompt"):
            positive = payload["final_prompt"]
            mode = payload.get("prompt_mode") or ("llm" if payload.get("use_llm") else "raw")
        elif payload.get("use_llm"):
            positive = self.llm.generate(selected, payload.get("extra_direction", ""))
            mode = "llm"
        else:
            positive = payload.get("final_prompt")
            if not isinstance(positive, str):
                positive = build_raw_prompt(payload.get("raw_prefix", self.config["raw_prompt"]["default_prefix"]),
                                            selected, payload.get("extra_direction", ""))
            mode = "raw"
        final, parts = self.resolve_prompt(payload, positive, workflow_id)
        return selected, final, parts, mode

    def prepare_prompt(self, payload):
        workflow_id = workflow_config_from_payload(payload, self.config).get("id")
        selected, final, parts, mode = self.manual_prompt(payload, workflow_id)
        return dict(ok=True, mode=mode, selected_tags=tag_values(selected),
                    final_prompt=final, prompt_parts=parts)

    def prepare_frame(self, payload, settings, plan=None, index=0):
        started=monotonic()
        if plan is None:
            selected, final, parts, mode = self.manual_prompt(payload, settings["workflow_id"])
            extra = {}
        else:
            selected, final, parts, summary = self.random_prompt(payload, plan, settings["workflow_id"], index)
            mode, extra = "raw", {"random_plan": summary}
        # Bind on every frame: a random seed must not be reused across a batch.
        graph, path, meta = self.workflow_service.write_prompt(final, controls=payload, **settings)
        return graph, dict(prepare_s=round(monotonic()-started,4),final_prompt=final, prompt_parts=parts, mode=mode, selected_tags=tag_values(selected),
                           tags=gallery_tags(selected), workflow_path=path, workflow=meta,
                           image_size=settings["image_size"], sampling=settings["sampling"], **extra)

    def finish(self, details, comfy, graph, index=None):
        timing=comfy.setdefault("timing",{})
        timing["prepare_s"]=details.pop("prepare_s",0)
        started=monotonic()
        label = f"random-{index:02d}" if "random_plan" in details else "selected"
        saved = self.generated_assets.save_run(**details, comfy_payload=comfy, workflow_graph=graph, label=label)
        timing["gallery_save_s"]=round(monotonic()-started,4)
        result = dict(details, ok=True, comfyui=comfy, saved=saved,
                      tooltip_zh=self.label_result(details["tags"], [*details["selected_tags"],details["final_prompt"]]),
                      metadata={"prompt_parts": details["prompt_parts"]})
        if index is not None:
            result["index"] = index
        return result

    def items(self, kind, payload, count, report=None):
        workflow_id = workflow_config_from_payload(payload, self.config).get("id")
        settings = dict(workflow_id=workflow_id,
                        image_size=image_size_from_payload(payload, self.config, workflow_id),
                        sampling=sampling_from_payload(payload, self.config, workflow_id))
        plan = self.random_plan(payload, workflow_id) if kind=="random" else None
        if plan is None and count>1 and payload.get("submit_to_comfyui"):
            yield from self.queued_manual(payload, settings, count, report)
            return
        for index in range(count):
            if report:
                report.control.check()
            graph, details = self.prepare_frame(payload, settings, plan, index)
            if report:
                report.control.check()
            comfy = {"submitted": False, "prompt_id": None, "images": []}
            if payload.get("submit_to_comfyui"):
                decision=policy(report,settings)
                if report and decision["rest_ms"]:
                    report.control.wake.wait(decision["rest_ms"]/1000)
                    report.control.check()
                comfy = self.comfyui.generate(graph, report) if report else self.comfyui.generate(graph)
            yield self.finish(details, comfy, graph, index+1 if plan is not None or count>1 else None)

    def queued_manual(self, payload, settings, count, report):
        # Bound outstanding tickets. Once a submission or collection is uncertain,
        # only drain already accepted work; never repeat a POST automatically.
        pending=deque()
        errors=[]
        sent=0
        while pending or (sent<count and not errors and not report.control.mode):
            decision=policy(report,settings)
            if not pending and decision["rest_ms"] and not report.control.mode:
                report.control.wake.wait(decision["rest_ms"]/1000)
            while (len(pending)<decision["window"] and sent<count and not errors
                   and not report.control.mode):
                try:
                    workflow,details=self.prepare_frame(payload,settings)
                    ticket=self.comfyui.submit(workflow,report)
                    sent+=1
                    pending.append((sent,ticket,details,workflow))
                    report("submitting",sent,count)
                except TaskCancelled:
                    break
                except Exception as exc:
                    errors.append(f"已确认入队 {sent}/{count} 次，第 {sent+1} 次提交失败：{exc}")
                    break
            if not pending:
                break
            index,ticket,details,workflow=pending.popleft()
            report("queued", index=index)
            try:
                result = self.finish(details, self.comfyui.collect(ticket, report), workflow, index)
            except TaskCancelled:
                continue  # Other tickets may have finished just before the stop.
            except Exception as exc:
                errors.append(f"第 {index} 次未能取回结果：{exc}")
                continue  # Later jobs are already queued and still need saving.
            yield result
        if errors:
            raise RuntimeError(" / ".join(errors[:3]))
