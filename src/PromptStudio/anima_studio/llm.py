"""Optional prompt expansion through a configured chat endpoint."""

import requests

from . import prompting
from .config import project_path


class LLMClient:
    def __init__(self, config, log):
        self.config, self.log = config, log

    def generate(self, tags, extra_direction):
        settings = self.config.get("llm") or {}
        endpoint, model, token = (str(settings.get(key) or "").strip()
                                  for key in ("base_url", "model", "api_key"))
        endpoint = endpoint.rstrip("/")
        if not all((endpoint, token, model)):
            raise ValueError("请在 config.json 中配置 llm.base_url、llm.model 和 llm.api_key")
        route = "/chat/completions"
        if not endpoint.endswith(route):
            endpoint += route

        guide = project_path("prompt.txt").read_text(encoding="utf-8-sig")
        request = prompting.build_llm_user_message(tags, extra_direction)
        messages = [dict(role="system", content=guide), dict(role="user", content=request)]
        self.log.info("正在生成英文提示词", model=model)
        response = requests.post(
            endpoint,
            headers={"Content-Type": "application/json", "Authorization": "Bearer " + token},
            timeout=int(settings.get("timeout_seconds") or 60),
            json=dict(messages=messages, temperature=0.7, model=model),
        )
        response.raise_for_status()
        try:
            first = response.json()["choices"][0]
            text = first["message"]["content"]
        except (ValueError, KeyError, TypeError, IndexError) as exc:
            raise ValueError("无法读取语言模型返回的提示词") from exc
        prompt = prompting.clean_llm_output(text) if isinstance(text, str) else ""
        if not prompt:
            raise ValueError("语言模型返回了空提示词")
        self.log.info("英文提示词已生成", model=model)
        return prompt
