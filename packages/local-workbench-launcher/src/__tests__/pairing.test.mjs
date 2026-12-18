import { test, expect } from "bun:test";
import { createHash, createPublicKey, verify } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pair, readIdentity, resumeIdentity, instancePath } from "../instance/identity.mjs";

const success = (data, init) => Response.json({ data, requestId: crypto.randomUUID() }, init);
const notFound = () => Response.json({
  requestId: crypto.randomUUID(), error: { code: "REDEMPTION_NOT_FOUND", message: "Receipt not found" },
}, { status: 404 });

test("recovers a committed redemption using the original private key without storing the pairing code", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mothership-launcher-pair-"));
  try {
    const platform = "https://platform.example";
    const workbench = "59091217-5ad5-4a7a-8826-9ac4bc44dfd6";
    const pairing = "f40ab14e-ae1a-43e9-8d52-71d7ab0489ca";
    const instanceId = "a23f7e81-3d50-4ea3-8c3f-f002734b1db7";
    const challengeId = "24416e24-c324-4676-bf39-4575155f4b85";
    const nonce = "n".repeat(42) + "A";
    const code = "e".repeat(42) + "A";
    let scope = {};
    let stored;
    const request = async (url, init) => {
      expect(url).toStartWith(platform + "/api/v1/local-workbenches/");
      const body = JSON.parse(String(init.body));
      if (url.endsWith("/challenges")) {
        scope = body;
        return success({ challengeId, nonce, expiresAt: "2099-01-01T00:00:00Z" }, { status: 201 });
      }
      const der = Buffer.from(scope.publicKey, "base64url");
      const fingerprint = createHash("sha256").update(der).digest("base64url");
      const input = ["mothership-local-workbench-v1", platform, scope.purpose, workbench,
        pairing, scope.redemptionId, "-", fingerprint, challengeId, nonce].join("\n");
      expect(verify(null, Buffer.from(input), createPublicKey({ type: "spki", format: "der", key: der }),
        Buffer.from(body.signature, "base64url"))).toBe(true);
      if (url.endsWith("/redeem")) {
        expect(body.code).toBe(code);
        expect(new Headers(init.headers).get("Idempotency-Key")).toBe(scope.redemptionId);
        stored = scope;
        throw new TypeError("response lost");
      }
      expect(body.code).toBeUndefined();
      if (!stored) return notFound();
      expect(scope.redemptionId).toBe(stored.redemptionId);
      expect(scope.publicKey).toBe(stored.publicKey);
      return success({ workbenchId: workbench, bindingGeneration: 1, instanceId });
    };
    const options = { root: directory, platform, workbench, pairing, code, projectDirectory: directory, releaseId: "fixture" };
    await expect(pair(options, request)).rejects.toMatchObject({ key: "NETWORK" });
    const path = instancePath(directory, platform, workbench);
    const pending = await readFile(join(path, "identity", "pending.json"), "utf8");
    expect(pending).not.toContain(code);
    const binding = await resumeIdentity(path, platform, workbench, request);
    expect(binding.projectDirectory).toBe(directory);
    expect(binding.releaseId).toBe("fixture");
    expect(binding.instanceId).toBe(instanceId);
    expect((await readIdentity(path, platform, workbench)).publicKey).toBe(stored?.publicKey);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("resume preserves the active project during an interrupted rebind and promotes only a committed receipt", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mothership-launcher-rebind-"));
  try {
    const platform = "https://platform.example";
    const workbench = "60e3d87a-0e33-4c33-9099-3a9e28816951";
    const initial = "9e9f892f-734d-43ea-ab22-aece0e6d06ad";
    const replacement = "805e680b-2087-4eae-9f42-ca1cadc7e24f";
    const oldOrigin = "f4d41cd4-59f1-4b97-bb20-1469a5f784ba";
    const newOrigin = "ec35dc26-3ff5-4b93-b0b6-d4e4bafa41ba";
    const options = { root: directory, platform, workbench, projectDirectory: directory, releaseId: "earlier",
      code: "e".repeat(42) + "A" };
    const path = instancePath(directory, platform, workbench);
    let challenge;
    let responseLost = false;
    let committed;
    const request = async (url, init) => {
      const body = JSON.parse(init.body);
      if (url.endsWith("/challenges")) {
        challenge = body;
        return success({ challengeId: "24416e24-c324-4676-bf39-4575155f4b85",
          nonce: "n".repeat(42) + "A", expiresAt: "2099-01-01T00:00:00Z" });
      }
      if (url.endsWith("/recover")) {
        expect(body.code).toBeUndefined();
        if (challenge.pairingId === replacement && committed)
          return success({ workbenchId: workbench, bindingGeneration: 2, instanceId: newOrigin });
        return notFound();
      }
      if (challenge.pairingId === replacement) {
        if (responseLost) committed = challenge.redemptionId;
        throw new Error("connection lost");
      }
      return success({ workbenchId: workbench, bindingGeneration: 1, instanceId: oldOrigin });
    };
    const original = await pair({ ...options, pairing: initial }, request);
    const rebind = { ...options, pairing: replacement, releaseId: "newer" };
    await expect(pair(rebind, request)).rejects.toMatchObject({ key: "NETWORK" });
    const existing = await resumeIdentity(path, platform, workbench, request);
    expect(existing).toEqual(original);
    expect(JSON.parse(await readFile(join(path, "config.json"), "utf8")).releaseId).toBe("earlier");
    responseLost = true;
    await expect(pair(rebind, request)).rejects.toMatchObject({ key: "NETWORK" });
    const recovered = await resumeIdentity(path, platform, workbench, request);
    expect(recovered.bindingGeneration).toBe(2);
    expect(recovered.instanceId).toBe(newOrigin);
    expect(recovered.redemptionId).toBe(committed);
    expect(recovered.projectDirectory).toBe(directory);
    expect(recovered.releaseId).toBe("newer");
    expect(JSON.parse(await readFile(join(path, "config.json"), "utf8")).releaseId).toBe("newer");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
