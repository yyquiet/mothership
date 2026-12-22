import { appendFile, readFile } from "node:fs/promises";
import { runCli as serve } from "./native-fixture.mjs";

export async function runCli() {
  const previous = await readFile("starts", "utf8").catch(() => "");
  await appendFile("starts", process.pid + "\n");
  const mode = process.env.MOTHERSHIP_TEST_STARTUP;
  if (mode === "exit") throw new Error("PRIVATE_SENTINEL");
  if (mode === "retry" && previous) {
    // A second launch must not overlap the instance's first native process.
    try { process.kill(Number(previous.trim()), 0); }
    catch (error) { if (error.code === "ESRCH") return serve(); }
    throw new Error("Previous native process is still alive");
  }
  if (mode === "plugins") {
    const { createServer } = await import("node:http");
    const port = Number(process.argv.at(-1));
    createServer((request, response) => {
      if (request.url.includes("?token=")) response.writeHead(303, { "Set-Cookie": "dsh-auth-test=PRIVATE_SENTINEL" });
      response.end("PRIVATE_SENTINEL");
    }).listen(port, "127.0.0.1", () => console.log("dsh web: http://127.0.0.1:" + port + "/?token=PRIVATE_SENTINEL"));
    return;
  }
  setInterval(() => {}, 1000);
}
