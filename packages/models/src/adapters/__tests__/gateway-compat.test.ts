import { expect, test } from "bun:test";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "../../../../..");
const container = process.env.MOTHERSHIP_TEST_LITELLM_CONTAINER;

interface GatewayDeployment {
  services: { "model-gateway": { volumes: string[] } };
}

/** Resolves the callback source through the same read-only mount used by deployment. */
async function compatibilityBundle() {
  const compose = Bun.YAML.parse(await Bun.file(resolve(root, "compose.dependencies.yaml")).text()) as GatewayDeployment;
  const mount = compose.services["model-gateway"].volumes.find((entry) => entry.split(":")[1] === "/app/litellm_compat.py");
  return {
    mount,
    source: mount ? await Bun.file(resolve(root, mount.split(":")[0]!)).text() : "",
    config: await Bun.file(resolve(root, "deploy/litellm.yaml")).text(),
  };
}

test("gateway deploys its compatibility module as a read-only mount", async () => {
  const { mount, source } = await compatibilityBundle();
  expect(mount?.split(":")[2]).toBe("ro");
  expect(source.length).toBeGreaterThan(0);
});

test.skipIf(!container)("pinned LiteLLM globally adapts only DeepSeek Anthropic client tools", async () => {
  const bundle = await compatibilityBundle();
  const fixture = await Bun.file(resolve(import.meta.dir, "litellm-compat.fixture.py")).text();
  const subprocess = Bun.spawn(["docker", "exec", "-i", container!, "/app/.venv/bin/python", "-c", fixture], {
    stdin: "pipe", stdout: "pipe", stderr: "pipe",
  });
  subprocess.stdin.write(JSON.stringify(bundle));
  subprocess.stdin.end();
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(subprocess.stdout).text(), new Response(subprocess.stderr).text(), subprocess.exited,
  ]);
  if (exitCode !== 0) throw new Error(`LiteLLM compatibility assertions failed:\n${stdout}\n${stderr}`);
  expect(JSON.parse(stdout.trim())).toMatchObject({ sdk_requests: 7, module_checks: 32 });
}, 60_000);
