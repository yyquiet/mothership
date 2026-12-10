import { pathToFileURL } from "node:url";

// The native DSH listener lives in this same process. If its supervisor crashes, the private IPC
// pipe closes and the listener exits instead of leaving a second process with the instance's home.
if (!process.connected) throw new Error("A supervisor is required to start native DSH.");
process.on("disconnect", () => {
  setTimeout(() => process.exit(1), 5000).unref();
  process.kill(process.pid, "SIGTERM");
});

const [entry, ...args] = process.argv.slice(2);
process.argv = [process.execPath, entry, ...args];
const native = await import(pathToFileURL(entry));
// The installed DSH bin calls runCli itself only when it is the main module.
await native.runCli();
