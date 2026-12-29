import { networkInterfaces } from "node:os";
import { prepareRelay } from "./probe-runtime.mjs";

// Offline image probes exercise the staged plugins without a release service or a real instance key.
const { MOTHERSHIP_RELAY_KEY: relayKey, ...environment } = process.env;
const address = Object.values(networkInterfaces()).flat().find(entry => entry?.family === "IPv4" && !entry.internal)?.address;
let runtime;
async function launch() {
  runtime = await prepareRelay({ relayKey, environment, dsh: environment.MOTHERSHIP_RELAY_FIXTURE_SCRIPT, verify: false, restartProbe: async () => {
    await runtime.close();
    await launch();
  } });
  await runtime.start(environment.MS_BUILD_CATALOG ? "127.0.0.1" : address ?? "127.0.0.1", 3080);
}
process.once("SIGTERM", async () => { await runtime?.close(); process.exit(0); });
await launch();
