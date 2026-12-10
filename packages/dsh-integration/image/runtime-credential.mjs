import { createHash } from "node:crypto";
import { open } from "node:fs/promises";

const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;
const localToken = /^lwr1\.[A-Za-z0-9_-]{43}$/;
const fingerprint = value => createHash("sha256").update(value).digest("hex");
const unavailable = () => Error("Runtime credential unavailable");

/** Reads scoped device credentials per request and keeps the managed ledger tied to the verified instance. */
export function createRuntimeCredential(env = process.env, now = Date.now) {
  const origin = env.MOTHERSHIP_RESOURCE_ORIGIN;
  const file = env.MOTHERSHIP_RESOURCE_TOKEN_FILE;
  const local = file !== undefined;
  const cloudToken = env.MOTHERSHIP_RESOURCE_TOKEN;
  const instance = env.MOTHERSHIP_RESOURCE_INSTANCE_ID;
  const instanceId = local ? (instance && uuid.test(instance) ? instance : undefined) : cloudToken?.split(".")[0];
  const bindingKey = local ? instanceId : cloudToken;
  return {
    origin, local, instanceId,
    binding: bindingKey && fingerprint(JSON.stringify([origin, bindingKey])),
    async read() {
      if (!origin) throw unavailable();
      if (!local) {
        if (!cloudToken) throw unavailable();
        return { token: cloudToken, revision: undefined };
      }
      try {
        if (!file || !instanceId) throw unavailable();
        const url = new URL(origin);
        const internalHttp = url.protocol === "http:" && origin === env.MOTHERSHIP_CONSOLE_URL;
        if ((!internalHttp && url.protocol !== "https:") || url.origin !== origin) throw unavailable();
        const handle = await open(file, "r");
        const bytes = Buffer.alloc(4097);
        let length;
        try {
          if (!(await handle.stat()).isFile()) throw unavailable();
          length = (await handle.read(bytes)).bytesRead;
        } finally { await handle.close(); }
        if (length >= bytes.length) throw unavailable();
        const record = JSON.parse(bytes.toString("utf8", 0, length));
        if (record?.tokenType !== "Bearer" || record.instanceId !== instanceId || typeof record.accessToken !== "string" ||
            !localToken.test(record.accessToken) || typeof record.expiresAt !== "string" ||
            !(Date.parse(record.expiresAt) > now())) throw unavailable();
        return { token: record.accessToken, revision: fingerprint(record.accessToken) };
      } catch { throw unavailable(); }
    },
  };
}
