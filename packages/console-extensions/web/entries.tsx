import { FailureText } from "@mothership/ui";
import { Alert, Button, Empty, Space, Tag } from "antd";
import { useT } from "@mothership/ui/i18n";
import { entryScopes } from "@mothership/console-sdk/web";
import type { Candidate, Installation } from "../contracts";
import { addedStoragePermissions, expandedOperations, manifestOf } from "./management";

type Manifest = Candidate["manifest"];

export function EntryChanges({ previous, next }: { previous?: Manifest; next: Manifest }) {
  const t = useT();
  const actionLabels = {
    read: t("extensions.fileRead"), write: t("extensions.fileWrite"), delete: t("extensions.fileDelete"),
    transfers: t("extensions.fileTransfers"), readAll: t("extensions.fileReadAll"),
  };
  const changes = [];
  for (const { entry, added } of expandedOperations(previous, next)) {
    changes.push(<div key={"access." + entry}><strong>{entry}</strong> · {added.join(t("common.listSeparator"))}</div>);
  }
  for (const { space, added, entries } of addedStoragePermissions(previous, next)) {
    changes.push(<div key={"storage." + space + ":" + added.join(",")}>
      <strong>{t("extensions.storageExpanded", { space, permissions: added.map(action => actionLabels[action]).join(t("common.listSeparator")) })}</strong>
      {!!entries.length && <div>{t("extensions.entryImpact")}{t("common.colon")}{entries.join(t("common.listSeparator"))}</div>}
    </div>);
  }
  return changes.length ? <Alert className="console-ext-break" showIcon type="warning" title={t("extensions.entryUpgrade")} description={changes}/> : null;
}

export function Entries({ item, refresh, disabled }: { item: Installation; refresh(): void; disabled: boolean }) {
  const t = useT();
  const m = manifestOf(item);
  if (!m) return <Empty description={t("extensions.noEntries")} />;
  const scopes = entryScopes(m);
  return <div className="console-ext-bindings">
    <Button disabled={disabled} onClick={refresh}>{t("extensions.entryRefresh")}</Button>
    {!item.generation && <Alert type="info" title={t("extensions.entryInactive")} />}
    {Object.entries(m.services?.consumes ?? {}).map(([alias, service]) => {
      const status = item.services?.find(s => s.alias === alias);
      const failure = status?.diagnostic;
      return <div key={alias} className="console-ext-break">
        <strong>{alias}</strong> · {service.contract} ({service.methods.join(", ")})
        {status?.provider && <> · {status.provider}</>}
        {failure && <FailureText failure={{ code: failure.code, details: { params: failure.params } }} />}
      </div>;
    })}
    {Object.entries(m.services?.provides ?? {}).map(([alias, service]) => <div key={alias} className="console-ext-break">
      <strong>{service.contract}</strong> ({service.methods.join(", ")})
      {!!service.background?.length && <Tag>{t("extensions.backgroundMethods")} · {service.background.join(", ")}</Tag>}
    </div>)}
    {Object.entries(scopes).map(([key, scope]) => <Space wrap key={key} className="console-ext-break">
      <strong>{key}</strong>
      {scope.map(name => <Tag key={name}>{name}</Tag>)}
      {m.operations.some(op => "operations." + op.key === key && op.transfers) && <Tag>{t("extensions.fileTransfers")}</Tag>}
      {m.resources.some(r => "resources." + r.key === key && r.storage?.readAll) && <Tag>{t("extensions.fileReadAll")}</Tag>}
    </Space>)}
  </div>;
}
