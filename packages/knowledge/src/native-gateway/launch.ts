/** Completes native OIDC in a same-origin frame before opening one validated library; never reads native tokens. */
export function nativeLibraryLaunch(id: string, consoleOrigin: string, secure = false) {
  const target = "/platform/knowledge-bases/" + encodeURIComponent(id);
  const nonce = crypto.randomUUID();
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>打开知识库</title></head><body>
<p role="status" id="status">正在登录并打开知识库…</p><button id="retry" hidden>重试</button>
<iframe id="login" title="WeKnora 登录" hidden referrerpolicy="no-referrer"></iframe>
<script nonce="${nonce}">
const target = ${JSON.stringify(target)};
const launchId = ${JSON.stringify(nonce)};
const frame = document.getElementById('login');
const status = document.getElementById('status');
const retry = document.getElementById('retry');
let timer;
function start() {
  clearInterval(timer);
  retry.hidden = true;
  status.textContent = '正在登录并打开知识库…';
  const expires = Date.now() + 45000;
  const inspect = () => {
    const outcome = document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith('ms_knowledge_result='));
    if (outcome === 'ms_knowledge_result=' + launchId + ':error') {
      clearInterval(timer);
      status.textContent = '本次登录失败。请确认平台登录和原生空间权限后重试。';
      retry.hidden = false;
      return;
    }
    try {
      const current = frame.contentWindow.location;
      if (outcome === 'ms_knowledge_result=' + launchId + ':success' && current.origin === location.origin && (current.pathname === '/platform/knowledge-bases' || current.pathname === '/platform/knowledge-bases/')) {
        clearInterval(timer);
        document.cookie = 'ms_knowledge_result=; Path=/mothership/knowledge/; Max-Age=0; SameSite=Lax';
        location.replace(target);
        return;
      }
    } catch { /* OIDC briefly navigates through the platform origin. */ }
    if (Date.now() >= expires) {
      clearInterval(timer);
      status.textContent = '未能完成登录。请确认平台登录和原生空间权限后重试。';
      retry.hidden = false;
    }
  };
  frame.onload = inspect;
  frame.src = '/api/v1/auth/oidc/start';
  timer = setInterval(inspect, 150);
}
retry.onclick = () => location.reload();
start();
</script></body></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
    "Set-Cookie": `ms_knowledge_launch=${nonce}; Path=/api/v1/auth/oidc/callback; HttpOnly; SameSite=Lax; Max-Age=90${secure ? "; Secure" : ""}`,
    "Referrer-Policy": "no-referrer", "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; frame-src 'self' ${consoleOrigin}; frame-ancestors 'self'; base-uri 'none'` } });
}
