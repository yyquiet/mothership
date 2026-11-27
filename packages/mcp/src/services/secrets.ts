import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { PublicationError } from "@mothership/publications";
import type { McpConfig } from "../definition";

/** Uses an independent authenticated key and binds the ciphertext to its immutable configuration reference. */
export function mcpSecrets(secret: string) {
  if (!secret) throw new Error("MCP encryption secret is required");
  const key = createHash("sha256").update("mothership.mcp.v1\0" + secret).digest();
  const aad = (id: string) => Buffer.from("mcp-config\0" + id);
  return {
    seal(id: string, config: McpConfig) {
      const nonce = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(aad(id));
      const data = Buffer.concat([cipher.update(JSON.stringify(config)), cipher.final()]);
      return ["v1", nonce, cipher.getAuthTag(), data].map(part => typeof part === "string" ? part : part.toString("base64url")).join(".");
    },
    open(id: string, ciphertext: string): McpConfig {
      try {
        const [version, nonce, tag, data] = ciphertext.split(".");
        if (version !== "v1" || !nonce || !tag || !data) throw new Error();
        const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64url"));
        decipher.setAAD(aad(id));
        decipher.setAuthTag(Buffer.from(tag, "base64url"));
        return JSON.parse(Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8"));
      } catch {
        throw new PublicationError(503, "MCP configuration could not be decrypted");
      }
    },
  };
}
