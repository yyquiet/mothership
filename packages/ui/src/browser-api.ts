import type { PageQuery } from "@mothership/api/client";
import type { ApiPage, ApiSuccess } from "@mothership/api/contracts";

/** Account-scoped transport shared by control-plane feature pages. */
export interface BrowserApi {
  /** Sends JSON or FormData and returns the unwrapped business result. */
  <T>(path: string, method?: string, data?: unknown, signal?: AbortSignal, headers?: HeadersInit): Promise<T>;
  /** Keep the validated trace for a non-paged platform JSON response, including partial failures. */
  receipt<T>(path: string, method?: string, data?: unknown, signal?: AbortSignal, headers?: HeadersInit): Promise<ApiSuccess<T>>;
  /** Encodes filters and page parameters on a path without a query string. */
  page<T>(path: string, query: PageQuery, signal?: AbortSignal): Promise<ApiPage<T>>;
  /** Preserves successful file and stream responses, throwing on HTTP errors. */
  raw(path: string, init?: RequestInit): Promise<Response>;
}
