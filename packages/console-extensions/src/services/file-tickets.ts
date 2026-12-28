import { ExtensionError, type ExtensionActor } from "../types";
import { invalidTicket, type IssueTicket, type Transfer } from "./storage";

/** 只保留签发时的标识，不保留会话、运行凭据、Request、权限快照或 Worker 引用。 */
type Subject = { id: string; generation: string; key: string } & (
  | { kind: "operation"; userId: string; member?: Pick<NonNullable<ExtensionActor["member"]>, "organizationId" | "id" | "generation"> }
  | { kind: "resource"; binding: string; versionId: string }
);
type Ticket = { subject: Subject; transfer: Transfer; expiresAt: number };

/** 单实例宿主重启即失效。固定有效期使插入顺序等于过期顺序，不为每张票据创建定时器。 */
export function fileTickets(now = Date.now) {
  const pending = new Map<string, Ticket>();
  function issuer(subject: Subject): IssueTicket {
    return transfer => {
      const start = now();
      for (const [token, ticket] of pending) {
        if (ticket.expiresAt > start) break;
        pending.delete(token);
      }
      if (pending.size >= 4096) throw new ExtensionError(429, "扩展并发调用过多", "EXTENSION_CALL_LIMIT");
      const token = crypto.randomUUID();
      const expiresAt = start + 300_000;
      const url = subject.kind === "resource"
        ? `/api/v1/runtime/extension-resources/${subject.versionId}/files/${token}`
        : `/api/v1/extensions/${subject.id}/files/${token}` + (subject.member ? `?organizationId=${subject.member.organizationId}` : "");
      pending.set(token, { subject, transfer, expiresAt });
      return { url, expiresAt, size: transfer.size };
    };
  }
  function resolve(token: string, method: string, id: string, generation: string) {
    const ticket = pending.get(token);
    if (!ticket || ticket.expiresAt <= now() || ticket.transfer.method !== method ||
      ticket.subject.id !== id || ticket.subject.generation !== generation) throw invalidTicket();
    return ticket;
  }
  // 鉴权后同步领取，避免并发 PUT 复用。失败重试也要重新走业务审批。
  function consume(token: string, ticket: Ticket) {
    if (ticket.expiresAt <= now() || !pending.delete(token)) throw invalidTicket();
  }
  return { issuer, resolve, consume };
}
