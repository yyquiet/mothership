import { expect, test } from "bun:test";
import { startPluginTestContainer } from "./plugin-test-container";

test("a failed container start still releases the allocated container", async () => {
  const allocated = new Set<string>();
  const docker = async (action: string, ...args: string[]) => {
    if (action === "create" || action === "run") allocated.add("new-id");
    if (action === "start" || action === "run") throw Error("start failed");
    if (action === "rm") allocated.delete(args.at(-1)!);
    return "new-id";
  };
  await expect(
    (async () => {
      await using cleanup = new AsyncDisposableStack();
      await startPluginTestContainer(cleanup, docker, ["--name", "unique-preview", "image"]);
    })(),
  ).rejects.toThrow("start failed");
  expect(allocated.size).toBe(0);
});
