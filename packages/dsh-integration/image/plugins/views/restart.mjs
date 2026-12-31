import { createElement as h, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { displayLocale, subscribeLocale } from "../../locale.mjs";
import { RestartDialog } from "../../workbench/restart.mjs";

// 只重试提示前的只读查询。鉴权失败、无效响应及用户确认后的请求均不重放。
const retryDelays = [1000, 2000, 4000];
function restartRetryDelay(error, attempt) {
  if (error?.status === 401 || error?.status === 403) return;
  if (error?.transport || error?.name === "TimeoutError" || error instanceof TypeError ||
      error?.error === "runtime-unavailable" || error?.status === 408 || error?.status === 429 || error?.status >= 500)
    return retryDelays[attempt];
}

/** 原生变更事件只负责唤醒检查，是否提示和确认后能否重启均以当前 Host 的待生效操作为准。 */
export function PluginRestartPrompt({ api, actions, connection, remote }) {
  useSyncExternalStore(subscribeLocale, displayLocale);
  const [prompt, setPrompt] = useState(null);
  const shown = useRef(new Set());
  useEffect(() => {
    let timer, request, bound = false, failures = 0;
    const generation = connection.generation;
    function schedule() {
      clearTimeout(timer);
      request?.abort();
      failures = 0;
      if (document.hidden || !navigator.onLine || !generation.getSnapshot()) return;
      // 安装、启用会连续发出变更事件，并且早于 Host 账本落盘。合并检查，不新增周期轮询。
      timer = setTimeout(check, 300);
    }
    // 原生引导和设置也会占用键盘焦点，先等当前弹窗关闭再复核，不叠放确认框。
    function deferForDialog() {
      if (!document.querySelector('dialog[open], [aria-modal="true"]')) return false;
      timer = setTimeout(check, 1000);
      return true;
    }
    async function check() {
      const id = generation.getSnapshot()?.id;
      if (id == null || document.hidden || !navigator.onLine || deferForDialog()) return;
      const controller = new AbortController();
      request = controller;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
      try {
        if (!bound) {
          await api.installed(signal);
          bound = true;
        }
        const operations = await actions.pendingRestarts(signal);
        if (signal.aborted || !operations.some(operation => !shown.current.has(operation.id)) || deferForDialog()) return;
        const displayed = new Set(operations.map(operation => operation.id));
        const target = { binding: api.currentBinding(), plugins: operations };
        shown.current = displayed;
        const verifyPlugins = async signal => {
          const latest = await actions.pendingRestarts(AbortSignal.any([signal, AbortSignal.timeout(10000)]));
          if (signal.aborted || generation.getSnapshot()?.id !== id) return false;
          // 一次重启会应用整批更改。增减、换版都须重新确认，不能把仍有效的项当成用户已取消。
          if (latest.length === displayed.size && latest.every(operation => displayed.has(operation.id))) return true;
          if (latest.length) {
            shown.current = new Set();
            schedule();
          }
          return false;
        };
        setPrompt(previous => previous ?? { target, verifyPlugins });
      } catch (error) {
        // 新事件或卸载取消的旧请求不能再安排定时器；单次超时则允许有限退避。
        if (controller.signal.aborted) return;
        const delay = error?.error === "busy" ? 1000 : restartRetryDelay(error, failures++);
        if (delay !== undefined) timer = setTimeout(check, delay);
      }
    }
    const unsubscribe = generation.subscribe(schedule);
    const stop = remote.$on("plugin-manager/changed", schedule);
    document.addEventListener("visibilitychange", schedule);
    window.addEventListener("online", schedule);
    schedule();
    return () => {
      clearTimeout(timer);
      request?.abort();
      unsubscribe();
      stop();
      document.removeEventListener("visibilitychange", schedule);
      window.removeEventListener("online", schedule);
    };
  }, [api, actions, connection, remote]);
  return prompt && h(RestartDialog, { ...prompt, onClose: () => setPrompt(null) });
}
