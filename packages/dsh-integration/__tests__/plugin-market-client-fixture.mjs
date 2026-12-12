import { createElement as h } from "react";
import { registerMarket } from "../image/plugins/client.mjs";
import { apiData } from "../image/api.mjs";
export { inject } from "../image/plugins/client.mjs";

/** Controlled D3 adapter for the native browser probe. It never invokes package management. */
export function apply(ctx) {
  registerMarket(ctx, {
    actions: {
      async install() {
        await fetch("/api/v1/workbench/plugins/__probe/dispatch", { method: "POST" });
        throw new Error("Fixture Host receipt unavailable");
      },
      async resolveManaged(pkg, signal) {
        if (pkg.name !== "@mothership/dsh-plugins") return null;
        const response = await fetch("/api/v1/workbench/plugins/__probe/ledger", { cache: "no-store", signal });
        if (!response.ok) throw { status: response.status };
        return apiData(await response.json(), response);
      },
      Controls: () => h("span", null, "账本操作探针"),
    },
  });
}
