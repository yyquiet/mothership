import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "../api";
import { createAccountQueryClient } from "../account-query-client";

test("an account mismatch refreshes identity without discarding the unsaved view's authentication snapshot", async () => {
  const authentication = new QueryClient();
  authentication.setQueryData(["me"], { userId: "previous" });
  const account = createAccountQueryClient(authentication);
  await expect(account.fetchQuery({ queryKey: ["members"], queryFn: async () => { throw new ApiError(409, "changed", "ACCOUNT_CHANGED"); } })).rejects.toThrow("changed");
  expect(authentication.getQueryData(["me"])).toEqual({ userId: "previous" });
  expect(authentication.getQueryState(["me"])?.isInvalidated).toBe(true);
  account.clear(); authentication.clear();
});

test("an expired business query clears stale authentication in the outer cache", async () => {
  const authentication = new QueryClient();
  authentication.setQueryData(["me"], { userId: "previous" });
  const account = createAccountQueryClient(authentication);
  await expect(account.fetchQuery({ queryKey: ["members", "organization"], queryFn: async () => { throw new ApiError(401, "expired"); } })).rejects.toThrow("expired");
  expect(authentication.getQueryData(["me"])).toBeUndefined();
  account.clear(); authentication.clear();
});

test("an expired mutation also invalidates the stale authentication boundary", async () => {
  const authentication = new QueryClient();
  authentication.setQueryData(["me"], { userId: "previous" });
  const account = createAccountQueryClient(authentication);
  const mutation = account.getMutationCache().build(account, { mutationFn: async () => { throw new ApiError(401, "expired"); } });
  await expect(mutation.execute(undefined)).rejects.toThrow("expired");
  expect(authentication.getQueryData(["me"])).toBeUndefined();
  account.clear(); authentication.clear();
});

test("an organization-specific refusal does not sign out a valid account", async () => {
  const authentication = new QueryClient();
  authentication.setQueryData(["me"], { userId: "current" });
  const account = createAccountQueryClient(authentication);
  account.setQueryData(["organizations"], []);
  await expect(account.fetchQuery({ queryKey: ["members", "other"], queryFn: async () => { throw new ApiError(403, "forbidden"); } })).rejects.toThrow("forbidden");
  expect(authentication.getQueryData(["me"])).toEqual({ userId: "current" });
  expect(authentication.getQueryState(["me"])?.isInvalidated).toBe(true);
  expect(account.getQueryState(["organizations"])?.isInvalidated).toBe(true);
  account.clear(); authentication.clear();
});
