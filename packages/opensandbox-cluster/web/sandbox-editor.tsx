import { useState } from "react";
import { ClusterApiError, type ClusterClient } from "./api/client";
import { LocalError } from "./api/errors";
import type { Pool, Resources, SandboxInput } from "./api/types";
import { Editor, Field, Select, Textarea } from "./components";
import { t } from "./i18n";

/** Generate a UUID v4 even when the standalone console runs over intranet HTTP. */
function newSandboxId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

function parse(text: string, code: "INVALID_ENV" | "INVALID_COMMAND"): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new LocalError(code);
  }
}
/** Validate advanced JSON before reserving any capacity. */
function environment(text: string): Record<string, string> {
  const parsed: unknown = parse(text, "INVALID_ENV");
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    Object.values(parsed).some((value) => typeof value !== "string")
  )
    throw new LocalError("INVALID_ENV");
  return parsed as Record<string, string>;
}
/** Structured create form keeps resource units identical in both scheduling modes. */
export function SandboxEditor({
  pools,
  client,
  close,
  saved,
}: {
  pools: Pool[];
  client: ClusterClient;
  close: () => void;
  saved: () => void;
}) {
  const [poolId, setPoolId] = useState(pools[0]?.id ?? "");
  const pool = pools.find((p) => p.id === poolId);
  const [id, setId] = useState(newSandboxId);
  const [image, setImage] = useState("");
  const [entrypoint, setEntrypoint] = useState('["sleep", "infinity"]');
  const [env, setEnv] = useState("{}");
  const [source, setSource] = useState("");
  const [target, setTarget] = useState("/workspace");
  const [resources, setResources] = useState<Resources>({ cpu: 1, memoryMb: 512, diskGb: 5, gpuCount: 0 });
  const [lease, setLease] = useState("");
  const [attempted, setAttempted] = useState(false);
  const labels: Record<keyof Resources, string> = {
    cpu: t("CPU（核）"),
    memoryMb: t("内存（MB）"),
    diskGb: t("硬盘（GB）"),
    gpuCount: t("GPU（数量）"),
  };
  return (
    <Editor
      title={t("新建沙盒")}
      description={t("选择池后由 Cluster 分配节点。创建失败的残留可在节点的沙盒对账中检查。")}
      close={close}
      submitted={attempted}
      save={async () => {
        if (!pool) throw new LocalError("SELECT_POOL");
        const command: unknown = parse(entrypoint, "INVALID_COMMAND");
        if (!Array.isArray(command) || command.some((value) => typeof value !== "string"))
          throw new LocalError("INVALID_COMMAND");
        const input: SandboxInput = {
          sandbox_id: id.trim(),
          resources: {
            ...resources,
            environment: environment(env),
            ...(source ? { volumes: [{ name: "workspace", source, target }] } : {}),
          },
          sandbox: { image: { uri: image.trim() }, entrypoint: command },
        };
        if (pool.schedulingMode === "resources" && lease) input.lease_seconds = Number(lease);
        setAttempted(true);
        try {
          await client.createSandbox(poolId, pool.schedulingMode, input);
          saved();
        } catch (error) {
          const rejected =
            error instanceof ClusterApiError &&
            (error.createRejected ||
              (pool.schedulingMode === "resources" &&
                ((error.status >= 400 && error.status < 500 && ![408, 499].includes(error.status)) ||
                  error.code === "CREATE_FAILED")));
          if (rejected) setAttempted(false);
          saved();
          if (
            !rejected &&
            !(
              error instanceof ClusterApiError && ["ALLOCATION_CHANGED", "ALLOCATION_EXISTS"].includes(error.code ?? "")
            )
          )
            throw new LocalError(
              "CREATE_UNKNOWN",
              error instanceof LocalError || error instanceof ClusterApiError ? error.requestId : undefined,
            );
          throw error;
        }
      }}
    >
      <Field label={t("所属池")}>
        <Select
          aria-label={t("所属池")}
          required
          value={poolId}
          onChange={(e) => {
            setPoolId(e.target.value);
            setLease("");
          }}
        >
          {pools.map((p) => (
            <option value={p.id} key={p.id}>
              {p.name} · {p.schedulingMode === "count" ? t("数量模式") : t("资源模式")}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("沙盒 ID")} value={id} onChange={(e) => setId(e.target.value)} disabled={attempted} required />
      <Field
        label={t("镜像")}
        value={image}
        onChange={(e) => setImage(e.target.value)}
        required
        placeholder="alpine:3.21"
      />
      <div className="grid grid-cols-2 gap-4">
        {(Object.keys(resources) as (keyof Resources)[]).map((k) => (
          <Field
            key={k}
            label={labels[k]}
            type="number"
            min={k === "gpuCount" ? 0 : 0.001}
            step={k === "gpuCount" ? 1 : "any"}
            value={resources[k]}
            onChange={(e) => setResources({ ...resources, [k]: e.target.valueAsNumber })}
            required
          />
        ))}
      </div>
      {pool?.schedulingMode === "resources" && (
        <Field
          label={t("租期（秒，默认 {{seconds}}）", { seconds: pool.defaultLeaseSeconds ?? 60 })}
          type="number"
          min={60}
          max={pool.maxLeaseSeconds ?? undefined}
          step={1}
          value={lease}
          onChange={(e) => setLease(e.target.value)}
        />
      )}
      <Field label={t("启动命令（JSON 数组）")}>
        <Textarea
          aria-label={t("启动命令")}
          value={entrypoint}
          onChange={(e) => setEntrypoint(e.target.value)}
          required
          className="font-mono text-xs"
        />
      </Field>
      <Field label={t("环境变量（JSON 对象）")}>
        <Textarea
          aria-label={t("环境变量")}
          value={env}
          onChange={(e) => setEnv(e.target.value)}
          required
          className="font-mono text-xs"
        />
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <Field
          label={t("工作目录相对路径（可选）")}
          value={source}
          onChange={(e) => setSource(e.target.value)}
          placeholder="user-123/ws"
        />
        <Field
          label={t("容器挂载路径")}
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          required={!!source}
        />
      </div>
    </Editor>
  );
}
