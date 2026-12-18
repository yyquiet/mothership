import { LocalError } from "./errors";

/** The proxy stays byte-transparent. Never echo native status messages, env or registry credentials in details. */
export function nativeDetails(value: unknown) {
  if (!value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string")
    throw new LocalError("INVALID_RESPONSE");
  const item = value as {
    id: string;
    createdAt?: unknown;
    expiresAt?: unknown;
    status?: { state?: unknown };
    resourceLimits?: Record<string, unknown>;
  };
  const limits = Object.fromEntries(
    Object.entries(item.resourceLimits ?? {}).filter(
      ([key, value]) =>
        ["cpu", "memory", "gpu", "disk"].includes(key) &&
        (typeof value === "number" || (typeof value === "string" && /^[\d.]+[a-zA-Z]*$/.test(value))),
    ),
  );
  return {
    id: item.id,
    createdAt: typeof item.createdAt === "string" ? item.createdAt : undefined,
    expiresAt: typeof item.expiresAt === "string" ? item.expiresAt : undefined,
    status: { state: typeof item.status?.state === "string" ? item.status.state : undefined },
    resourceLimits: limits,
  };
}
