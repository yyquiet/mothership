import type { LocalBinding } from "@mothership/workbenches";
import type { WorkbenchLoginAnchor } from "@mothership/identity";

type Entry = { workspaceId: string; organizationId: string; userId?: string; identityCookie: string; login?: WorkbenchLoginAnchor; localBinding?: LocalBinding };
type Expiring = { expires: number };
type Ticket = Entry & Expiring;
type Proof = { session: string; uploadId: string } & Expiring;
const random = () => Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
const capacity = 2048;
const hostLabel = (entry: Entry) => entry.localBinding ? "l-" + entry.localBinding.originId : entry.workspaceId;

/** Keeps the platform login cookie server-side across the one-time browser handoff. */
export function createWorkbenchSessions(now = Date.now) {
  const handoffs = new Map<string, Ticket>();
  const sessions = new Map<string, Ticket>();
  const proofs = new Map<string, Proof>();
  function add<T extends Expiring>(map: Map<string, T>, value: T) {
    for (const [key, ticket] of map) if (ticket.expires <= now()) map.delete(key);
    if (map.size >= capacity) return null;
    const token = random();
    map.set(token, value);
    return token;
  }
  const read = (map: Map<string, Ticket>, key: string, workspaceId: string) => {
    const ticket = map.get(key);
    if (!ticket || ticket.expires <= now() || hostLabel(ticket) !== workspaceId) return null;
    return ticket;
  };
  return {
    issue: (entry: Entry) => add(handoffs, { ...entry, expires: now() + 60_000 }),
    pending: (token: string, host: string) => read(handoffs, token, host),
    redeem(token: string, workspaceId: string) {
      const ticket = read(handoffs, token, workspaceId);
      if (!ticket) return null;
      handoffs.delete(token);
      return add(sessions, { ...ticket, expires: now() + 12 * 60 * 60_000 });
    },
    read: (token: string, workspaceId: string) => read(sessions, token, workspaceId),
    /** The reference can authorize repeated checks of exactly one upload under its original login. */
    issueProof(session: string, workspaceId: string, uploadId: string) {
      if (!read(sessions, session, workspaceId)) return null;
      return add(proofs, { session, uploadId, expires: now() + 600_000 });
    },
    /** Release an unused slot only for the original issuing workbench session. */
    releaseProof(session: string, proofId: string) {
      if (proofs.get(proofId)?.session === session) proofs.delete(proofId);
    },
    proofSession(proofId: string, workspaceId: string, uploadId: string, originId?: string) {
      const proof = proofs.get(proofId);
      if (!proof || proof.expires <= now() || proof.uploadId !== uploadId) return null;
      return read(sessions, proof.session, originId ? "l-" + originId : workspaceId);
    },
  };
}
