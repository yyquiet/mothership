import { extensionLocationLimit, serviceParams } from "./error-params";
import { httpErrors, wireCodePattern } from "./contracts";
import { classify, isCreation, isDocumentWrite } from "./routes";

const requestId = { type: "string", format: "uuid" };
const error = { type: "object", required: ["error", "requestId"], properties: {
  requestId, error: { type: "object", required: ["code", "message"], properties: {
    code: { type: "string", pattern: wireCodePattern.source }, message: { type: "string" }, details: {
      type: "object", additionalProperties: false, properties: { binding: {}, location: {}, diagnostic: {}, params: {
        type: "object", description: "Public interpolation values allowed by the business code.",
        additionalProperties: false, properties: {
          ...Object.fromEntries(["limit", "maxBytes", "maxFiles", "timeoutSeconds", "count"]
            .map(name => [name, { type: "integer", minimum: name === "count" ? 0 : 1, maximum: Number.MAX_SAFE_INTEGER }])),
          ...Object.fromEntries(Object.entries(serviceParams)
            .map(([name, { maxLength, pattern }]) => [name, { type: "string", maxLength, pattern: pattern.source }])),
          upstreamStatus: { type: "integer", minimum: 400, maximum: 599 },
          location: { type: "string", maxLength: extensionLocationLimit },
          reason: { type: "string", pattern: wireCodePattern.source },
        },
      } },
    }
  } }
} };
const pagination = { type: "object", required: ["page", "pageSize", "total"], properties: {
  page: { type: "integer", minimum: 1 }, pageSize: { type: "integer", minimum: 1, maximum: 100 },
  total: { type: "integer", minimum: 0 }
} };
const binary = { "application/octet-stream": { schema: { type: "string", format: "binary" } } };
const headers = { "X-Request-Id": { schema: requestId } };

/** Describe the wire representation separately from Elysia's domain return validation. */
export function responseDocumentation(method: string, path: string) {
  const protocol = classify(path, method);
  if (protocol === "native") return;
  const schema = protocol === "page"
    ? { type: "object", required: ["data", "pagination", "requestId"], properties: {
        requestId, data: { type: "array", items: {} }, pagination } }
    : { type: "object", required: ["data", "requestId"], properties: { requestId, data: {} } };
  const json = { "application/json": { schema } };
  const content = protocol === "binary" && path.includes("/app-exports/")
    ? { "application/gzip": binary["application/octet-stream"] }
    : protocol === "stream" ? { "text/event-stream": { schema: { type: "string" } } }
    : protocol === "binary" ? binary : protocol === "mixed" ? { ...json, ...binary } : json;
  const responses: Record<number, unknown> = {};
  const successful = { description: "Success", headers, content };
  responses[isCreation(method, path) ? 201 : 200] = successful;
  if (method === "POST" && /\/(local|pairings|challenges)$/.test(path)) responses[201] = successful;
  if (isDocumentWrite(method, path) || (method !== "GET" && /\/(sandboxes|restart|dsh-update)(\/|$)/.test(path)))
    responses[202] = { ...successful, description: "Accepted" };
  for (const status of Object.keys(httpErrors).map(Number))
    responses[status] = { description: "API error", headers, content: { "application/json": { schema: error } } };
  if (path.includes("/app-exports/")) responses[410] = responses[404];
  return responses;
}
