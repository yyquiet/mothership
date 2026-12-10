import { Elysia } from "elysia";
import { deviceChallenge, deviceProof, redeemProof } from "../../contracts";
import type { createDeviceAuth } from "../services/device-auth";
import { WorkbenchError } from "../services/types";
import { api, body, checkQuery, json, requestKey } from "./http";

/** Dedicated credential endpoint. Browser cookies never participate in device authorization. */
export function deviceRoutes(auth: ReturnType<typeof createDeviceAuth>) {
  const raw = { parse: "none" } as const;
  const base = "/api/local-workbenches/v1";
  const enrollments = new Map<string, { reset: number; count: number }>();
  const plugin = new Elysia({ name: "mothership.local-workbench.devices" });
  return plugin
    .post(base + "/challenges", ({ request }) => api(async () => {
      checkQuery(request);
      const input = await body(request, deviceChallenge);
      const now = Date.now();
      // Limit attempts per enrollment behind shared reverse proxies. The proof registry enforces a global bound.
      let window = enrollments.get(input.workbenchId);
      if (!window || window.reset <= now) {
        if (enrollments.size >= 2048) for (const [key, value] of enrollments) if (value.reset <= now) enrollments.delete(key);
        if (enrollments.size >= 2048 && !window) throw new WorkbenchError(503, "BUSY");
        window = { reset: now + 30_000, count: 0 };
        enrollments.set(input.workbenchId, window);
      }
      if (++window.count > 20) throw new WorkbenchError(429, "RATE_LIMITED");
      return json(await auth.challenge(input), 201);
    }), raw)
    .post(base + "/pairings/redeem", ({ request }) => api(async () => {
      checkQuery(request);
      const proof = await body(request, redeemProof);
      return json(await auth.redeem(proof, requestKey(request), proof.code));
    }), raw)
    .post(base + "/pairings/recover", ({ request }) => api(async () => {
      checkQuery(request);
      return json(await auth.recover(await body(request, deviceProof)));
    }), raw)
    .post(base + "/control-tickets", ({ request }) => api(async () => {
      checkQuery(request);
      return json(await auth.controlTicket(await body(request, deviceProof)));
    }), raw)
    .post(base + "/runtime-tokens", ({ request }) => api(async () => {
      checkQuery(request);
      return json(await auth.runtimeToken(await body(request, deviceProof)));
    }), raw);
}
