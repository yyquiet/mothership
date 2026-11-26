import { expect, test } from "bun:test";
import { createAppWithDatabase } from "../app";
import { fixture } from "./managed-fixture";

// Opt in only against the named local DinD test node; all fixture files are scoped to fresh UUIDs.
test.skipIf(process.env.MOTHERSHIP_CLEANUP_LIVE !== "1")(
  "native helper actually erases only the target bind mount",
  async () => {
    const id = crypto.randomUUID(),
      sibling = crypto.randomUUID(),
      alias = crypto.randomUUID(),
      remapped = crypto.randomUUID();
    const node = (command: string) =>
      Bun.$`docker exec mothership-sandbox-node-1 sh -eu -c ${command} -- ${id} ${sibling} ${alias} ${remapped}`.quiet();
    const key = process.env.MOTHERSHIP_TEST_NODE_KEY;
    if (!key) throw new Error("missing test node credentials");
    const f = fixture();
    f.servers.update("n", { workspace_root: "/workspace", base_url: "http://127.0.0.1:19229", api_key: key });
    // Model a storage adapter presenting a different directory with the same UUID suffix.
    const remapFixture = Object.assign(
      async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
        if (init?.method === "POST" && new URL(String(url)).pathname === "/v1/sandboxes") {
          const body = JSON.parse(String(init.body));
          const target = body.volumes.find((volume: { name: string }) => volume.name === "workspace");
          if (target.host.path === `/workspace/mothership/${remapped}`) {
            // The isolated fixture must have both identities available for comparison.
            if (!body.volumes.some((volume: { readOnly: boolean }) => volume.readOnly))
              throw Error("missing identity witness");
            target.host.path = `/workspace/${remapped}/mothership/${remapped}`;
            return fetch(url, { ...init, body: JSON.stringify(body) });
          }
        }
        return fetch(url, init);
      },
      { preconnect: fetch.preconnect },
    );
    const app = createAppWithDatabase(f.config, f.db, f.sqlite, { fetch: remapFixture });
    const remove = (workspaceId = id) =>
      app.handle(
        new Request(`http://cluster/api/v2/servers/n/workspaces/${workspaceId}/data`, {
          method: "DELETE",
          headers: { authorization: "Bearer test-key", "content-type": "application/json" },
          body: JSON.stringify({ image: "mothership-dsh:hot-sync" }),
        }),
      );
    await node(
      'cd /workspace; mkdir -p mothership; cd mothership; mkdir "$1" "$2"; touch "$2/keep"; mkdir -p "$1/home/deep"; touch "$1/.hidden" "$1/home/deep/file"; ln -s "../$2" "$1/sibling-link"; ln -s "$2" "$3"; mkdir -p "$4" "../$4/mothership/$4"; touch "$4/intended" "../$4/mothership/$4/other"; chown -R 1000:1000 "$1" "$2" "$4" "../$4"',
    );
    try {
      let response = await remove();
      for (let tick = 0; response.status === 202 && tick < 30; tick++) {
        await Bun.sleep(1000);
        response = await remove();
      }
      expect({ status: response.status, body: await response.text() }).toEqual({ status: 204, body: "" });
      await node('cd /workspace/mothership; test -d "$1"; test -z "$(ls -A "$1")"; test -f "$2/keep"');
      expect((await remove()).status).toBe(204);
      let denied = await remove(alias);
      for (let tick = 0; denied.status === 202 && tick < 30; tick++) {
        await Bun.sleep(1000);
        denied = await remove(alias);
      }
      expect(denied.status).toBe(502);
      await node('cd /workspace/mothership; test -f "$2/keep"');
      let wrongRoot = await remove(remapped);
      for (let tick = 0; wrongRoot.status === 202 && tick < 30; tick++) {
        await Bun.sleep(1000);
        wrongRoot = await remove(remapped);
      }
      expect(wrongRoot.status).toBe(502);
      await node('cd /workspace; test -f "mothership/$4/intended"; test -f "$4/mothership/$4/other"');
    } finally {
      // The intentionally rejected mount retains an expiring helper; dispose only this test DB's own IDs.
      const helpers = f.sqlite
        .query("SELECT provider_id FROM workspace_cleanup WHERE workspace_id IN (?,?,?) AND phase != 'done'")
        .all(id, alias, remapped) as { provider_id: string | null }[];
      for (const helper of helpers)
        if (helper.provider_id) {
          const res = await fetch(`http://127.0.0.1:19229/v1/sandboxes/${encodeURIComponent(helper.provider_id)}`, {
            method: "DELETE",
            headers: { "OPEN-SANDBOX-API-KEY": key },
            redirect: "error",
          });
          expect(res.ok || res.status === 404).toBe(true);
        }
      await node('cd /workspace/mothership; rm -rf -- "$1" "$2" "$3" "$4" "../$4"');
    }
  },
  90000,
);
