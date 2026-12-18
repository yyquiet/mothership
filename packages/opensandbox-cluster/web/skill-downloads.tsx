import { Download } from "lucide-react";
import { useState } from "react";
import { LocalError, requestId } from "./api/errors";
import { Button, Feedback } from "./components";
import { t } from "./i18n";

/** Only save complete archives. A failed response must not become a downloaded error page. */
export function SkillDownload({ name }: { name: "deploy-opensandbox-node" | "use-opensandbox-sandbox" }) {
  const [error, setError] = useState<LocalError>();
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    setError(undefined);
    let trace: string | undefined;
    try {
      const response = await fetch(`/skills/${name}/download`, {
        credentials: "omit",
        signal: AbortSignal.timeout(30000),
      });
      trace = requestId(response);
      if (!response.ok || response.headers.get("Content-Type") !== "application/gzip")
        throw new LocalError("DOWNLOAD_FAILED", trace);
      const blob = await response.blob();
      if (!blob.size) throw new LocalError("DOWNLOAD_FAILED", trace);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${name}.tar.gz`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError(new LocalError("DOWNLOAD_FAILED", trace));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button disabled={busy} onClick={download} variant="outline">
        <Download size={16} aria-hidden />
        {name === "deploy-opensandbox-node" ? t("下载节点部署 Skill") : t("下载沙盒使用 Skill")}
      </Button>
      <Feedback error={error} />
    </>
  );
}
