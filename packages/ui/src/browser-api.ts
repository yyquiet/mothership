/** Account-scoped JSON and binary transport shared by control-plane feature pages. */
export interface BrowserApi {
  <T>(path: string, method?: string, data?: unknown, signal?: AbortSignal): Promise<T>;
  raw(path: string, init?: RequestInit): Promise<Response>;
}
