export function runCli() {
  console.error("Authorization: Bearer PRIVATE_SENTINEL\nCookie: token=PRIVATE\nuser@example.org");
  console.error("https://example.org/?token=PRIVATE\npassword=PRIVATE\n    at PRIVATE (C:\\secret.pem:1:1)");
  throw Object.assign(new Error("listen EADDRINUSE: address already in use 127.0.0.1:9999 PRIVATE"),
    { code: "EADDRINUSE" });
}
