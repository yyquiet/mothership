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
  if (check?.isFetching) return <Spin size="small"/>;
  if (check?.error) return <Alert type="error" showIcon title={check.error.message}
    action={<Button onClick={() => void check.refetch()}>重试</Button>}/>;
  const issues = check?.data?.dependencyWarnings ?? warnings;
  if (!issues?.length) return null;
  return <Alert type="warning" showIcon title="部分使用者缺少依赖授权" description={<>
    <ul>{issues.map(issue => <li key={issue}>{issue}</li>)}</ul>
    可以继续操作。只有同时获得全部固定依赖授权的用户才能在对应组织使用，不会自动补授权限。
  </>}/>;
}
