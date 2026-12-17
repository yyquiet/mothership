import { translatedText, useT } from "./i18n";
import { Modal, message } from "antd";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { createPageLeaveRegistry, type PageLeaveRegistry, type PageLeaveState } from "./page-leave";

type LeavePrompt = { title?: ReactNode; content?: ReactNode; okText?: ReactNode; cancelText?: ReactNode };
type PageLeaveContextValue = { registry: PageLeaveRegistry; requestLeave: (prompt?: LeavePrompt) => Promise<boolean> };
const PageLeaveContext = createContext<PageLeaveContextValue | null>(null);

/** Protects application transitions and hard reloads while work surfaces have unsaved or pending work. */
export function PageLeaveProvider({ children }: { children: ReactNode }) {
  const t = useT();
  const [registry] = useState(createPageLeaveRegistry);
  const [modal, modalHolder] = Modal.useModal();
  const [messages, messageHolder] = message.useMessage();
  const requestLeave = useCallback(async (prompt?: LeavePrompt) => {
    if (registry.status().pending) {
      void messages.warning(t("common.submittingWaitBeforeLeaving"));
      return false;
    }
    return registry.request(() => new Promise<boolean>(resolve => {
      let allowed = false;
      modal.confirm({ title: prompt?.title ?? translatedText("common.discardUnsavedChanges"), content: prompt?.content ?? translatedText("common.leavingDiscardsUnsavedInput"),
        okText: prompt?.okText ?? translatedText("common.discardAndLeave"), cancelText: prompt?.cancelText ?? translatedText("common.keepEditing"), okButtonProps: { danger: true },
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
