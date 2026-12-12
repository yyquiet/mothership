import { expect, test } from "bun:test";
import { createKnowledgeNativeGateway } from "../index";
import { Script } from "node:vm";
const id = "9b541cf8-46c3-4f90-9917-fd98ed834491";
function gateway(role: "admin" | "member" | "anonymous" = "admin") {
  return createKnowledgeNativeGateway({serviceKey:"server-only-key",consoleOrigin:"http://localhost:39225",nativeOrigin:"http://localhost:39980",oidcEnabled:true,
    identity:{actor:async()=>role==="anonymous"?null:{userId:"user",email:"admin@example.test",platformAdmin:role==="admin",permissions:role==="admin"?{"knowledge.native":"all"}:undefined}}});
}
test("native launch is a protected same-origin login bridge bound to one library", async () => {
  const response=await gateway().handle(new Request("http://localhost/api/knowledge-native/open/"+id));
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toContain("text/html");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'self'");
  expect(response.headers.getSetCookie().join(";")).toContain("ms_knowledge_launch=");
  expect(response.headers.getSetCookie().join(";")).toContain("HttpOnly");
  const html=await response.text();
  expect(html).toContain("/platform/knowledge-bases/"+id);
  expect(html).toContain("/api/v1/auth/oidc/start");
  expect(html).not.toContain("server-only-key");
  expect(html).not.toContain("localStorage");
});
test("native launch requires a current platform administrator and rejects arbitrary redirect targets",async()=>{
  expect((await gateway("anonymous").handle(new Request("http://localhost/api/knowledge-native/open/"+id))).status).toBe(401);
  expect((await gateway("member").handle(new Request("http://localhost/api/knowledge-native/open/"+id))).status).toBe(403);
  const response=await gateway().handle(new Request("http://localhost/api/knowledge-native/open/https%3A%2F%2Fevil.example"));
  expect(response.status).toBe(404);
});
test("the launch page waits across cross-origin OIDC navigation and redirects only after native login", async () => {
  const response = await gateway().handle(new Request("http://localhost/api/knowledge-native/open/" + id));
  const script = (await response.text()).match(/<script[^>]*>([\s\S]*?)<\/script>/)?.[1];
  const nonce = response.headers.getSetCookie().join(";").match(/ms_knowledge_launch=([a-f0-9-]+)/)?.[1];
  expect(nonce).toBeDefined();
  expect(script).toBeDefined();
  let inspect: (() => void) | undefined;
  let current: { origin: string; pathname: string } | null = null;
  const frame = { contentWindow: { get location() { if (!current) throw new Error("cross origin"); return current; } }, onload: undefined, src: "" };
  const elements = { login: frame, status: { textContent: "" }, retry: { hidden: true, onclick: undefined } };
  const destinations: string[] = [];
  const document = { cookie: "", getElementById: (key: keyof typeof elements) => elements[key] };
  new Script(script!).runInNewContext({ Date, document,
    location: { origin: "http://localhost:39980", replace: (path: string) => destinations.push(path) },
    setInterval: (callback: () => void) => { inspect = callback; return 1; }, clearInterval: () => {} });
  inspect!(); expect(destinations).toEqual([]);
  current = { origin: "http://localhost:39225", pathname: "/api/auth/oauth2/authorize" };
  inspect!(); expect(destinations).toEqual([]);
  current = { origin: "http://localhost:39980", pathname: "/platform/knowledge-bases" };
  inspect!(); expect(destinations).toEqual([]);
  document.cookie = "ms_knowledge_result=" + nonce + ":success";
  inspect!(); expect(destinations).toEqual(["/platform/knowledge-bases/" + id]);
});

test("an OIDC error cannot reuse an older native session to open the requested library", async () => {
  const response = await gateway().handle(new Request("http://localhost/api/knowledge-native/open/" + id));
  const nonce = response.headers.getSetCookie().join(";").match(/ms_knowledge_launch=([a-f0-9-]+)/)?.[1];
  const script = (await response.text()).match(/<script[^>]*>([\s\S]*?)<\/script>/)![1]!;
  const state = { textContent: "" }, retry = { hidden: true };
  let inspect: (() => void) | undefined;
  const destinations: string[] = [];
  new Script(script).runInNewContext({ Date, document: { cookie: "ms_knowledge_result=" + nonce + ":error", getElementById: (key: string) => key === "status" ? state : key === "retry" ? retry : { contentWindow: { location: { origin: "http://localhost:39980", pathname: "/platform/knowledge-bases" } } } },
    location: { origin: "http://localhost:39980", replace: (path: string) => destinations.push(path) },
    setInterval: (callback: () => void) => { inspect = callback; return 1; }, clearInterval: () => {} });
  inspect!(); expect(destinations).toEqual([]); expect(retry.hidden).toBe(false); expect(state.textContent).toContain("登录");
});
