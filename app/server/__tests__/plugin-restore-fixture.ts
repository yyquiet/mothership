import { startPluginTestContainer } from "./plugin-test-container";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createS3ObjectStore } from "@mothership/oss";
import { createIdentityModule } from "@mothership/identity";
import { createPluginsModule } from "@mothership/plugins";
import type { PluginWorkspaceIdentity } from "@mothership/plugins/contracts";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { openDatabase } from "../db/database";
import { temporaryDatabase } from "./temporary-database";
import type { withRustfs } from "./rustfs-fixture";

type Storage = Parameters<Parameters<typeof withRustfs>[0]>[0];

/** Restore a quiescent lifecycle fixture to a separate database and volume, then read the published version through the runtime API. */
export async function restoredPluginDigest(
  rustfs: Storage,
  sourceUrl: string,
  scope: PluginWorkspaceIdentity,
  download: string,
) {
  const config = await rustfs.appConfig();
  const name = "plugin-restore-" + crypto.randomUUID();
  const directory = await mkdtemp(join(tmpdir(), name));
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => rm(directory, { recursive: true, force: true }));
  const client = openDatabase(sourceUrl).client;
  cleanup.defer(() => client.end());
  await using restored = await temporaryDatabase(sourceUrl, client);
  async function docker(args: string[], extra: Record<string, string> = {}) {
    const proc = Bun.spawn(["docker", ...args], {
      env: { ...process.env, ...extra },
      stdout: "pipe",
      stderr: "ignore",
    });
    const [code, out] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    if (code) throw Error("Backup fixture Docker " + args[0] + " failed (" + code + ")");
    return out.trim();
  }
  const backup = directory + ":/backup";
  async function pg(url: string, args: string[]) {
    const parsed = new URL(url);
    const env = {
      PGUSER: decodeURIComponent(parsed.username),
      PGPASSWORD: decodeURIComponent(parsed.password),
      PGPORT: parsed.port || "5432",
      PGHOST: ["localhost", "127.0.0.1"].includes(parsed.hostname) ? "host.docker.internal" : parsed.hostname,
      PGDATABASE: decodeURIComponent(parsed.pathname.slice(1)),
    };
    await docker(
      [
        "run",
        "--rm",
        "--add-host",
        "host.docker.internal:host-gateway",
        "-v",
        backup,
        ...Object.keys(env).flatMap((k) => ["-e", k]),
        "postgres:16-alpine",
        ...args,
      ],
      env,
    );
  }
  await pg(sourceUrl, ["pg_dump", "-Fc", "--file=/backup/database.dump"]);
  // withRustfs.stop verifies container, project and volume ownership before stopping the only writer.
  await rustfs.stop();
  const sourceContainer = await rustfs.composeOk("identify stopped fixture", "ps", "--all", "--quiet", "rustfs");
  const image = await docker(["inspect", "--format", "{{.Config.Image}}", sourceContainer]);
  const volume = "mothership-rustfs-test-" + rustfs.id + "_rustfs";
  await docker([
    "run",
    "--rm",
    "--network",
    "none",
    "-v",
    volume + ":/source:ro",
    "-v",
    backup,
    "postgres:16-alpine",
    "tar",
    "-cpf",
    "/backup/rustfs.tar",
    "-C",
    "/source",
    ".",
  ]);
  await docker(["volume", "create", "--label", "mothership.qa.owner=" + name, name]);
  cleanup.defer(() => docker(["volume", "rm", name]).then(() => {}));
  await docker([
    "run",
    "--rm",
    "--network",
    "none",
    "-v",
    name + ":/target",
    "-v",
    backup + ":ro",
    "postgres:16-alpine",
    "tar",
    "-xpf",
    "/backup/rustfs.tar",
    "-C",
    "/target",
  ]);
  await pg(restored.url, [
    "pg_restore",
    "--exit-on-error",
    "--clean",
    "--if-exists",
    "--no-owner",
    "-d",
    new URL(restored.url).pathname.slice(1),
    "/backup/database.dump",
  ]);
  await startPluginTestContainer(
    cleanup,
    (...args) =>
      docker(args, {
        RUSTFS_ACCESS_KEY: rustfs.rootAccess,
        RUSTFS_SECRET_KEY: rustfs.rootSecret,
        RUSTFS_REGION: config.region,
      }),
    [
      "--name",
      name,
      "--label",
      "mothership.qa.owner=" + name,
      "-v",
      name + ":/data",
      "-p",
      "127.0.0.1::9000",
      "-e",
      "RUSTFS_ACCESS_KEY",
      "-e",
      "RUSTFS_SECRET_KEY",
      "-e",
      "RUSTFS_REGION",
      image,
    ],
  );
  const endpoint = new URL("http://" + (await docker(["port", name, "9000/tcp"])));
  for (let i = 0; i < 60; i++) {
    if ((await fetch(new URL("/minio/health/ready", endpoint)).catch(() => null))?.ok) break;
    await Bun.sleep(250);
  }
  const store = createS3ObjectStore({ ...config, endpoint });
  cleanup.defer(() => store.close());
  const identity = createIdentityModule({ db: restored.db, baseURL: "http://localhost", secret: crypto.randomUUID() });
  const mod = createPluginsModule({
    db: restored.db,
    identity,
    objectStore: store,
    compatibility: pluginCompatibility,
    resolveRuntime: async () => scope,
    verifyUploadProof: async () => false,
  });
  const response = await mod.plugin.handle(new Request("http://localhost/api/v1/runtime/plugins" + download));
  if (!response.ok) throw Error("Restored publication download failed (" + response.status + ")");
  return Bun.CryptoHasher.hash("sha256", new Uint8Array(await response.arrayBuffer()), "hex");
}
