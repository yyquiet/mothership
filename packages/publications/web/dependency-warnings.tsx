import { FailureText } from "@mothership/ui";
import { useT } from "@mothership/ui/i18n";
import { Alert, Button, Spin } from "antd";
import { useQuery } from "@tanstack/react-query";
import type { BrowserApi } from "@mothership/ui";

/** Preview current fixed dependencies without granting any missing access. */
export function useGrantCheck(api: BrowserApi, path: string, revision: number, enabled: boolean, restoredVersionId?: string) {
  return useQuery({ queryKey: [path, "grant-check", revision, restoredVersionId], enabled,
    queryFn: ({ signal }) => api<{ dependencyWarnings: string[] }>(path + "/grant-check", "POST", { revision, restoredVersionId }, signal) });
}

/** Authorization differences are advisory. Structural errors still fail the server check. */
export function DependencyWarnings({ warnings, check }: { warnings?: string[]; check?: ReturnType<typeof useGrantCheck> }) {
  const t = useT();
  if (check?.isFetching) return <Spin size="small"/>;
  if (check?.error) return <Alert type="error" showIcon title={<FailureText failure={check.error}/>}
    action={<Button onClick={() => void check.refetch()}>{t("common.retry")}</Button>}/>;
  const issues = check?.data?.dependencyWarnings ?? warnings;
  if (!issues?.length) return null;
  return <Alert type="warning" showIcon title={t("publications.someUsersLackDependencyAccess")} description={<>
    <ul>{issues.map(issue => <li key={issue}>{issue}</li>)}</ul>
    {t("publications.youCanContinueUsersNeedGrants")}
  </>}/>;
}
