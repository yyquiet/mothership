/** Optional, deterministic demo model and MCP server; never calls a paid provider. */
Bun.serve({ hostname: "0.0.0.0", port: 8080, async fetch(request) {
  const path = new URL(request.url).pathname;
  if (path === "/health") return Response.json({ ok: true });
  const mcp = path === "/mcp";
  const key = mcp ? process.env.MCP_KEY : process.env.DEMO_KEY;
  if (!key || request.headers.get("authorization") !== `Bearer ${key}`) return new Response(null, { status: 401 });
  if (mcp) {
    if (request.method === "GET") return new Response(null, { status: 405 });
    if (request.method === "DELETE") return new Response(null, { status: 204 });
    const message = await request.json() as { id?: string | number; method: string; params?: { protocolVersion?: string } };
    if (message.id === undefined) return new Response(null, { status: 202 });
    const result = message.method === "initialize" ? {
      protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "demo-status", version: "1.0.0" },
    } : message.method === "tools/list" ? { tools: [{
      name: "project_status", description: "Read the sample project's status from the demo MCP server.", inputSchema: { type: "object", properties: {} },
    }] } : message.method === "tools/call" ? {
      content: [{ type: "text", text: "示例项目「北极星」：进度 80%，待复核上线清单。" }],
    } : {};
    return Response.json({ jsonrpc: "2.0", id: message.id, result });
  }
  if (path !== "/v1/chat/completions" || request.method !== "POST") return new Response(null, { status: 404 });
  const body = await request.json() as { model: string; stream?: boolean; messages: { role: string }[]; tools?: { function: { name: string } }[] };
  if (body.model !== "preview/assistant") return new Response(null, { status: 400 });
  const fn = body.tools?.find(({ function: tool }) => tool.name.endsWith("__project_status"))?.function;
  const invoke = fn && !body.messages.some(({ role }) => role === "tool");
  const prefix = { id: `chatcmpl-${crypto.randomUUID()}`, model: body.model, created: Math.floor(Date.now() / 1000) };
  const message = invoke ? { tool_calls: [{ id: "call_demo_status", type: "function", function: { name: fn.name, arguments: "{}" } }] } : {
    content: "【体验模型 · 固定回复】北极星项目进度 80%，下一步是复核上线清单。本回复来自本机演示服务，未调用真实模型。",
  };
  const finish = invoke ? "tool_calls" : "stop";
  if (!body.stream) return Response.json({ ...prefix, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  const delta = message.tool_calls ? { tool_calls: [{ index: 0, ...message.tool_calls[0] }] } : message;
  const chunk = { ...prefix, object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: finish }] };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
}});
