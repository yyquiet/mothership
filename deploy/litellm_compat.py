"""Deployment compatibility callbacks for the pinned LiteLLM 1.93.0 gateway."""

from typing import Any
from urllib.parse import urlsplit

from litellm.integrations.custom_logger import CustomLogger
from litellm.types.utils import CallTypes


def _is_deepseek_anthropic(kwargs: dict[str, Any]) -> bool:
    """Match the selected provider route, never the public model alias."""
    provider = kwargs.get("custom_llm_provider")
    if provider is None:
        # The deployment hook still has the server-configured protocol prefix.
        model = kwargs.get("model")
        if not isinstance(model, str) or not model.startswith("anthropic/"):
            return False
    elif provider != "anthropic":
        return False

    api_base = kwargs.get("api_base")
    if not isinstance(api_base, str):
        return False
    try:
        url = urlsplit(api_base)
        return (
            url.scheme in ("http", "https")
            and url.hostname == "api.deepseek.com"
            and url.username is None
            and url.password is None
            and not url.query
            and not url.fragment
            and url.path.rstrip("/") in ("/anthropic", "/anthropic/v1", "/anthropic/v1/messages")
        )
    except ValueError:
        return False


def _client_tool_type_paths(tools: Any) -> list[str]:
    """Return stable output indices only for ordinary client-tool lists."""
    if not isinstance(tools, list) or not tools:
        return []
    paths = []
    for index, tool in enumerate(tools):
        if not isinstance(tool, dict):
            return []
        tool_type = tool.get("type")
        if "input_schema" in tool:
            if (
                tool_type not in (None, "custom")
                or "function" in tool
                or not isinstance(tool.get("input_schema"), dict)
                or not isinstance(tool.get("name"), str)
            ):
                return []
            if tool_type == "custom":
                paths.append(f"tools[{index}].type")
        elif (
            tool_type in ("function", "custom")
            and isinstance(tool.get("function"), dict)
            and isinstance(tool["function"].get("name"), str)
        ):
            paths.append(f"tools[{index}].type")
        else:
            # MCP is removed from tools; namespaces expand. Keep all unfamiliar
            # layouts untouched rather than dropping a server tool's type.
            return []
    return paths


class DeepSeekAnthropicCompatibility(CustomLogger):
    """Omit unsupported client-tool types only on DeepSeek's Anthropic route."""

    async def async_pre_call_deployment_hook(
        self, kwargs: dict[str, Any], call_type: CallTypes | None
    ) -> dict[str, Any] | None:
        """Add post-conversion drop paths without changing caller-owned data."""
        if call_type not in (CallTypes.acompletion, CallTypes.completion) or not _is_deepseek_anthropic(kwargs):
            return None
        paths = _client_tool_type_paths(kwargs.get("tools"))
        if not paths:
            return None
        existing = kwargs.get("additional_drop_params")
        if existing is not None and (not isinstance(existing, list) or not all(isinstance(path, str) for path in existing)):
            return None
        drops = list(existing or [])
        for path in paths:
            if path not in drops:
                drops.append(path)
        # LiteLLM 1.93.0 applies these paths after its function -> custom mapping.
        # A global tools[*].type drop would also remove OpenAI's required type.
        return {**kwargs, "additional_drop_params": drops}


deepseek_anthropic_compat = DeepSeekAnthropicCompatibility()
