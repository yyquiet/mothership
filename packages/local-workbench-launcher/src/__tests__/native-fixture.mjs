import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const token = randomUUID();
let auth;
const ttl = process.env.MOTHERSHIP_TEST_DSH_COOKIE_SECONDS;
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
export function runCli() {
  createServer((request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  if (url.searchParams.get("token") === token) {
    auth = "dsh-auth-fixture=" + randomUUID();
    response.writeHead(303, { "Set-Cookie": ttl ? auth + "; Max-Age=" + ttl : auth, Location: "/" }).end();
  }
  else if (request.headers.cookie === auth && url.pathname === "/node-report")
    response.end(JSON.stringify({ execArgv: process.execArgv, excludeNetwork: process.report.excludeNetwork }));
  else if (request.headers.cookie === auth && url.pathname === "/")
    response.end("@deepseek-ai/dsh-client-ui-directory-picker-browse");
  else if (request.headers.cookie === auth) response.end(JSON.stringify({
    home: process.env.DSH_HOME, agents: process.env.DSH_AGENTS_HOME, project: process.cwd(),
  }));
  else response.writeHead(403).end();
}).listen(port, "127.0.0.1", () => {
  console.log("dsh web: http://127.0.0.1:" + port + "/?token=" + token);
});
}
