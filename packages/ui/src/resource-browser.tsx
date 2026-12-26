import {
  createContext, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef,
  useState, useSyncExternalStore, type MouseEvent, type ReactNode,
} from "react";
import { Empty, Pagination, Spin } from "antd";
import { ThemeEmblem } from "./theme-emblem";
import { useT } from "./i18n";
import { useVisualTheme } from "./provider";
import { safeThemeImageUrl } from "./theme";
import "./resource-browser.css";

export type ResourceKind = "model" | "agent" | "skill" | "mcp" | "organization" | "user" | "workspace";

const glyphs: Record<ResourceKind, ReactNode> = {
  model: <><path d="m12 2 9 5v10l-9 5-9-5V7l9-5Z" /><path d="m3 7 9 5 9-5M12 12v10M7.5 4.5l9 5v5" /></>,
  agent: <><path d="M12 2 8 9l-5 5v5l6-2 3 3 3-3 6 2v-5l-5-5-4-7Z" /><path d="M12 7v6m-2 9h4" /></>,
  skill: <><path d="M3 8h18v12H3zm4 0V5h10v3M3 13h18" /><path d="M10 12h4v3h-4z" /></>,
  mcp: <><path d="m14 10-4 4m2-6 4-4 4 4-4 4M8 12l-4 4 4 4 4-4m5-13 4 4M3 17l4 4" /></>,
  organization: <><rect x="9" y="3" width="6" height="5" rx="1" /><rect x="2" y="16" width="6" height="5" rx="1" /><rect x="16" y="16" width="6" height="5" rx="1" /><path d="M12 8v4m-7 4v-4h14v4" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21v-2a8 5 0 0 1 16 0v2Z" /></>,
  workspace: <><rect x="2" y="3" width="20" height="14" rx="2" /><path d="M12 17v4m-5 0h10M6 8l2 2-2 2m5 0h4" /></>,
};

function ResourceGlyph({ kind }: { kind: ResourceKind }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" focusable="false">
      {glyphs[kind]}
    </svg>
  );
}

function ResourceArtwork({ source, fallback, panorama = false }: { source: string; fallback: ReactNode; panorama?: boolean }) {
  const [failed, setFailed] = useState(false);
  // Keep the single above-the-fold scene in the same paint as its heading.
  return failed ? fallback : <img src={source} alt="" decoding={panorama ? "sync" : "async"} onError={() => setFailed(true)}/>;
}

/** One illustration per kind, independent of resource identity or ordering. */
export const ResourceIcon = memo(function ResourceIcon({ kind, size = 40 }: { kind: ResourceKind; size?: number }) {
  const source = safeThemeImageUrl(useVisualTheme()?.assets?.[kind]);
  const fallback = <ThemeEmblem kind={kind} fallback={<ResourceGlyph kind={kind}/>}/>;
  return (
    <span className="ms-resource-icon" style={{ width: `var(--ms-resource-icon-size, ${size}px)`, height: `var(--ms-resource-icon-size, ${size}px)` }} aria-hidden="true">
      {source ? <ResourceArtwork key={source} source={source} fallback={fallback}/> : fallback}
    </span>
  );
});

function EngineeringDrawing({ kind }: { kind: ResourceKind }) {
  const source = safeThemeImageUrl(useVisualTheme()?.assets?.[kind]);
  return (
    <span className="ms-resource-drawing" aria-hidden="true">
      <svg className="ms-resource-drawing-guides" viewBox="0 0 240 160" fill="none" stroke="currentColor" focusable="false">
        <circle cx="127" cy="81" r="64" opacity=".45"/>
        <circle cx="127" cy="81" r="59" strokeDasharray="1 4"/>
        <path d="M127 9v144M41 81h177" strokeDasharray="4 5" opacity=".56"/>
        <path d="M127 12v12m0 114v12m-69-69h12m114 0h12M37 38h8m-4-4v8m159 83h8m-4-4v8"/>
      </svg>
      <span className="ms-resource-drawing-subject">
        {source ? <ResourceArtwork key={source} source={source} fallback={<ResourceGlyph kind={kind}/>}/> : <ResourceGlyph kind={kind}/>}
      </span>
    </span>
  );
}

