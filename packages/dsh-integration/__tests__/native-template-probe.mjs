import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer as httpServer } from "node:http";
import { cp, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const installed = createRequire("/usr/local/lib/node_modules/@deepseek-ai/dsh/package.json");

/** Pack the shipped template bytes with only the enterprise submission's required DSH version declaration. */
async function packTemplate(home, kind) {
  const template = join(
    dirname(installed.resolve("@deepseek-ai/dsh-agent-preset/package.json")),
    "skills/dsh-doc/templates",
    kind,
  );
  const dir = join(home, "template-" + kind),
    pkg = join(dir, "package");
  await mkdir(dir, { recursive: true });
  await cp(template, pkg, { recursive: true });
  const path = join(pkg, "package.json"),
    manifest = JSON.parse(await readFile(path, "utf8"));
  await writeFile(path, JSON.stringify({ ...manifest, engines: { dsh: "0.2.2-rc.5" } }));
  const spec = join(dir, "template.tgz");
  execFileSync("tar", ["-czf", spec, "-C", dir, "package"]);
  return { spec, expected: { name: manifest.name, version: manifest.version } };
}

/** A read-only MCP tools fixture at the loopback URL used verbatim by the official template. */
function templateServer(observed) {
  return httpServer(async (req, res) => {
    if (req.url !== "/mcp" || req.method !== "POST") return res.writeHead(405).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const message = JSON.parse(Buffer.concat(chunks).toString());
    observed.add(message.method);
    if (message.id === undefined) return res.writeHead(202).end();
    const result =
      message.method === "initialize"
        ? {
            protocolVersion: message.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "probe", version: "1.0.0" },
          }
        : { tools: [] };
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  });
}

/** Exercise both published templates using the native Plugin Manager and optionally wait for a real browser. */
export async function runTemplates(home, rpc, bootEntries, browserCookie, withBrowser) {
  const observed = new Set(),
    server = templateServer(observed);
  server.listen(3000, "127.0.0.1");
  await once(server, "listening");
  try {
    for (const kind of ["decoration", "mcp"]) {
      const { spec, expected } = await packTemplate(home, kind);
      const result = await rpc("pluginManager/installBundle", { spec, options: { expected } });
      assert.equal(result.application, "applied", JSON.stringify(result));
      assert.equal(result.enabled, true);
    }
    const entries = await bootEntries();
    assert(entries.some((e) => e.id === "@local/my-decoration"));
    assert(
      observed.has("initialize") && observed.has("tools/list"),
      "the shipped native MCP template connected and enumerated tools",
    );
    console.log("PASS: shipped decoration and MCP templates activated; MCP tools enumerated.");
    if (!withBrowser) return;
    await writeFile("/tmp/b1-probe-session", browserCookie, { mode: 0o600 });
    console.log("READY: disposable authenticated native browser probe.");
    const end = Date.now() + 180000;
    while (Date.now() < end) {
      if (await stat("/tmp/b1-browser-verified").catch(() => null)) return;
      await sleep(300);
    }
    assert.fail("browser verification timed out");
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
