import { expect, test } from "bun:test";
import { version as releaseVersion } from "../../../package.json";
import { createApp } from "../app";

test.each([
  ["build metadata", "1.2.3", "7eb592468ac221835fb812c4dfa3fcbf955d6282", "1.2.3", "7eb592468ac221835fb812c4dfa3fcbf955d6282"],
  ["package version", undefined, undefined, releaseVersion, null],
])("responds to the health probe with the %s and documents it", async (_label, release, revision, version, gitRevision) => {
  const settings = { MOTHERSHIP_VERSION: release, MOTHERSHIP_GIT_REVISION: revision };
  const previous = { MOTHERSHIP_VERSION: process.env.MOTHERSHIP_VERSION,
    MOTHERSHIP_GIT_REVISION: process.env.MOTHERSHIP_GIT_REVISION };
  for (const [key, value] of Object.entries(settings)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    const app = createApp();
    const health = await app.handle(new Request("http://localhost/health"));
    expect(health.status).toBe(200);
    expect(health.headers.get("Cache-Control")).toBe("no-store");
    expect(await health.json()).toEqual({ status: "ok", version, gitRevision });
    const schema = await app.handle(new Request("http://localhost/openapi/json"));
    expect(schema.status).toBe(200);
    const document = await schema.json();
    expect(document).toHaveProperty("info.version", version);
    const healthSchema = document.paths["/health"].get.responses[200].content["application/json"].schema;
    expect(healthSchema.properties.version.type).toBe("string");
    expect(healthSchema.required).toContain("gitRevision");
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
