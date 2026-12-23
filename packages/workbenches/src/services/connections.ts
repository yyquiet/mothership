import type { DshState } from "../../contracts";
import type { ActiveDevice, LocalBinding } from "./types";

type Peer = { send(frame: string): void; close(code: number, reason: string): void };
const heartbeatSeconds = 15;

/** Owns controls and their abort signals on this gateway process. */
export function createConnections(verify: (device: ActiveDevice, at: Date, persist: boolean) => Promise<boolean>) {
  const entries = new Map<string, { device: ActiveDevice; controller: AbortController; peer: Peer; lastHeartbeat: number; lastPersisted?: number }>();
  type Entry = NonNullable<ReturnType<typeof entries.get>>;
  function remove(entry: Entry, code?: number, reason?: string) {
    if (entries.get(entry.device.workspaceId) !== entry) return;
    entries.delete(entry.device.workspaceId);
    entry.controller.abort();
    if (code !== undefined) entry.peer.close(code, reason ?? "");
  }
  return {
    attach(binding: LocalBinding, peer: Peer): ActiveDevice {
      const previous = entries.get(binding.workspaceId);
      if (previous) remove(previous, 1012, "replaced");
      const controller = new AbortController();
      const device: ActiveDevice = { ...binding, connectionId: crypto.randomUUID(), signal: controller.signal, dshState: "unknown", send: frame => peer.send(frame) };
      entries.set(binding.workspaceId, { device, controller, peer, lastHeartbeat: Date.now() });
      return device;
    },
    current(id: string): ActiveDevice | null {
      const entry = entries.get(id);
      return entry && Date.now() - entry.lastHeartbeat < heartbeatSeconds * 3000 ? entry.device : null;
    },
    detach(device: ActiveDevice) {
      const current = entries.get(device.workspaceId);
      if (current?.device === device) remove(current);
    },
    revoke(binding: Pick<LocalBinding, "workspaceId" | "credentialEpoch">) {
      const current = entries.get(binding.workspaceId);
      if (current?.device.credentialEpoch === binding.credentialEpoch) remove(current, 1008, "revoked");
    },
    async heartbeat(device: ActiveDevice, state: DshState, runtimeApi?: 1, runtimeSigned?: boolean, direct?: ActiveDevice["direct"], launcherVersion?: string) {
      const current = entries.get(device.workspaceId);
      if (current?.device !== device) return false;
      const at = new Date();
      const persist = current.lastPersisted === undefined || at.getTime() - current.lastPersisted >= 60_000;
      if (!await verify(device, at, persist)) {
        remove(current, 1008, "revoked");
        return false;
      }
      if (entries.get(device.workspaceId) !== current) return false;
      device.dshState = state;
      device.launcherVersion = launcherVersion;
      device.runtimeApi = runtimeApi;
      device.runtimeSigned = runtimeSigned;
      device.direct = direct;
      current.lastHeartbeat = Math.max(current.lastHeartbeat, at.getTime());
      if (persist) current.lastPersisted = at.getTime();
      return true;
    },
    sweep() {
      for (const entry of entries.values()) {
        if (Date.now() - entry.lastHeartbeat >= heartbeatSeconds * 3000) remove(entry, 1012, "heartbeat timeout");
      }
    },
    close() {
      for (const entry of entries.values()) remove(entry, 1001, "shutdown");
    },
  };
}
