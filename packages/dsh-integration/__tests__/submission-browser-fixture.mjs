import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { marketBrowserProxy } from "./market-browser-proxy.mjs";

/** In a disposable DSH only, receive one checked archive and return a consistent browser receipt. */
export function submissionBrowserFixture() {
  const uploadId = randomUUID(),
    id = randomUUID(),
    token = "t".repeat(43);
  let fields, receipt;
  async function body(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return Buffer.concat(chunks);
  }
  function reply(res, data) {
    const requestId = randomUUID();
    res.writeHead(200, { "Content-Type": "application/json", "X-Request-Id": requestId });
    res.end(JSON.stringify({ requestId, data }));
  }
  async function member(req, res) {
    if (!req.url.startsWith("/api/v1/workbench/plugins/")) return false;
    res.setHeader("x-mothership-plugin-binding", "a".repeat(64));
    const path = new URL(req.url, "http://fixture").pathname;
    let data = [];
    if (path.endsWith("/submission-target")) data = { resourceId: null, highest: null };
    if (path.endsWith("/author-targets") && receipt)
      data = [{ name: receipt.name, packageName: receipt.packageName, recordId: id, pendingId: id, highest: null, resourceId: null }];
    if (path.endsWith("/submissions/" + id)) data = receipt;
    if (path.endsWith("/submissions") && receipt) data = [receipt];
    if (path.includes("/upload-intents")) {
      data = {
        id: uploadId,
        status: receipt ? "ready" : "uploading",
        claimed: !!receipt,
        submissionId: receipt ? id : null,
        expiresAt: new Date(Date.now() + 600000).toISOString(),
      };
      if (req.method === "POST") {
        assert(!fields, "only one intent after manual confirmation");
        fields = JSON.parse(await body(req));
        data.token = token;
        console.log("INTENT", fields.packageName);
      }
    }
    reply(res, data);
    return true;
  }
  return {
    async runtime(req, res, bearer) {
      if (req.url === "/api/v1/runtime/plugins/limits" && req.headers.authorization === "Bearer " + bearer)
        return reply(res, { compressedBytes: 104857600, unpackedBytes: 268435456, fileBytes: 52428800, files: 5000 });
      assert.equal(req.method, "PUT");
      assert.equal(req.url, "/api/v1/runtime/plugins/uploads/" + uploadId);
      assert.equal(req.headers.authorization, "PluginUpload " + token);
      assert(!receipt);
      const file = await body(req);
      assert.equal(file.length, fields.size);
      assert.equal(createHash("sha256").update(file).digest("hex"), fields.sha256);
      receipt = { ...fields, id, status: "pending", reason: null, revision: 1, submittedAt: new Date().toISOString() };
      reply(res, { id });
      console.log("UPLOAD", id);
    },
    async serve(cookie, scenarios) {
      scenarios.set("SCOPED_PROBE_draft", [
        {
          name: "mothership_submission_open",
          args: {
            path: "check-probe",
            notes: "测试投稿说明",
            changes: "首个可用版本",
          },
        },
      ]);
      const server = await marketBrowserProxy(cookie, member);
      try {
        const end = Date.now() + 900000;
        while (
          Date.now() < end &&
          !(await readFile("/tmp/d1-probe-done").then(
            () => true,
            () => false,
          ))
        )
          await sleep(300);
        assert(receipt, "confirm a submission before ending the probe");
      } finally {
        server.closeAllConnections();
        server.close();
      }
    },
  };
}
