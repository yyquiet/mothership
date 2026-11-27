"""Exercise the deployed callback inside the pinned LiteLLM virtual environment."""

import asyncio
import copy
import json
import sys
import types

import httpx
import litellm
import yaml
from litellm.integrations.custom_logger import CustomLogger
from litellm.llms.custom_httpx.http_handler import AsyncHTTPHandler
from litellm.proxy.types_utils.utils import get_instance_fn
from litellm.types.utils import CallTypes
from openai import AsyncOpenAI


bundle = json.load(sys.stdin)
module = types.ModuleType("litellm_compat")
exec(compile(bundle["source"], "/app/litellm_compat.py", "exec"), module.__dict__)
sys.modules[module.__name__] = module
config = yaml.safe_load(bundle["config"])
litellm.callbacks = [get_instance_fn(name) for name in config["litellm_settings"].get("callbacks", [])]
litellm.telemetry = False
litellm.suppress_debug_info = True
callback = getattr(module, "deepseek_anthropic_compat", CustomLogger())
FUNCTION = {"type": "function", "function": {"name": "lookup", "description": "Look up a fixture",
    "parameters": {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]}}}
NATIVE = {"type": "custom", "name": "lookup", "input_schema": {"type": "object", "properties": {}}}
BASE = {"api_base": "https://api.deepseek.com/anthropic/v1/messages", "model": "anthropic/fixture-model", "tools": [FUNCTION]}


async def module_checks():
    """Check exact routing, immutable inputs, and refusal of ambiguous tool layouts."""
    checks = 0

    async def apply(overrides=None, *, expected=None, call_type=CallTypes.acompletion):
        nonlocal checks
        request = copy.deepcopy({**BASE, **(overrides or {})})
        before = copy.deepcopy(request)
        result = await callback.async_pre_call_deployment_hook(request, call_type)
        assert request == before, "callback mutated the original request"
        if expected is None:
            assert result is None, f"unexpected adaptation: {overrides}"
        else:
            assert result is not request
            assert result["tools"] is request["tools"], "callback copied/replaced caller tools"
            assert result["additional_drop_params"] == expected, (overrides, result)
            for key in request.keys() - {"additional_drop_params"}:
                assert result[key] == request[key]
        checks += 1

    await apply(expected=["tools[0].type"])
    await apply({"tools": [FUNCTION, NATIVE]}, expected=["tools[0].type", "tools[1].type"])
    await apply({"additional_drop_params": ["temperature", "tools[0].type"]},
        expected=["temperature", "tools[0].type"])
    await apply({"additional_drop_params": None}, expected=["tools[0].type"])
    await apply({"custom_llm_provider": "anthropic", "model": "opaque-upstream-id"}, expected=["tools[0].type"])
    for path in ["/anthropic", "/anthropic/", "/anthropic/v1", "/anthropic/v1/messages/"]:
        await apply({"api_base": f"https://api.deepseek.com{path}"}, expected=["tools[0].type"])
    for url in [
        "https://api.deepseek.com.invalid/anthropic/v1/messages",
        "https://api.deepseek.com@evil.invalid/anthropic/v1/messages",
        "https://user@api.deepseek.com/anthropic/v1/messages",
        "https://api.anthropic.com/v1/messages", "https://api.deepseek.com/v1",
        "https://api.deepseek.com/anthropic-other/v1/messages",
        "https://api.deepseek.com/anthropic/v1/messages?override=1",
        "https://api.deepseek.com/anthropic/v1/messages#fragment",
        "//api.deepseek.com/anthropic/v1/messages", "not a URL",
    ]:
        await apply({"api_base": url})
    await apply({"custom_llm_provider": "openai"})
    await apply({"model": "deepseek-chat"})
    await apply(call_type=CallTypes.aembedding)
    for tools in [[], None, [FUNCTION, {"type": "mcp", "server_label": "remote", "server_url": "https://remote.invalid/mcp"}],
        [{"type": "url", "name": "remote", "url": "https://remote.invalid/mcp"}, FUNCTION],
        [{"type": "namespace", "name": "group", "tools": [FUNCTION]}, FUNCTION],
        [FUNCTION, {"type": "web_search_20250305", "name": "web_search"}],
        [FUNCTION, {"type": "function", "function": None}], [FUNCTION, None]]:
        await apply({"tools": tools})
    await apply({"additional_drop_params": "tools[*].type"})
    await apply({"tools": [{"name": "lookup", "input_schema": {"type": "object", "properties": {}}}]})
    return checks


