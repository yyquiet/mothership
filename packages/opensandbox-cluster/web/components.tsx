import { type ComponentProps, type ReactNode, useId, useState } from "react";
import { type Failure, failure } from "./api/errors";
import { describe, diagnostic } from "./errors";
import { stateLabel, t } from "./i18n";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";

export { Button, Input, Textarea };

/** Labeled native controls share the existing UI primitives and accessible associations. */
export function Field({
  label,
  children,
  ...input
}: ComponentProps<typeof Input> & { label: string; children?: ReactNode }) {
  const id = useId();
  return (
    <label className="grid gap-2 text-sm" htmlFor={id}>
      <span className="font-medium">{label}</span>
      {children ?? <Input id={id} {...input} />}
    </label>
  );
}
/** Native selects keep compact management forms usable with keyboards. */
export function Select(props: ComponentProps<"select">) {
  return (
    <select
      {...props}
      className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
    />
  );
}
export function ErrorText({ error }: { error: Failure }) {
  const detail = diagnostic(error);
  return (
    <div className="min-w-0 [overflow-wrap:anywhere]">
      {describe(error)}
      {detail && (
        <details>
          <summary className="cursor-pointer">{t("查看错误详情")}</summary>
          <code className="text-xs">{detail}</code>
        </details>
      )}
    </div>
  );
}
/** Consistent inline network feedback with an explicit retry action. */
export function Feedback({ loading, error, retry }: { loading?: boolean; error?: Failure; retry?: () => void }) {
  if (error)
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800"
      >
        <ErrorText error={error} />
        {retry && (
          <Button variant="outline" size="sm" onClick={retry}>
            {t("重试")}
          </Button>
        )}
      </div>
    );
  return loading ? (
    <p role="status" className="py-4 text-sm text-muted-foreground">
      {t("加载中…")}
    </p>
  ) : null;
}
/** Form dialog retains input and reports failures without closing the user's form. */
export function Editor({
  title,
  description,
  close,
  save,
  submitted = false,
  children,
}: {
  title: string;
  description?: string;
  close: () => void;
  save: () => Promise<void>;
  submitted?: boolean;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure>();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent
        className="max-h-[90vh] overflow-y-auto sm:max-w-xl"
        disableOverlayClose={busy}
        disableEscapeClose={busy}
        showCloseButton={!busy}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description ?? t("填写配置后保存。")}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (busy || submitted) return;
            setBusy(true);
            setError(undefined);
            try {
              await save();
              close();
            } catch (cause) {
              setError(failure(cause));
            } finally {
              setBusy(false);
            }
          }}
        >
          <fieldset disabled={busy} className="grid min-w-0 gap-4">
            {children}
          </fieldset>
          <Feedback error={error} />
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={busy} onClick={close}>
              {t("取消")}
            </Button>
            <Button type="submit" disabled={busy || submitted}>
              {busy ? t("处理中…") : t("确认")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
/** Read-only details use escaped text and never render server data as HTML. */
export function Details({
  title,
  value,
  close,
  error,
}: {
  error?: Failure;
  title: string;
  value: unknown;
  close: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t("当前接口返回的详情")}</DialogDescription>
        </DialogHeader>
        <Feedback error={error} />
        <pre className="overflow-auto rounded-lg bg-muted p-4 text-xs leading-relaxed">
          {JSON.stringify(value, null, 2)}
        </pre>
      </DialogContent>
    </Dialog>
  );
}
/** Status labels are shared by table cells and details. */
export function Status({ value }: { value: string }) {
  const good = ["active", "healthy", "Running", "connected"].includes(value);
  return (
    <span
      className={`inline-flex rounded-full px-2 py-1 text-xs ${good ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}
    >
      {stateLabel(value)}
    </span>
  );
}
