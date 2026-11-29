import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { prepareOrganizationSelection } from "../organization-selection";

const administrator = { id: "organization", name: "Team", active: true, role: "admin" as const };
const member = { ...administrator, role: "member" as const };

test("an older background result cannot restore admin access after a confirmed member selection", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["organizations"], [administrator]);
  let resolveOld!: (value: typeof administrator[]) => void;
  const oldRequest = client.fetchQuery({ queryKey: ["organizations"], queryFn: () => new Promise<typeof administrator[]>(resolve => { resolveOld = resolve; }) }).catch(() => undefined);
  const selected = await prepareOrganizationSelection(client, "organization", async () => [member], async () => true);
  resolveOld([administrator]);
  await oldRequest;
  expect(selected?.target.role).toBe("member");
  expect(client.getQueryData<typeof member[]>(["organizations"])?.[0]?.role).toBe("member");
  client.clear();
});

test("cancelling navigation leaves the prior organization list unchanged", async () => {
  const client = new QueryClient();
  client.setQueryData(["organizations"], [administrator]);
  expect(await prepareOrganizationSelection(client, "organization", async () => [member], async () => false)).toBeUndefined();
  expect(client.getQueryData(["organizations"])).toEqual([administrator]);
  client.clear();
});

test("failed validation or an inactive target cannot commit a selection", async () => {
  const client = new QueryClient();
  client.setQueryData(["organizations"], [administrator]);
  await expect(prepareOrganizationSelection(client, "organization", async () => { throw new Error("unavailable"); }, async () => true)).rejects.toThrow("unavailable");
  await expect(prepareOrganizationSelection(client, "organization", async () => [{ ...administrator, active: false }], async () => true)).rejects.toThrow("停用");
  expect(client.getQueryData(["organizations"])).toEqual([administrator]);
  client.clear();
});

test("a selection abandoned by a newer page transition cannot commit its delayed result", async () => {
  const client = new QueryClient();
  client.setQueryData(["organizations"], [administrator]);
  let active = true;
  const selected = await prepareOrganizationSelection(client, "organization", async () => [member], async () => {
    active = false;
    return true;
  }, () => active);
  expect(selected).toBeUndefined();
  expect(client.getQueryData(["organizations"])).toEqual([administrator]);
  client.clear();
});
