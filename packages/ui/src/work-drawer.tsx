import { translatedText, useT } from "./i18n";
import { Button, Drawer, Form, Modal, type ButtonProps, type DrawerProps } from "antd";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePageLeaveRegistration } from "./page-leave-guard";
import "./work-drawer.css";

type WorkDrawerProps = Omit<DrawerProps, "onClose" | "footer" | "extra"> & {
  onClose: () => void;
  onSubmit?: () => void;
  submitText?: ReactNode;
  submitting?: boolean;
  submitButtonProps?: ButtonProps;
  cancelButtonProps?: ButtonProps;
  /** Override automatic AntD form tracking for non-form inputs or domain-specific close guards. */
  dirty?: boolean;
  /** Supplies actual unsaved state when a domain-specific guard owns drawer dismissal. */
  navigationDirty?: boolean;
  /** Shares confirmation ownership with domain-specific close dialogs. */
  navigationConfirming?: boolean;
  footer?: ReactNode | ((close: () => void) => ReactNode);
  /** Header actions use the same pending and unsaved-input guard as footer dismissal. */
  extra?: ReactNode | ((close: () => void) => ReactNode);
};

/** Shared work surface: fixed actions, responsive width, and explicit dismissal of unsaved input. */
export function WorkDrawer({ onClose, onSubmit, submitText, submitting = false, submitButtonProps, cancelButtonProps,
  dirty, navigationDirty, navigationConfirming, footer, extra, children, size = 560, className, styles, ...props }: WorkDrawerProps) {
  const t = useT();
  const [formDirty, setFormDirty] = useState(false);
  const [closing, setClosing] = useState(false);
  const [modal, holder] = Modal.useModal();
  const confirming = useRef(false);
  const hasConfirmation = usePageLeaveRegistration(!!props.open, { dirty: navigationDirty ?? dirty ?? formDirty,
    pending: submitting, confirming: closing || navigationConfirming });
  useEffect(() => { if (!props.open) setFormDirty(false); }, [props.open]);
  function close() {
    if (submitting || confirming.current || hasConfirmation()) return;
    if (!(dirty ?? formDirty)) return onClose();
    confirming.current = true;
    setClosing(true);
    modal.confirm({ title: translatedText("common.discardUnsavedChanges"), content: translatedText("common.closingDiscardsUnsavedInput"),
      okText: translatedText("common.discardChanges"), cancelText: translatedText("common.keepEditing"), okButtonProps: { danger: true }, onOk: onClose,
      afterClose: () => { confirming.current = false; setClosing(false); } });
  }
  const actions = footer === undefined ? <>
    <Button {...cancelButtonProps} disabled={submitting || cancelButtonProps?.disabled} onClick={close}>{t("common.cancel")}</Button>
    <Button type="primary" {...submitButtonProps} loading={submitting} onClick={onSubmit}>{submitText ?? t("common.save")}</Button>
  </> : typeof footer === "function" ? footer(close) : footer;
  return <>
    <Drawer {...props} size={size} placement="right" push={false} className={["ms-work-drawer", className].filter(Boolean).join(" ")}
      styles={{ ...styles, wrapper: { maxWidth: "100vw", ...(typeof styles === "object" ? styles.wrapper : {}) } }}
      mask={props.mask ?? { closable: !submitting }} closable={!submitting && props.closable !== false}
      keyboard={!submitting && props.keyboard !== false} onClose={close}
      extra={typeof extra === "function" ? extra(close) : extra}
      footer={actions === null ? null : <div className="ms-work-drawer-footer">{actions}</div>}>
      <Form.Provider onFormChange={(_, { changedFields }) => {
        if (changedFields.some(field => field.touched)) setFormDirty(true);
      }}>{children}</Form.Provider>
    </Drawer>
    {holder}
  </>;
}
