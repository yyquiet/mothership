import type { LocalBinding } from "@mothership/workbenches";
import type { WorkbenchLoginAnchor } from "@mothership/identity";

type Entry = { workspaceId: string; organizationId: string; userId?: string; identityCookie: string; login?: WorkbenchLoginAnchor; localBinding?: LocalBinding };
type Expiring = { expires: number };
export type Ticket = Entry & Expiring;
export interface RelayStore {
  /** False means the shared session budget is full. Transport failures must reject. */
  save(token: string, host: string, session: Ticket, capacity: number): Promise<boolean>;
  load(token: string, host: string): Promise<Ticket | null>;
  close(): void;
}
type Proof = { session: string; uploadId: string } & Expiring;
const random = () => Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
const hostLabel = (entry: Entry) => entry.localBinding ? "l-" + entry.localBinding.originId : entry.workspaceId;

/** Keeps the platform login cookie server-side across the one-time browser handoff. */
export function createWorkbenchSessions(now = Date.now, capacity = 2048, store?: RelayStore) {
  const handoffs = new Map<string, Ticket & { proof?: string }>();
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
  const read = <T extends Ticket>(map: Map<string, T>, key: string, workspaceId: string) => {
    const ticket = map.get(key);
    if (!ticket || ticket.expires <= now() || hostLabel(ticket) !== workspaceId) return null;
    return ticket;
  };

  // Browser cookies and internal direct keys have separate budgets and lookup namespaces.
  function pool(sessions = new Map<string, Ticket>()) {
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
  function pending(selector: string, host: string, proof: string) {
    const ticket = read(handoffs, selector, host);
    return proof && ticket?.proof === proof ? ticket : null;
  }
  const relaySessions = new Map<string, Ticket>();
  const direct = pool(), relay = pool(relaySessions);
  return {
    direct,
    async restore(token: string, host: string) {
      if (!store || !/^[\w-]{32}$/.test(token) || read(relaySessions, token, host)) return;
      const entry = await store.load(token, host);
      // Concurrent first requests must preserve object identity for in-flight binding checks.
      if (!entry || entry.expires <= now() || hostLabel(entry) !== host || relaySessions.has(token)) return;
      if (!available(relaySessions)) throw Error("Workbench session capacity reached");
      relaySessions.set(token, entry);
    },
    close: () => store?.close(),
    read: relay.read,
    issueProof: relay.issueProof,
    releaseProof: relay.releaseProof,
    issue: (entry: Entry) => relay.available() ? add(handoffs, { ...entry, expires: now() + 60_000 }) : null,
    // Rotate the console ticket before rendering anything. Neither the page nor its cookie suffices alone.
    bind(token: string, host: string) {
      const ticket = read(handoffs, token, host);
      if (!ticket || ticket.proof) return null;
      handoffs.delete(token);
      const selector = random(), proof = random();
      handoffs.set(selector, { ...ticket, proof });
      return { selector, proof };
    },
    pending,
    async redeem(selector: string, host: string, proof: string) {
      const ticket = pending(selector, host, proof);
      if (!ticket) return null;
      const { proof: _, ...entry } = ticket;
      const session = relay.create(entry, now() + 12 * 60 * 60_000);
      if (!session) return null;
      // Consume before the first await. Never deliver a cookie if the shared write failed.
      handoffs.delete(selector);
      if (store) {
        try {
          if (!await store.save(session, host, relay.read(session, host)!, capacity)) {
            relay.revoke(session);
            if (ticket.expires > now() && available(handoffs)) handoffs.set(selector, ticket);
            return null;
          }
        } catch (error) {
          relay.revoke(session);
          throw error;
        }
      }
      return session;
    },
    /** A plugin callback carries only its proof, so resolve it against the original issuing pool. */
    proofSession(proofId: string, workspaceId: string, uploadId: string, originId?: string) {
      const host = originId ? "l-" + originId : workspaceId;
      return relay.proofSession(proofId, host, uploadId) ?? direct.proofSession(proofId, host, uploadId);
    },
  };
}
