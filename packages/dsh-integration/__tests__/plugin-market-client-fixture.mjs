import { registerMarket } from "../image/plugins/client.mjs";
export { inject } from "../image/plugins/client.mjs";

/** Supplies only a controlled D3 boundary for the native tab/action probe. No package manager calls. */
export function apply(ctx) {
  registerMarket(ctx, {
    actions: {
      async install() {
        throw new Error("Fixture Host receipt unavailable");
      },
      async resolveManaged(pkg) {
        return pkg.name === "@mothership/dsh-plugins" ? { observed: "running", policy: "allowed" } : null;
      },
    },
  });
}
