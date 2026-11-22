/** Exchanges the launch token on the local DSH listener without exposing it to the browser. */
export async function exchangeDshSession(upstream, token, signal) {
  const root = new URL("/", upstream);
  root.searchParams.set("token", token);
  const response = await fetch(root, { redirect: "manual", signal });
  const cookie = response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  await response.body?.cancel();
  if (response.status !== 303 || !cookie.startsWith("dsh-auth-")) throw new Error("DSH refused the launch token");
  return cookie;
}
