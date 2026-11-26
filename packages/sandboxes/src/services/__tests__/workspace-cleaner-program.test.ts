import { expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { workspaceCleanerProgram } from "../../adapters/workspace-cleaner-program";

/** Executes the shipped Linux helper with real filesystem operations and a controlled mountinfo boundary. */
function fixture(invalidRootMount = false) {
  const folder = fs.mkdtempSync(join(tmpdir(), "workspace-cleaner-program-"));
  const workspace = crypto.randomUUID(), attempt = crypto.randomUUID();
  const root = join(folder, "root"), target = join(root, "workspaces", workspace), sibling = join(root, "workspaces", "sibling");
  fs.mkdirSync(join(target, "data"), { recursive: true });
  fs.mkdirSync(sibling, { recursive: true });
  fs.writeFileSync(join(target, "data", "marker"), "erase");
  fs.writeFileSync(join(sibling, "marker"), "retain");
  const mapPath = (path: fs.PathLike) => {
    const value = String(path);
    if (value === "/mnt/workspace-root" || value.startsWith("/mnt/workspace-root/")) return root + value.slice("/mnt/workspace-root".length);
    if (value === "/mnt/workspace" || value.startsWith("/mnt/workspace/")) return target + value.slice("/mnt/workspace".length);
    throw new Error("Unexpected helper path");
  };
  let handler: (request: unknown, response: unknown) => void;
  const mountInfo = [
    "100 1 0:1 / / rw - ext4 /dev/root rw",
    "101 100 0:2 /data /mnt/workspace-root " + (invalidRootMount ? "rw" : "ro") + " - ext4 /dev/data rw",
    "102 100 0:2 /data/workspaces/" + workspace + " /mnt/workspace rw - ext4 /dev/data rw",
  ].join("\n");
  runInNewContext(workspaceCleanerProgram, {
    Buffer, process: { argv: ["node", workspace, attempt] },
    require: (name: string) => name === "node:http" ? { createServer: (callback: typeof handler) => { handler = callback; return { listen() {} }; } } : {
      readFileSync: (path: string) => { if (path !== "/proc/self/mountinfo") throw new Error("Unexpected mount probe"); return mountInfo; },
      lstatSync: (path: fs.PathLike, options?: fs.StatOptions) => fs.lstatSync(mapPath(path), options),
      readdirSync: (path: fs.PathLike, options?: any) => fs.readdirSync(mapPath(path), options),
      rmSync: (path: fs.PathLike, options?: fs.RmOptions) => fs.rmSync(mapPath(path), options),
    },
  });
  const run = () => {
    let status = 0, body = "";
    const response = { writeHead(value: number) { status = value; return response; }, end(value = "") { body = value; } };
    handler({ method: "POST", url: "/verified-root/" + attempt }, response);
    return { status, body };
  };
  return { run, target, sibling, attempt, close: () => fs.rmSync(folder, { recursive: true, force: true }) };
}

test("maintenance helper parses multiline Linux mountinfo and erases only its verified workspace", () => {
  const f = fixture();
  try {
    expect(f.run()).toEqual({ status: 200, body: JSON.stringify({ attempt_id: f.attempt, empty: true }) });
    expect(fs.readdirSync(f.target)).toEqual([]);
    expect(fs.readFileSync(join(f.sibling, "marker"), "utf8")).toBe("retain");
    expect(f.run().status).toBe(200);
  } finally { f.close(); }
});

test("maintenance helper rejects a writable root witness without deleting data", () => {
  const f = fixture(true);
  try {
    expect(f.run().status).toBe(409);
    expect(fs.readFileSync(join(f.target, "data", "marker"), "utf8")).toBe("erase");
  } finally { f.close(); }
});

