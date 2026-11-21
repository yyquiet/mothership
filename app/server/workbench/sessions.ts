type Entry = { workspaceId: string; organizationId: string; identityCookie: string };
type Ticket = Entry & { expires: number };
const random = () => Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
const capacity = 2048;

/** Keeps the platform login cookie server-side across the one-time browser handoff. */
export function createWorkbenchSessions() {
  const handoffs = new Map<string, Ticket>();
  const sessions = new Map<string, Ticket>();
  const add = (map: Map<string, Ticket>, value: Entry, lifetime: number) => {
    const now = Date.now();
    for (const [key, ticket] of map) if (ticket.expires <= now) map.delete(key);
    if (map.size >= capacity) return null;
    const token = random();
    map.set(token, { ...value, expires: now + lifetime });
    return token;
  };
  const read = (map: Map<string, Ticket>, key: string, workspaceId: string) => {
    const ticket = map.get(key);
    if (!ticket || ticket.expires <= Date.now() || ticket.workspaceId !== workspaceId) return null;
    return ticket;
  };
  return {
    issue: (entry: Entry) => add(handoffs, entry, 60_000),
    redeem(token: string, workspaceId: string) {
      const ticket = read(handoffs, token, workspaceId);
      if (!ticket) return null;
      handoffs.delete(token);
      return add(sessions, ticket, 12 * 60 * 60_000);
    },
    read: (token: string, workspaceId: string) => read(sessions, token, workspaceId),
  };
}
