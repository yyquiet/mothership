import { expect, test } from "bun:test";
import { createWorkbenchSessions } from "../sessions";

test("handoffs are single-use and workbench sessions cannot cross workspace hosts", () => {
  const sessions = createWorkbenchSessions();
  const first = sessions.issue({ workspaceId: "first", organizationId: "org", identityCookie: "private" });
  expect(sessions.redeem(first!, "second")).toBeNull();
  const session = sessions.redeem(first!, "first");
  expect(session).not.toBeNull();
  expect(sessions.redeem(first!, "first")).toBeNull();
  expect(sessions.read(session!, "second")).toBeNull();
  expect(sessions.read(session!, "first")?.identityCookie).toBe("private");
});
