import { nativeBrowserProxy } from "./native-browser-proxy.mjs";

const container = process.argv[2];
if (!container) throw Error("Pass the name of your disposable native market probe container");
const { session, url, close } = await nativeBrowserProxy(container, 3091, "/tmp/d1-probe-session");
console.log("READY", session, url);
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, async () => {
    await close();
    process.exit(0);
  });