/** Page headers use only the shared panorama, never a resource illustration. */
export function SceneIllustration() {
  const source = safeThemeImageUrl(useVisualTheme()?.assets?.scene);
  if (!source) return null;
  return <div className="ms-page-heading-scene" aria-hidden="true">
    <ResourceArtwork key={source} source={source} fallback={null} panorama/>
  </div>;
}

type ResourceTone = "success" | "warning" | "error" | "info" | "neutral";

export function StatusBadge({ tone, children }: {
  tone: ResourceTone;
  children: ReactNode;
}) {
  return <span className="ms-resource-status" data-tone={tone}>{children}</span>;
}

/** Keep the identity, scope and status slots aligned with their column labels. */
export function ResourceRowContent({ identity, scope, status }: {
  identity: ReactNode; scope: ReactNode; status: ReactNode;
}) {
  return <div className="ms-resource-row-fields">
    <div className="ms-resource-row-identity">{identity}</div>
    <div className="ms-resource-row-scope">{scope}</div>
    <div className="ms-resource-row-status">{status}</div>
  </div>;
}

/** A section of the quick inspector; extra contains only the caller's permitted actions. */
export function ResourceSection({ title, extra, children }: {
  title: ReactNode; extra?: ReactNode; children: ReactNode;
}) {
  const headingId = useId();
  return <section className="ms-resource-section" aria-labelledby={headingId}>
    <div className="ms-resource-section-heading">
      <h4 id={headingId}>{title}</h4>
      {extra != null && <div className="ms-resource-section-extra">{extra}</div>}
    </div>
    {children}
  </section>;
}

/** Tones are supplied by the resource owner for each independent readiness condition. */
export function ReadinessList({ items }: {
  items: readonly { label: ReactNode; value: ReactNode; tone: ResourceTone }[];
}) {
  return <dl className="ms-resource-readiness">
    {items.map(({ label, value, tone }, index) => <div className="ms-resource-readiness-item" data-tone={tone} key={index}>
      <dt>
        <span className="ms-resource-readiness-mark" aria-hidden="true">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" focusable="false">
            {tone === "success" ? <path d="m4 8 2.5 2.5L12 5"/> : tone === "neutral" ? <path d="M5 8h6"/> : <path d="M8 4v4m0 3.5v.5"/>}
          </svg>
        </span>
        {label}
      </dt>
      <dd>{value}</dd>
    </div>)}
  </dl>;
}

/** Separate the primary next step from secondary actions without altering their handlers or permissions. */
export function ResourceActions({ primary, children }: { primary?: ReactNode; children?: ReactNode }) {
  return <div className="ms-resource-actions">
    {primary != null && <div className="ms-resource-actions-primary">{primary}</div>}
    {children != null && <div className="ms-resource-actions-secondary">{children}</div>}
  </div>;
}

const InspectorHandoff = createContext<(() => void) | undefined>(undefined);