async def sdk_checks():
    """Capture real SDK requests without DNS, network access, or a paid credential."""
    captured = []

    async def upstream(request):
        payload = json.loads(request.content)
        captured.append((str(request.url), payload))
        if request.url.path.endswith("/messages"):
            body = {"id": "msg-fixture", "type": "message", "role": "assistant", "model": "fixture-model",
                "content": [{"type": "text", "text": "OK"}], "stop_reason": "end_turn", "stop_sequence": None,
                "usage": {"input_tokens": 3, "output_tokens": 1}}
            if payload.get("stream"):
                events = [
                    ("message_start", {"message": {**body, "content": [], "stop_reason": None}}),
                    ("content_block_start", {"index": 0, "content_block": {"type": "text", "text": ""}}),
                    ("content_block_delta", {"index": 0, "delta": {"type": "text_delta", "text": "OK"}}),
                    ("content_block_stop", {"index": 0}),
                    ("message_delta", {"delta": {"stop_reason": "end_turn", "stop_sequence": None}, "usage": {"output_tokens": 1}}),
                    ("message_stop", {}),
                ]
                content = "".join(f"event: {name}\ndata: {json.dumps({'type': name, **data})}\n\n" for name, data in events)
                return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, content=content)
            return httpx.Response(200, json=body)
        return httpx.Response(200, json={"id": "chat-fixture", "object": "chat.completion", "created": 1,
            "model": "fixture-model", "choices": [{"index": 0, "message": {"role": "assistant", "content": "OK"}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 3, "completion_tokens": 1, "total_tokens": 4}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
        handler = AsyncHTTPHandler()
        await handler.client.aclose()
        handler.client = client

        async def run(base, *, protocol="anthropic", tools=None, stream=False):
            request = {"model": f"{protocol}/fixture-model", "api_base": base, "api_key": "fixture-not-a-paid-key",
                "messages": [{"role": "user", "content": "fixture"}], "tools": copy.deepcopy(tools or [FUNCTION]),
                "max_tokens": 8, "stream": stream, "num_retries": 0}
            if protocol == "anthropic":
                request["client"] = handler
            else:
                request["client"] = AsyncOpenAI(api_key="fixture-not-a-paid-key", base_url=base, http_client=client)
            response = await litellm.acompletion(**request)
            if stream:
                chunks = [chunk async for chunk in response]
                assert "".join(chunk.choices[0].delta.content or "" for chunk in chunks if chunk.choices) == "OK"
            else:
                assert response.choices[0].message.content == "OK"
            return captured[-1][1]

        for stream in (False, True):
            payload = await run(BASE["api_base"], stream=stream)
            assert "type" not in payload["tools"][0], f"DeepSeek client tool still has a type: {payload['tools']}"
            assert payload["tools"][0]["input_schema"]["type"] == "object"
        payload = await run("https://api.deepseek.com/v1", protocol="openai")
        assert payload["tools"][0]["type"] == "function", "OpenAI requires type=function"
        for base in ["https://api.anthropic.com/v1/messages", "https://api.deepseek.com.invalid/anthropic/v1/messages"]:
            payload = await run(base)
            assert payload["tools"][0]["type"] == "custom", "other Anthropic upstream was changed"
        payload = await run(BASE["api_base"], tools=[FUNCTION, {"type": "web_search_20250305", "name": "web_search"}])
        assert [tool["type"] for tool in payload["tools"]] == ["custom", "web_search_20250305"]
        payload = await run(BASE["api_base"], tools=[{"type": "mcp", "server_label": "remote",
            "server_url": "https://remote.invalid/mcp"}, FUNCTION])
        assert payload["tools"][0]["type"] == "custom"
        assert payload["mcp_servers"][0]["type"] == "url"
    return len(captured)


async def main():
    """Verify deployed registration before the callback's direct boundary assertions."""
    sdk_requests = await sdk_checks()
    checks = await module_checks()
    print(json.dumps({"sdk_requests": sdk_requests, "module_checks": checks}))


asyncio.run(main())
