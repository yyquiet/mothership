/** Models the final gateway response, including a fresh transport ID independent of command IDs. */
export function workbenchReply(data, init) {
  const requestId = crypto.randomUUID();
  const headers = new Headers(init?.headers);
  headers.set("X-Request-Id", requestId);
  return Response.json({ data, requestId }, { ...init, headers });
}