/** The caller supplies one body with all permitted sections and actions. */
export function ResourceInspector({ kind, title, classification, subtitle, status, children }: {
  kind: ResourceKind;
  title: ReactNode;
  classification?: ReactNode;
  subtitle?: ReactNode;
  status?: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  const handoff = useContext(InspectorHandoff);

  function handleAction(event: MouseEvent<HTMLDivElement>) {
    if (!handoff || !(event.target instanceof Element)) return;
    // Inline actions such as diagnostic retries need to keep their query observers mounted.
    const control = event.target.closest("[data-resource-handoff]");
    if (!control || !event.currentTarget.contains(control) ||
        control.closest(':disabled, [aria-disabled="true"], [aria-busy="true"], .ant-btn-loading')) return;
    // Run the clicked control first. Closing during capture can prevent its click handler from firing.
    // React then commits the business drawer or dialog after the inspector leaves the top layer.
    handoff();
  }

  return (
    <article className="ms-resource-inspector" aria-labelledby={titleId}>
      <header className="ms-resource-inspector-header">
        <div className="ms-resource-inspector-identity">
          {classification && <div className="ms-resource-classification">
            <ThemeEmblem kind={kind}/>
            {classification}
          </div>}
          <div className="ms-resource-inspector-title" id={titleId} role="heading" aria-level={3}>{title}</div>
          {subtitle != null && <div className="ms-resource-inspector-subtitle">{subtitle}</div>}
          {status != null && <div className="ms-resource-inspector-status">{status}</div>}
        </div>
        <EngineeringDrawing kind={kind}/>
      </header>
      <div className="ms-resource-inspector-body" onClick={handoff ? handleAction : undefined}>{children}</div>
    </article>
  );
}

type ResourceBrowserProps<T extends { id: string }> = {
  items: readonly T[];
  kind: ResourceKind;
  label: string;
  toolbar?: ReactNode;
  columns?: readonly [string, string, string];
  /** Business-specific empty or failure content for the structured master-detail list. */
  emptyText?: ReactNode;
  /** A controlled selection anchors the page when a resource is created outside the list. */
  selection?: { id?: string; onChange: (id: string | undefined) => void };
  pagination?: { current: number; onChange: (page: number) => void };
  loading?: boolean;
  error?: boolean;
  renderItem: (item: T) => ReactNode;
  renderInspector: (item: T) => ReactNode;
};

const compactQuery = "(max-width: 879px)";
const historyKey = "__mothershipResourceBrowser";

/** Hosts with a router supply its same-URL history writer. The standalone handbook uses native history. */
export const ResourceBrowserHistory = createContext((action: "push" | "replace", state: object) => {
  if (action === "replace") window.history.replaceState(state, "");
  else window.history.pushState(state, "");
});

/** Only identifies inspector entries. The host must still verify that the URL has not changed. */
export function isResourceBrowserEntry(state: object) {
  return Object.hasOwn(state, historyKey);
}

const isCompact = () => typeof window !== "undefined" && window.matchMedia(compactQuery).matches &&
  typeof window.HTMLDialogElement?.prototype.showModal === "function";
const serverIsCompact = () => false;

function subscribeCompact(update: () => void) {
  const query = window.matchMedia(compactQuery);
  query.addEventListener("change", update);
  return () => query.removeEventListener("change", update);
}

const ResourceRow = memo(function ResourceRow({ kind, id, current, compact, children, select }: {
  kind: ResourceKind;
  id: string;
  current: boolean;
  compact: boolean;
  children: ReactNode;
  select: (id: string, trigger: HTMLButtonElement) => void;
}) {
  const labelId = useId();
  return (
    <li className="ms-resource-row" data-current={current}>
      <ResourceIcon kind={kind} size={42}/>
      <div className="ms-resource-row-content" id={labelId} aria-hidden="true">{children}</div>
      <svg className="ms-resource-row-arrow" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true" focusable="false">
        <path d="m6 3 5 5-5 5" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <button
        className="ms-resource-row-button"
        type="button"
        aria-labelledby={labelId}
        aria-current={current || undefined}
        aria-haspopup={compact ? "dialog" : undefined}
        onClick={event => select(id, event.currentTarget)}
      />
    </li>
  );
});

const pageSize = 10;

/** A shared list and inspector. The toolbar stays mounted while results change. */
export function ResourceBrowser<T extends { id: string }>(props: ResourceBrowserProps<T>) {
  const { items, pagination, kind, label, toolbar, columns, emptyText, loading, renderItem, renderInspector } = props;
  const t = useT();
  const compact = useSyncExternalStore(subscribeCompact, isCompact, serverIsCompact);
  const [localId, setLocalId] = useState<string>();
  const selectedId = props.selection ? props.selection.id : localId;
  const setSelectedId = props.selection?.onChange ?? setLocalId;
  const [page, setPage] = useState(1);
  const requested = pagination?.current ?? page;
  const changePage = pagination?.onChange ?? setPage;
  const ready = !props.loading && !props.error;
  const anchor = items.findIndex(item => item.id === selectedId);
  const current = anchor >= 0 && !pagination ? Math.floor(anchor / pageSize) + 1
    : Math.min(requested, Math.max(1, Math.ceil(items.length / pageSize)));
  const visible = items.slice((current - 1) * pageSize, current * pageSize);
  const selected = ready ? visible.find(item => item.id === selectedId) ?? visible[0] : undefined;
  useEffect(() => {
    if (!ready) return;
    if (requested !== current) changePage(current);
    if (selected?.id !== selectedId) setSelectedId(selected?.id);
  }, [ready, requested, current, changePage, selected?.id, selectedId, setSelectedId]);

  function move(next: number) {
    changePage(next);
    setSelectedId(items[(next - 1) * pageSize]?.id);
  }

  return (
    <div className="ms-resource-view">
      {toolbar != null && <div className="ms-resource-toolbar">{toolbar}</div>}
      {selected ? <MasterDetail {...{ kind, label, columns, renderItem, renderInspector, visible, selected, compact, setSelectedId }}
        pagination={{ total: items.length, current, pageSize, onChange: move }}/> :
        <div className="ms-resource-browser">
          <section className="ms-resource-browser-list ms-resource-browser-empty" aria-label={label} aria-busy={loading || undefined}>
            {loading ? <div role="status" aria-label={t("common.loadingResources")}><Spin/></div> :
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText ?? t(props.error ? "common.couldNotLoadList" : "common.noMatchingResources")}/>}
          </section>
        </div>}
    </div>
  );
}

