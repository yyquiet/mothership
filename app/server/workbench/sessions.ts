import type { LocalBinding } from "@mothership/workbenches";
import type { WorkbenchLoginAnchor } from "@mothership/identity";

type Entry = { workspaceId: string; organizationId: string; userId?: string; identityCookie: string; login?: WorkbenchLoginAnchor; localBinding?: LocalBinding };
type Expiring = { expires: number };
type Ticket = Entry & Expiring;
type Proof = { session: string; uploadId: string } & Expiring;
const random = () => Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
const hostLabel = (entry: Entry) => entry.localBinding ? "l-" + entry.localBinding.originId : entry.workspaceId;

/** Keeps the platform login cookie server-side across the one-time browser handoff. */
export function createWorkbenchSessions(now = Date.now, capacity = 2048) {
  const handoffs = new Map<string, Ticket>();
  function available<T extends Expiring>(map: Map<string, T>) {
    const at = now();
    for (const [key, ticket] of map) if (ticket.expires <= at) map.delete(key);
    return map.size < capacity;
  }
  function add<T extends Expiring>(map: Map<string, T>, value: T) {
    if (!available(map)) return null;
    const token = random();
    map.set(token, value);
    return token;
  }
  const read = (map: Map<string, Ticket>, key: string, workspaceId: string) => {
    const ticket = map.get(key);
    if (!ticket || ticket.expires <= now() || hostLabel(ticket) !== workspaceId) return null;
    return ticket;
  };

  // Browser cookies and internal direct keys have separate budgets and lookup namespaces.
  function pool() {
    const sessions = new Map<string, Ticket>();
    const proofs = new Map<string, Proof>();
    return {
      available: () => available(sessions),
      create(entry: Entry, expires: number) { return add(sessions, { ...entry, expires }); },
      revoke(key: string) { sessions.delete(key); },
      read: (token: string, workspaceId: string) => read(sessions, token, workspaceId),
      issueProof(session: string, workspaceId: string, uploadId: string) {
        if (!read(sessions, session, workspaceId)) return null;
        return add(proofs, { session, uploadId, expires: now() + 600_000 });
      },
      releaseProof(session: string, proofId: string) {
        if (proofs.get(proofId)?.session === session) proofs.delete(proofId);
      },
      proofSession(proofId: string, host: string, uploadId: string) {
        const proof = proofs.get(proofId);
        if (!proof || proof.expires <= now() || proof.uploadId !== uploadId) return null;
        return read(sessions, proof.session, host);
      },
    };
  }
  const direct = pool(), relay = pool();
  return {
    direct,
    read: relay.read,
    issueProof: relay.issueProof,
    releaseProof: relay.releaseProof,
    issue: (entry: Entry) => relay.available() ? add(handoffs, { ...entry, expires: now() + 60_000 }) : null,
    pending: (token: string, host: string) => read(handoffs, token, host),
    redeem(token: string, workspaceId: string) {
      const ticket = read(handoffs, token, workspaceId);
      if (!ticket) return null;
      const session = relay.create(ticket, now() + 12 * 60 * 60_000);
      if (session) handoffs.delete(token);
      return session;
    },
    /** A plugin callback carries only its proof, so resolve it against the original issuing pool. */
    proofSession(proofId: string, workspaceId: string, uploadId: string, originId?: string) {
      const host = originId ? "l-" + originId : workspaceId;
      return relay.proofSession(proofId, host, uploadId) ?? direct.proofSession(proofId, host, uploadId);
    },
  };
}
