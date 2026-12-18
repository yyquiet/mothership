import { RequestError } from "../services/request-error";
export interface PoolInput {
  id: string;
  name: string;
  tags?: string[];
  scheduling_mode?: string;
  default_lease_seconds?: number;
  max_lease_seconds?: number;
  status?: string;
}

export interface ServerInput {
  id: string;
  pool_id: string;
  name: string;
  base_url?: string;
  workspace_root: string;
  api_key: string;
  max_sandboxes?: number;
  cpu_capacity?: number;
  memory_capacity_mb?: number;
  disk_capacity_gb?: number;
  gpu_capacity?: number;
  status?: string;
  transport_mode?: "direct" | "tunnel";
}

export function bodyOf<T>(body: unknown): T {
  if (!body || typeof body !== "object") throw new RequestError("request body must be an object", "INVALID_BODY");
  return body as T;
}

export function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) throw new RequestError(`${field} is required`, "REQUIRED_FIELD");
  return value;
}

export function requirePositiveInteger(value: unknown, field: string): number {
  if (!Number.isInteger(value) || (value as number) <= 0)
    throw new RequestError(`${field} must be a positive integer`, "REQUIRED_FIELD");
  return value as number;
}
