import { wireCodePattern } from "./contracts";
import type { ApiFailure, ApiPage, ApiSuccess, Pagination } from "./contracts";

/** A server-declared failure. Account recovery relies on the status and stable error code. */
export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string, readonly requestId?: string, readonly details?: ApiFailure["error"]["details"]) {
    super(message);
  }
}

/** An invalid response must not trigger business recovery or expose the raw response. */
export class ApiProtocolError extends Error {
  constructor(readonly status: number) {
    super(`接口响应格式错误 (${status})`);
  }
}

/** Page numbers start at one. Filters are encoded separately from pagination. */
export type PageQuery = Pick<Pagination, "page"> & { pageSize?: number; filters?: Record<string, string> };

/** Encodes a paged GET query with the control-plane default size. */
export function pageQuery({ page, pageSize = 20, filters }: PageQuery): URLSearchParams {
  return new URLSearchParams({ ...filters, page: String(page), pageSize: String(pageSize) });
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

async function envelope(response: Response): Promise<ApiSuccess<unknown> & { pagination?: unknown }> {
  if (!/^application\/json(?:;|$)/i.test(response.headers.get("Content-Type") ?? "")) throw new ApiProtocolError(response.status);
  // Keep network and cancellation failures distinct from malformed JSON.
  const text = await response.text();
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw new ApiProtocolError(response.status); }
  const trace = response.headers.get("X-Request-Id");
  if (!record(body) || typeof body.requestId !== "string" || !body.requestId.trim() || (trace !== null && trace !== body.requestId)) {
    throw new ApiProtocolError(response.status);
  }
  if (!response.ok) {
    const error = body.error;
    if (response.status < 400 || "data" in body || "pagination" in body || !record(error) ||
        typeof error.code !== "string" || !wireCodePattern.test(error.code) ||
        typeof error.message !== "string" || !error.message.trim()) throw new ApiProtocolError(response.status);
    throw new ApiError(response.status, error.message, error.code, body.requestId, error.details);
  }
  if (![200, 201, 202].includes(response.status) || !("data" in body) || "error" in body) throw new ApiProtocolError(response.status);
  return { data: body.data, requestId: body.requestId, ...("pagination" in body ? { pagination: body.pagination } : {}) };
}

/** Returns file bytes or a stream untouched, decoding only pre-transfer failures. */
export async function readApiRaw(response: Response): Promise<Response> {
  if (!response.ok) await envelope(response);
  return response;
}

/** Unwraps an ordinary JSON response. Domain-specific data validation belongs to its caller. */
export async function readApiData<T>(response: Response): Promise<T> {
  return (await readApiReceipt<T>(response)).data;
}

/** Keep the submission trace alongside partial failures without touching domain operation IDs. */
export async function readApiReceipt<T>(response: Response): Promise<ApiSuccess<T>> {
  const body = await envelope(response);
  if ("pagination" in body) throw new ApiProtocolError(response.status);
  return { data: body.data as T, requestId: body.requestId };
}

/** Requires both an array and valid page metadata, even when a page is empty. */
export async function readApiPage<T>(response: Response): Promise<ApiPage<T>> {
  const body = await envelope(response);
  const meta = body.pagination;
  if (response.status !== 200 || !Array.isArray(body.data) || !record(meta) ||
      typeof meta.page !== "number" || !Number.isSafeInteger(meta.page) || meta.page < 1 ||
      typeof meta.pageSize !== "number" || !Number.isSafeInteger(meta.pageSize) || meta.pageSize < 1 || meta.pageSize > 100 ||
      typeof meta.total !== "number" || !Number.isSafeInteger(meta.total) || meta.total < 0 ||
      body.data.length > meta.pageSize || body.data.length > meta.total) throw new ApiProtocolError(response.status);
  return body as ApiPage<T>;
}

/** Uses browser randomness even where HTTP disables Crypto.randomUUID. */
export function newRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}
