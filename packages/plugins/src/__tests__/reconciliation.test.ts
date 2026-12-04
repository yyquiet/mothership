import { expect, test } from "bun:test";
import type { PluginSubmission } from "../../contracts";
import { canCollectArtifact } from "../services/reconciliation";

const now = new Date("2026-12-04T12:00:00Z");
const hour = 3_600_000;
const ago = (ms: number) => new Date(now.getTime() - ms);
const intent = { status: "uploading" as const, createdAt: ago(24 * hour + 1), expiresAt: ago(hour) };
const ready = { ...intent, status: "ready" as const };
const terminal = (status: PluginSubmission["status"], ms = 30 * 24 * hour + 1) => ({ status, updatedAt: ago(ms) });

test("unfinished intents expire after 24 hours, independently of the short upload deadline", () => {
  for (const status of ["uploading", "invalid"] as const) {
    expect(canCollectArtifact({ ...intent, status }, [], now)).toBe(true);
    expect(canCollectArtifact({ ...intent, status, createdAt: ago(24 * hour) }, [], now)).toBe(false);
  }
  expect(canCollectArtifact({ ...intent, expiresAt: ago(-hour) }, [], now)).toBe(false);
});

test("every reference must be terminal for 30 days and an unexplained ready artifact is retained", () => {
  const rejected = terminal("rejected"),
    withdrawn = terminal("withdrawn");
  expect(canCollectArtifact(ready, [rejected, withdrawn], now)).toBe(true);
  expect(canCollectArtifact(ready, [], now)).toBe(false);
  for (const keep of [
    terminal("pending"),
    terminal("published"),
    terminal("withdrawn", 30 * 24 * hour),
    terminal("rejected", 29 * 24 * hour),
  ]) {
    expect(canCollectArtifact(ready, [withdrawn, keep], now)).toBe(false);
    expect(canCollectArtifact(intent, [keep], now)).toBe(false);
  }
});
