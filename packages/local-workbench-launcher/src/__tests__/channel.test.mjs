import { expect, test } from "bun:test";
import { localTarget, localHeaders } from "../transport/channel.mjs";

test("data requests cannot select another host or forward browser credentials to DSH", () => {
  const origin = "http://127.0.0.1:12345";
  for (const path of ["//evil.example/a", "/\\evil.example/a", "https://evil.example", "/?token=secret", "/a/../__mothership/ready",
    "/%5f_mothership/ready", "/_mothership/viewer", "/api/v1/workbench", "/api/v1/%77orkbench/viewer", "/a#b"]) {
    expect(() => localTarget(origin, path)).toThrow();
  }
  expect(localTarget(origin, "/api/history?a=1").href).toBe(origin + "/api/history?a=1");
  expect(localHeaders([["Cookie", "foreign"], ["Authorization", "Bearer foreign"], ["Host", "evil.example"], ["Range", "bytes=0-20"]],
    "dsh-auth-abc=x")).toEqual({ cookie: "dsh-auth-abc=x", range: "bytes=0-20" });
});

test("decoded nested routing syntax cannot reach reserved endpoints", () => {
  const origin = "http://127.0.0.1:12345";
  expect(() => localTarget(origin, "/%2f_mothership/viewer")).toThrow();
  expect(() => localTarget(origin, "/x%2f..%2f__mothership/session")).toThrow();
});
