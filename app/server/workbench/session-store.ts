import { RedisClient } from "bun";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import type { Ticket, RelayStore } from "./sessions";

// Keep the existing session limit across restarts. A read never slides the absolute expiry.
const reserve = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
redis.call('SET', KEYS[2], ARGV[3], 'PXAT', ARGV[4])
redis.call('ZADD', KEYS[1], ARGV[4], KEYS[2])
redis.call('PEXPIREAT', KEYS[1], tonumber(ARGV[4]) + 60000)
return 1`;

/** Only established browser sessions survive a deployment. Bind ciphertext to the exact cookie and host. */
export function redisSessionStore(url: string, secret: string, workbenchCookie: (header: string) => Promise<string>): RelayStore {
  const key = createHmac("sha256", secret).update("mothership/workbench/relay/v1").digest();
  const prefix = "ms:wb:{" + createHash("sha256").update(key).digest("hex").slice(0, 32) + "}:";
  const name = (token: string) => prefix + createHash("sha256").update(token).digest("hex");
  let connection: { client: RedisClient; ready: Promise<void> } | undefined;
  function close() {
    const current = connection;
    connection = undefined;
    current?.client.close();
  }
  async function run<T>(operation: (client: RedisClient) => Promise<T>) {
    if (!connection) {
      const client = new RedisClient(url, { autoReconnect: false, connectionTimeout: 1500 });
      connection = { client, ready: client.connect() };
      client.onclose = () => { if (connection?.client === client) connection = undefined; };
    }
    const current = connection;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Bound stalled replies as well as connection setup, within the browser's 5s recovery probe.
      return await Promise.race([
        current.ready.then(() => operation(current.client)),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error("Redis timeout")), 2500); }),
      ]);
    } catch {
      if (connection === current) close();
      throw Error("Workbench session storage unavailable");
    } finally { clearTimeout(timer); }
  }
  return {
    close,
    async save(token, host, session, capacity) {
      const identityCookie = await workbenchCookie(session.identityCookie);
      const id = name(token);
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(id + ":" + host));
      const value = Buffer.concat([iv, cipher.update(JSON.stringify({ ...session, identityCookie })), cipher.final(), cipher.getAuthTag()]).toString("base64");
      const result = await run(client => client.send("EVAL", [reserve, "2", prefix + "active", id,
        String(Date.now()), String(capacity), value, String(session.expires)]));
      return result === 1;
    },
    async load(token, host) {
      const id = name(token);
      const value = await run(client => client.get(id));
      if (!value) return null;
      try {
        const data = Buffer.from(value, "base64");
        const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
        decipher.setAAD(Buffer.from(id + ":" + host));
        decipher.setAuthTag(data.subarray(-16));
        const session: Ticket = JSON.parse(Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString());
        if (!Number.isSafeInteger(session.expires) || typeof session.identityCookie !== "string" ||
          typeof session.userId !== "string" || typeof session.organizationId !== "string" || typeof session.workspaceId !== "string") return null;
        return session;
      } catch { return null; }
    },
  };
}
