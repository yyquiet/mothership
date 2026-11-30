import { Modal, message } from "antd";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { createPageLeaveRegistry, type PageLeaveRegistry, type PageLeaveState } from "./page-leave";

type LeavePrompt = { title?: string; content?: string; okText?: string; cancelText?: string };
type PageLeaveContextValue = { registry: PageLeaveRegistry; requestLeave: (prompt?: LeavePrompt) => Promise<boolean> };
const PageLeaveContext = createContext<PageLeaveContextValue | null>(null);

/** Protects application transitions and hard reloads while work surfaces have unsaved or pending work. */
export function PageLeaveProvider({ children }: { children: ReactNode }) {
  const [registry] = useState(createPageLeaveRegistry);
  const [modal, modalHolder] = Modal.useModal();
  const [messages, messageHolder] = message.useMessage();
  const requestLeave = useCallback(async (prompt?: LeavePrompt) => {
    if (registry.status().pending) {
      void messages.warning("正在提交，请等待完成后再离开。");
      return false;
    }
    return registry.request(() => new Promise<boolean>(resolve => {
      let allowed = false;
      modal.confirm({ title: prompt?.title ?? "放弃本次未保存的修改？", content: prompt?.content ?? "离开后，本次尚未保存的输入将丢失。",
        okText: prompt?.okText ?? "放弃修改并离开", cancelText: prompt?.cancelText ?? "继续编辑", okButtonProps: { danger: true },
        onOk: () => { allowed = true; }, onCancel: () => { allowed = false; },
        // Keep the shared lock until the closing dialog is gone, including its exit animation.
        afterClose: () => resolve(allowed) });
    }));
  }, [messages, modal, registry]);
  useEffect(() => {
    function beforeUnload(event: BeforeUnloadEvent) {
      const state = registry.status();
      if (state.dirty || state.pending) { event.preventDefault(); event.returnValue = ""; }
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [registry]);
  const value = useMemo(() => ({ registry, requestLeave }), [registry, requestLeave]);
  return <PageLeaveContext.Provider value={value}>{children}{modalHolder}{messageHolder}</PageLeaveContext.Provider>;
}

/** Requests one discard decision before an organization switch, logout or router transition. */
export function usePageLeaveGuard() {
  const context = useContext(PageLeaveContext);
  if (!context) throw new Error("Page leave protection requires ThemeProvider");
  return { requestLeave: context.requestLeave };
}

/** Registers only open drawers; stale or temporarily hidden work surfaces do not block navigation. */
export function usePageLeaveRegistration(open: boolean, state: PageLeaveState) {
  const context = useContext(PageLeaveContext);
  const id = useId();
  const registry = context?.registry;
  useEffect(() => {
    if (!registry || !open) return;
    registry.register(id, state);
    return () => registry.unregister(id);
  }, [registry, id, open, state.dirty, state.pending, state.confirming]);
  return () => registry?.isConfirming() ?? false;
}
