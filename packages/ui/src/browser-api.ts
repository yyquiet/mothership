import type { PageQuery } from "@mothership/api/client";
import type { ApiPage } from "@mothership/api/contracts";

/** Account-scoped transport shared by control-plane feature pages. */
export interface BrowserApi {
  /** Sends JSON or FormData and returns the unwrapped business result. */
  <T>(path: string, method?: string, data?: unknown, signal?: AbortSignal, headers?: HeadersInit): Promise<T>;
  /** Encodes filters and page parameters on a path without a query string. */
  page<T>(path: string, query: PageQuery, signal?: AbortSignal): Promise<ApiPage<T>>;
  /** Preserves successful file and stream responses, throwing on HTTP errors. */
  raw(path: string, init?: RequestInit): Promise<Response>;
}