function MasterDetail<T extends { id: string }>({
  kind, label, columns, renderItem, renderInspector, visible, selected, compact, setSelectedId, pagination,
}: Pick<ResourceBrowserProps<T>, "kind" | "label" | "columns" | "renderItem" | "renderInspector"> & {
  visible: readonly T[]; selected: T; compact: boolean; setSelectedId: (id: string) => void;
  pagination: { total: number; current: number; pageSize: number; onChange: (page: number) => void };
}) {
  const t = useT();
  const owner = useId();
  const writeHistory = useContext(ResourceBrowserHistory);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const listRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const entryUrl = useRef<string | null>(null);
  const restorableId = useRef<string | null>(null);
  const [mobileId, setMobileId] = useState<string>();
  const mobileItem = compact && selected.id === mobileId ? selected : undefined;

  const ownsEntry = useCallback(() => (
    entryUrl.current === window.location.href && window.history.state?.[historyKey]?.owner === owner
  ), [owner]);

  const dismiss = useCallback((goBack: boolean) => {
    const trigger = triggerRef.current;
    triggerRef.current = null;
    const shouldGoBack = goBack && ownsEntry();
    if (shouldGoBack) entryUrl.current = null;
    if (dialogRef.current?.open) dialogRef.current.close();
    setMobileId(undefined);
    if (trigger) (trigger.isConnected ? trigger : listRef.current)?.focus({ preventScroll: true });
    if (shouldGoBack) window.history.back();
  }, [ownsEntry]);

  const handoff = useCallback(() => {
    restorableId.current = null;
    dismiss(true);
  }, [dismiss]);
  useLayoutEffect(() => () => {
    if (ownsEntry()) window.history.back();
  }, [ownsEntry]);

  const select = useCallback((id: string, trigger: HTMLButtonElement) => {
    setSelectedId(id);
    if (!compact) return;
    triggerRef.current = trigger;
    if (!ownsEntry()) {
      const state = window.history.state;
      // Preserve router bookkeeping and leave unfamiliar history state alone.
      if (state == null || Object.getPrototypeOf(state) === Object.prototype) {
        try {
          const url = window.location.href;
          const next = { ...state, [historyKey]: { owner, id, url } };
          // Account switching can replace the previous list with a different route.
          // Only reuse a forward entry if Back is known to return to this list.
          const current = window.navigation?.currentEntry;
          const previous = current && current.index > 0 ? window.navigation.entries()[current.index - 1] : undefined;
          const reusable = state?.[historyKey]?.url === url && previous?.sameDocument && previous.url === url;
          writeHistory(reusable ? "replace" : "push", next);
          restorableId.current = id;
          entryUrl.current = url;
        } catch {
          // The normal close control remains available if pushState is unavailable.
        }
      }
    }
    setMobileId(id);
  }, [compact, owner, ownsEntry, setSelectedId, writeHistory]);

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const entry = event.state?.[historyKey];
      // Forward may restore a dismissed inspector, but never a filtered-out resource
      // or a different page's selection. Restoring must not push another entry.
      if (mobileId === undefined) {
        if (entry?.owner !== owner || entry.id !== restorableId.current) return;
        const index = visible.findIndex(item => item.id === entry.id);
        const trigger = listRef.current?.querySelectorAll<HTMLButtonElement>(".ms-resource-row-button")[index];
        // Portal drawers and confirmation dialogs can be active without hiding the list itself.
        const modalOpen = Array.from(document.querySelectorAll('dialog[open], [aria-modal="true"], .ant-drawer-open'))
          .some(layer => layer.getClientRects().length > 0);
        if (!compact || modalOpen || entry.url !== window.location.href || !trigger?.getClientRects().length ||
            trigger.closest('[hidden], [inert], [aria-hidden="true"]')) {
          restorableId.current = null;
          return;
        }
        entryUrl.current = entry.url;
        triggerRef.current = trigger;
        setSelectedId(entry.id);
        setMobileId(entry.id);
        return;
      }
      entryUrl.current = null;
      dismiss(false);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [compact, dismiss, mobileId, owner, setSelectedId, visible]);

  useLayoutEffect(() => {
    if (!mobileItem) {
      if (mobileId !== undefined) dismiss(true);
      return;
    }
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      closeRef.current?.focus({ preventScroll: true });
    }
  }, [dismiss, mobileId, mobileItem]);

  return (
    <div className="ms-resource-browser">
      <section className="ms-resource-browser-list" data-kind={kind} aria-label={label} ref={listRef} tabIndex={-1}>
        {columns && <div className="ms-resource-row-labels" aria-hidden="true">
          <div>{columns.map((column, index) => <span key={index}>{column}</span>)}</div>
        </div>}
        <ul>
          {visible.map(item => (
            <ResourceRow key={item.id} kind={kind} id={item.id} current={item.id === selected.id} compact={compact} select={select}>
              {renderItem(item)}
            </ResourceRow>
          ))}
        </ul>
        <div className="ms-resource-count" role="status">{t("common.resourceCount", { count: pagination.total })}</div>
        <Pagination align="center" size="small" hideOnSinglePage showSizeChanger={false} responsive
          {...pagination}/>
      </section>
      {compact ? (
        <dialog
          className="ms-resource-browser-dialog"
          ref={dialogRef}
          aria-label={t("common.resourceDetails")}
          onCancel={event => { event.preventDefault(); dismiss(true); }}
          onClose={() => { if (!dialogRef.current?.open && mobileId !== undefined) dismiss(true); }}
          onClick={event => {
            if (event.detail === 0 || event.target !== dialogRef.current) return;
            const rect = dialogRef.current.getBoundingClientRect();
            const outside = event.clientX < rect.left || event.clientX > rect.right ||
              event.clientY < rect.top || event.clientY > rect.bottom;
            if (outside) dismiss(true);
          }}
        >
          {mobileItem && (
            <div className="ms-resource-browser-dialog-surface">
              <div className="ms-resource-browser-dialog-bar">
                <button type="button" ref={closeRef} onClick={() => dismiss(true)}>
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true" focusable="false">
                    <path d="M13 8H3m0 0 5-5M3 8l5 5" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  {t("common.backToList")}
                </button>
              </div>
              <InspectorHandoff.Provider value={handoff}>{renderInspector(mobileItem)}</InspectorHandoff.Provider>
            </div>
          )}
        </dialog>
      ) : <div className="ms-resource-browser-inspector" key={selected.id}>{renderInspector(selected)}</div>}
    </div>
  );
}
