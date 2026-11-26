import type { NewOpenSandboxServer } from "../db/schema";

/** Fences directed node operations against transport, credential and storage-root changes. */
export function nodeConfigurationEtag(server: NewOpenSandboxServer): string {
  const configuration = [
    server.id,
    server.poolId,
    server.baseUrl,
    server.workspaceRoot,
    server.transportMode,
    server.routeHost,
    server.apiKeyCiphertext,
  ];
  return `"${new Bun.CryptoHasher("sha256").update(JSON.stringify(configuration)).digest("hex")}"`;
}
