import type { WorkbenchLoginAnchor } from "@mothership/identity";
import type { ActiveDevice, createWorkbenchesModule, LocalBinding, LocalRuntimeRelease } from "@mothership/workbenches";
import { dshUpdateError, readDshUpdateRequest, restartUnknown, serveDshUpdate } from "./cloud-update";
import type { createLocalTransport } from "./local-transport";

type Authorize = ReturnType<typeof createWorkbenchesModule>["catalog"]["authorizeRuntime"];
type Runtime = ReturnType<typeof createLocalTransport>["runtime"];
const unavailable = () => dshUpdateError(503, "RELAY_UNREACHABLE");
const denied = () => dshUpdateError(401, "WORKSPACE_UNAVAILABLE");

/** Pin the browser's exact login and the control connection throughout a diagnostic, confirmation or restart. */
export async function serveLocalRuntime({
  request, binding, anchor, device, current, live, authorize, runtime, release, restart,
}: {
  request: Request; binding: LocalBinding; anchor: WorkbenchLoginAnchor; device: ActiveDevice | null;
  current: () => boolean; live: () => boolean; authorize: Authorize; runtime: Runtime; release?: LocalRuntimeRelease; restart: boolean;
}) {
  const verify = async () => await authorize(binding, anchor) && live();
  let restartSent = false;
  const command = async (action: "diagnostic" | "update" | "restart", timeout: number, body?: unknown) => {
    let response: Promise<Response> | undefined;
    // Start the write under the session and binding locks. Release them before waiting for its acknowledgement.
    const allowed = await authorize(binding, anchor, () => {
      if (!live() || !device || !current() || action === "update" && device.runtimeSigned === false) return;
      if (action === "restart") restartSent = true;
      response = runtime(device, action, timeout, request.signal, body).catch(unavailable);
    });
    if (!allowed || !live()) return denied();
    return response ?? unavailable();
  };
  try {
    if (!device && (restart || release)) return unavailable();
    if (restart) {
      if (device?.runtimeApi !== 1) {
        if (!await verify()) return denied();
        if (!current()) return unavailable();
        return Response.json({ code: "DSH_STATE", params: { reason: "LAUNCHER_OUTDATED" }, error: "当前启动器不支持远程重启，请在原设备上更新启动器。" }, { status: 409 });
      }
      const deadline = Date.now() + 55_000;
      const accepted = await command("restart", 5000);
      if (accepted.status === 401 || !await verify()) return denied();
      if (accepted.status === 409) return dshUpdateError(409, "BUSY");
      if (!restartSent) return unavailable();
      if (!current() || accepted.status !== 202) return restartUnknown();
      while (Date.now() < deadline) {
        const status = await command("diagnostic", 3000);
        if (status.status === 401) return denied();
        const dsh = status.status === 200 ? (await status.json())?.dsh : undefined;
        if (dsh !== "starting" || !current()) {
          if (!await verify()) return denied();
          if (!current()) return restartUnknown();
          if (dsh === "ready") return new Response(null, { status: 204 });
          if (dsh === "failed") return dshUpdateError(503, "START_FAILED");
          return restartUnknown();
        }
        await Bun.sleep(500);
      }
      if (!await verify()) return denied();
      return dshUpdateError(504, "RELAY_UNREACHABLE");
    }
    if (!release || device?.runtimeApi !== 1 || device.runtimeSigned === false) {
      if (!await verify()) return denied();
      if (!current()) return unavailable();
      return request.method === "GET" ? Response.json(null, { headers: { "Cache-Control": "no-store" } })
        : dshUpdateError(404, "WORKSPACE_UNAVAILABLE");
    }
    const confirm = request.method === "POST" ? await readDshUpdateRequest(request) : undefined;
    if (confirm instanceof Response) return confirm;
    return serveDshUpdate({
      workspaceId: binding.workspaceId, instanceId: binding.originId, release, confirm, verify, connected: current,
      relay: (_path, method, timeout, body) => command(method === "GET" ? "diagnostic" : "update", timeout, body),
    });
  } catch { return restartSent ? restartUnknown() : unavailable(); }
}
