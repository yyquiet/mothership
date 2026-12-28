import { FailureText } from "@mothership/ui";
import { useT } from "@mothership/ui/i18n";
import type { LocalWorkbench, PairingIssuance } from "@mothership/workbenches/contracts";
import { Alert, Button, Space, Typography } from "antd";
import { useEffect, useRef, useState } from "react";
import { ApiError, type RequestApi } from "./api";
import { managerFile } from "./local-workbench-manager";

/** Mount once per issuance. Closing the drawer or losing the pairing cancels a pending download. */
export function ManagerDownload({ api, item, issuance, autoDownload }: {
  api: RequestApi; item: LocalWorkbench; issuance?: PairingIssuance; autoDownload?: boolean;
}) {
  const t = useT();
  const os = issuance?.pairing.targetOS ?? item.targetOS;
  const request = useRef<AbortController | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<ApiError | true>();
  async function download() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setFailure(undefined);
    try {
      const file = await managerFile(api.raw, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]), location.origin, item, issuance);
      if (controller.signal.aborted) return;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(file);
      link.download = file.name;
      try {
        document.body.append(link);
        link.click();
      } finally {
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      }
    } catch (error) {
      if (!controller.signal.aborted) setFailure(error instanceof ApiError ? error : true);
    } finally {
      if (!controller.signal.aborted) {
        request.current = undefined;
        setPending(false);
      }
    }
  }
  useEffect(() => {
    if (autoDownload) void download();
    return () => { request.current?.abort(); request.current = undefined; };
  }, []);

  return <Space orientation="vertical" style={{ width: "100%" }}>
    <Button type="primary" loading={pending} onClick={download}>{t("console.downloadManager")}</Button>
    {failure && <Alert type="error" title={t("console.managerDownloadFailed")}
      description={failure !== true && <FailureText failure={failure}/>}/>}
    <Typography.Text type="secondary">{t(`console.openManager_${os}`)}</Typography.Text>
  </Space>;
}
