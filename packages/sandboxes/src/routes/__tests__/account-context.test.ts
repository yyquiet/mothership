import { expect, test } from "bun:test";
import { IdentityError } from "@mothership/identity";
import { routeError } from "../workspaces";

test("workspace errors preserve the identity-change signal needed to synchronize stale tabs", async () => {
  const response = routeError({ error: new IdentityError(409, "Account changed", "ACCOUNT_CHANGED"), code: "UNKNOWN" });
  expect(response?.status).toBe(409);
  expect(await response?.json()).toEqual({ error: "Account changed", code: "ACCOUNT_CHANGED" });
});
