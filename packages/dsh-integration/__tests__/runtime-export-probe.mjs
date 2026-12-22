import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { readFile, writeFile } from "node:fs/promises";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Drive a real native install, frozen preview, build and upload against a local recording runtime endpoint. */
export function createExportProbe() {
  const id = randomUUID(),
    handoff = "a".repeat(64),
    parts = [];
  let receipt, result, expectedPreview;
  let claims = 0;
  const prefix = "/api/v1/runtime/app-exports/";
  return {
    async request(req, res) {
      const json = (data) =>
        res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify({ requestId: randomUUID(), data }));
      if (req.url === prefix + "limits")
        return json({ compressedBytes: 1048576, unpackedBytes: 2048576, fileBytes: 1048576, files: 50 });
      if (req.url === prefix + "brand") return json({ brand: { name: "Offline probe" }, brandFallback: false });
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      if (req.url === prefix + "claims") {
        assert.equal(req.method, "POST");
        assert.equal(req.headers["x-mothership-export-token"], undefined);
        assert.deepEqual(JSON.parse(bytes), { previewId: expectedPreview });
        return json(++claims === 1 ? { state: "waiting" } : { state: "claimed", id, handoff });
      }
      assert.equal(req.headers["x-mothership-export-token"], handoff);
      const route = prefix + id + "/";
      if (req.url === route + "uploads") {
        receipt = JSON.parse(bytes);
        return json({ partBytes: 16384, received: [] });
      }
      if (req.url === route + "uploads/" + (parts.length + 1)) {
        assert.equal(req.method, "PUT");
        assert.equal(Number(req.headers["content-length"]), bytes.length);
        assert.equal(req.headers["x-mothership-part-sha256"], sha(bytes));
        parts.push(bytes);
        return json(null);
      }
      assert.equal(req.url, route + "complete");
      result = Buffer.concat(parts);
      return json({ status: "ready" });
    },
    async run({ rpc, project, until }) {
      const installed = await rpc("pluginManager/installBundle", {
        spec: "link:" + project,
        options: { enabled: false },
      });
      assert.equal(installed.application, "applied", JSON.stringify(installed));
      const call = async (method, options = {}) => {
        const reply = await rpc("mothershipAppExport/invoke", { input: { method, binding: "probe", ...options } });
        assert.ok(!reply.error, JSON.stringify(reply));
        return reply.ok;
      };
      const rows = await call("projects");
      assert.deepEqual(
        rows.map((p) => [p.name, p.enabled, p.source]),
        [["check-probe", false, "local"]],
      );
      const { previewId, input } = await call("preview", {
        selected: ["check-probe"],
        name: "Probe",
        version: "1.0.0",
        description: "",
      });
      await writeFile(project + "/index.js", "export function apply(){return 2}");
      expectedPreview = previewId;
      const legacy = await rpc("mothershipAppExport/invoke", {
        input: { method: "start", binding: "probe", previewId, id, handoff: "b".repeat(64) },
      });
      assert.equal(legacy.error, "invalid-request");
      assert.equal(await call("prepare", { previewId }), null);
      await until(() => result, Boolean, "export completed");
      assert.deepEqual(receipt, { size: result.length, sha256: sha(result) });
      const tar = gunzipSync(result);
      assert(tar.includes(input.plugins[0].sha256));
      assert(tar.includes("Offline probe"));
      assert(!tar.includes(handoff));
      assert(!tar.includes(project));
      assert.equal((await rpc("pluginManager/removeBundle", { name: "check-probe" })).application, "applied");
      execFileSync("npm", ["pack", "--offline", "--ignore-scripts", "--pack-destination", "/data/workspace"], {
        cwd: project,
        stdio: "pipe",
      });
      const fileInstall = await rpc("pluginManager/installBundle", {
        spec: "file:/data/workspace/check-probe-1.0.0.tgz",
        options: { enabled: false },
      });
      assert.equal(fileInstall.application, "applied", JSON.stringify(fileInstall));
      const next = await call("preview", {
        selected: ["check-probe"],
        name: "Probe",
        version: "1.0.0",
        description: "",
      });
      assert.notEqual(next.input.plugins[0].sha256, input.plugins[0].sha256);
      await call("release", { previewId: next.previewId });
      assert.equal((await rpc("pluginManager/removeBundle", { name: "check-probe" })).application, "applied");
      const packed = await readFile("/data/workspace/check-probe-1.0.0.tgz");
      assert.equal(next.input.plugins[0].sha256, sha(packed));
      const registry = createServer((req, res) => {
        if (req.url === "/check-probe.tgz") return res.end(packed);
        if (req.url !== "/check-probe") return res.writeHead(404).end();
        const version = {
          name: "check-probe",
          version: "1.0.0",
          dist: {
            tarball: url + "check-probe.tgz",
            integrity: "sha512-" + createHash("sha512").update(packed).digest("base64"),
          },
        };
        res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(
            JSON.stringify({ name: version.name, "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": version } }),
          );
      });
      await new Promise((resolve) => registry.listen(0, "127.0.0.1", resolve));
      const url = "http://127.0.0.1:" + registry.address().port + "/";
      try {
        const npm = await rpc("pluginManager/installBundle", {
          spec: "check-probe@1.0.0",
          options: { enabled: false, registry: url },
        });
        assert.equal(npm.application, "applied", JSON.stringify(npm));
        const installed = await call("preview", {
          selected: ["check-probe"],
          name: "Probe",
          version: "1.0.0",
          description: "",
        });
        assert.equal(installed.input.plugins[0].source, "npm");
        await call("release", { previewId: installed.previewId });
        assert.equal((await rpc("pluginManager/removeBundle", { name: "check-probe" })).application, "applied");
      } finally {
        registry.closeAllConnections();
        registry.close();
      }
    },
  };
}
