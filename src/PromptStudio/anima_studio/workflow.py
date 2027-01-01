import json
import os
import tempfile
from .local_controls import bind_loras, normalize_setting, parse_seed
from .config import workflow_option_by_id, workflow_option_payload, project_path


def workflow_components(graph):
    """Only display inert settings. Never load executable nodes from a gallery item."""
    fields = {"UNETLoader": ("unet_name", "weight_dtype"), "CLIPLoader": ("clip_name", "type"),
              "VAELoader": ("vae_name",), "KSampler": ("sampler_name", "scheduler", "denoise")}
    return {key: node["inputs"][key] for node in graph.values()
            for key in fields.get(node.get("class_type"), ()) if key in node.get("inputs", {})}


def workflow_negative(graph):
    inputs = [node["inputs"].get("negative") for node in graph.values() if node.get("class_type") == "KSampler"]
    if len(inputs) == 1 and isinstance(inputs[0], list) and inputs[0]:
        encoder = graph.get(str(inputs[0][0]), {})
        if encoder.get("class_type") == "CLIPTextEncode":
            return encoder["inputs"].get("text")


class WorkflowService:
    """Bind a single frame to a fresh graph from the configured template."""

    def __init__(self, config, log):
        self.config, self.log = config, log

    def write_prompt(self, final_prompt, image_size=None, sampling=None, workflow_id=None, controls=None):
        controls = controls or {}
        workflow_config = workflow_option_by_id(self.config, workflow_id)
        source_path = project_path(workflow_config.get("source") or "workflows/Anima8.json")
        output_path = project_path(workflow_config.get("output") or "workflows/Anima8.generated.json")
        if source_path.resolve() == output_path.resolve():
            raise ValueError("生成文件与工作流模板必须使用不同的路径。")
        workflow = json.loads(source_path.read_bytes())
        bindings = workflow_config.get("input_bindings") or {}
        positive = bindings.get("prompt")
        if not positive:
            field = workflow_config.get("prompt_input_name", "text")
            positive = workflow_binding(self._detect_prompt_node(workflow), field)
        prompt_node_id, _ = self._set_bound_input(workflow, "prompt", positive, final_prompt)

        # Optional per-run text only. Do not edit the source workflow or its defaults.
        if "negative_prompt" in controls:
            negative = controls["negative_prompt"]
            inputs = [n["inputs"].get("negative") for n in workflow.values()
                      if n.get("class_type") == "KSampler"]
            if (not isinstance(negative, str) or len(inputs) != 1 or
                    not isinstance(inputs[0], list) or not inputs[0]):
                raise ValueError("本工作流不支持单独指定负面提示词。")
            negative_id = str(inputs[0][0])
            if negative_id == str(prompt_node_id) or workflow.get(negative_id, {}).get("class_type") != "CLIPTextEncode":
                raise ValueError("负面提示词需要独立的 CLIPTextEncode 节点。")
            self._set_input(workflow, negative_id, "text", negative)

        size = self._resolve_image_size(workflow, image_size, workflow_config)
        parameters = self._resolve_sampling(workflow, sampling, workflow_config)
        for name, value in size.items():
            self._set_bound_input(workflow, name, bindings.get(name), value)
        for name, value in (parameters or {}).items():
            self._set_bound_input(workflow, name, bindings.get(name), value, required=False)

        seed = None
        if bindings.get("seed"):
            seed = parse_seed(controls.get("seed"))
            self._set_bound_input(workflow, "seed", bindings["seed"], seed)

        adapters = bind_loras(workflow, workflow_config["id"], controls.get("loras"))
        output_path.parent.mkdir(exist_ok=True, parents=True)
        with tempfile.NamedTemporaryFile("w", dir=output_path.parent, encoding="utf-8", delete=False) as handle:
            handle.write(json.dumps(workflow, ensure_ascii=False, indent=2))
        os.replace(handle.name, output_path)

        self.log.info("Workflow written.", workflow_id=workflow_config.get("id"),
                      workflow_label=workflow_config.get("label"), prompt_node_id=str(prompt_node_id),
                      image_size=size, sampling=parameters, seed=seed,
                      source=str(source_path), output=str(output_path))
        meta = workflow_option_payload(workflow_config)
        meta.update(seed=str(seed), loras=adapters, components=workflow_components(workflow),
                    seed_locked=controls.get("seed") not in (None, "", "random"),
                    negative_custom="negative_prompt" in controls, count=controls.get("count", 1))
        negative_text = workflow_negative(workflow)
        if isinstance(negative_text, str):
            meta["negative_prompt"] = negative_text
        return workflow, os.path.relpath(output_path, project_path(".")), meta

    def _set_bound_input(self, workflow, logical_name, binding, value, required=True):
        if binding:
            address = parse_workflow_input_binding(binding, logical_name)
            self._set_input(workflow, *address, value)
            return address
        if required:
            raise ValueError(f"工作流缺少 {logical_name} 的输入绑定。")
        return None, None

    def _get_bound_input(self, workflow, logical_name, workflow_config):
        location = (workflow_config.get("input_bindings") or {}).get(logical_name)
        if location:
            key, field = parse_workflow_input_binding(location, logical_name)
            node = workflow.get(key) or {}
            return (node.get("inputs") or {}).get(field)
        return None

    def _set_input(self, workflow, node_id, input_name, value):
        node = workflow.get(str(node_id))
        if not isinstance(node, dict):
            raise ValueError(f"工作流内找不到节点 {node_id}，请检查绑定设置。")
        fields = node.get("inputs")
        if not isinstance(fields, dict) or input_name not in fields:
            raise ValueError(f"节点 {node_id} 缺少输入 {input_name}。")
        fields[input_name] = value

    @staticmethod
    def _detect_prompt_node(workflow):
        for key, node in workflow.items():
            if "text" not in node.get("inputs", {}):
                continue
            label = str((node.get("_meta") or {}).get("title", "")).casefold()
            if "negative" not in label and "prompt" in label:
                return key
        raise ValueError("未找到正面提示词节点，请设置工作流的 prompt 绑定。")

    @staticmethod
    def _detect_size_node(workflow):
        for key, node in workflow.items():
            if {"width", "height"}.issubset(node.get("inputs", {})):
                return key
        raise ValueError("未找到工作流的图像尺寸节点，请设置宽高绑定。")

    def _parameter(self, name, supplied, workflow, workflow_config):
        # A zero CFG is an explicit setting. Only None falls through.
        value = (supplied or {}).get(name)
        if value is None:
            value = (workflow_config.get("defaults") or {}).get(name)
        if value is None and name in {"width", "height"}:
            value = workflow_config.get("default_" + name)
        if value is None:
            value = self._get_bound_input(workflow, name, workflow_config)
        return value

    def _resolve_image_size(self, workflow, image_size, workflow_config):
        size = {k: self._parameter(k, image_size, workflow, workflow_config)
                for k in ("width", "height")}
        if None in size.values():
            source = workflow[self._detect_size_node(workflow)]["inputs"]
            for key in size:
                if size[key] is None:
                    size[key] = source[key]
        return {k: normalize_dimension(value, k) for k, value in size.items()}

    def _resolve_sampling(self, workflow, sampling, workflow_config):
        steps = self._parameter("steps", sampling, workflow, workflow_config)
        cfg = self._parameter("cfg", sampling, workflow, workflow_config)
        if (steps, cfg) == (None, None):
            return None
        return dict(steps=normalize_steps(steps), cfg=normalize_cfg(cfg))


def normalize_dimension(value, name):
    return normalize_setting(f"image_{name}", value)


def normalize_steps(value):
    return normalize_setting("steps", value)


def normalize_cfg(value):
    return normalize_setting("cfg", value)


def parse_workflow_input_binding(binding, logical_name):
    node, _, remainder = str(binding or "").partition(".")
    section, _, field = remainder.partition(".")
    if not node or section not in {"input", "inputs"} or not field or "." in field:
        raise ValueError(f"请将工作流绑定 {logical_name} 写为 节点编号.inputs.输入名称。")
    return node, field


def workflow_binding(node_id, input_name):
    return ".".join((str(node_id), "inputs", str(input_name)))
