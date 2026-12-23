import { publicPluginLocation } from "./src/services/sensitive-path";

const guidance = {
  "invalid-patch-module": {
    title: "原生 patch 的组件入口不符合分发要求",
    reason: "组件的 name 不是当前分发检查支持的插件模块引用；相对文件路径、绝对路径和 URL 不能作为此处的组件入口。",
    suggestions: ["在标出位置找到组件的 name，改为插件包名或 package.json 的 exports 已声明的公开子路径，例如 @scope/plugin/host-driver。",
      "如尚未导出该入口，先在 package.json 的 exports 中将对应子路径指向已构建文件，再修改 patch 的 name。", "重新构建后重新检查完整 Bundle。"],
  },
  "composition-root-name-conflict": {
    title: "整包包名与来源模块名相同",
    reason: "自动组合需要独立的整包包名，来源模块保留自己的名字与实际内容。",
    suggestions: ["为整包使用不同于来源模块的原生包名。", "更新已有同名插件时，请先整理为完整 Bundle，使用「已有 Bundle」投稿。"],
  },
  "composition-package-conflict": {
    title: "同名模块包含不同版本或不同内容",
    reason: "所选来源需要不同的同名模块，自动组合不能确定使用哪一份。",
    suggestions: ["对齐各来源的模块版本和实际构建内容，或只保留一个来源。", "重新构建后重新检查；需要自定义依赖布局时使用已有 Bundle 投稿。"],
  },
  "composition-resource-conflict": {
    title: "同一个企业资源引用了不同版本",
    reason: "完整 Bundle 不能同时固定同一企业资源的多个版本。",
    suggestions: ["对齐所选来源 mothership.dependencies 中的固定版本。", "重新检查完整 Bundle；资源授权仍由平台独立校验。"],
  },
  "composition-config-conflict": {
    title: "多个来源修改了同一个配置目标",
    reason: "组合后的原生配置存在不同的覆盖声明，自动组合不会选择覆盖顺序。",
    suggestions: ["统一相关来源的配置，或移除互相矛盾的来源。", "需要明确编排覆盖逻辑时，请准备一个已有 Bundle 后投稿。"],
  },
  "composition-unsupported": {
    title: "此来源暂不能安全自动组合",
    reason: "来源包含无法稳定选择或重定位的原生声明，需要作者显式组织为完整 Bundle。",
    suggestions: ["为可选组件提供唯一的原生条目 ID，使用可静态解析的声明。", "复杂动态声明保留原结构，使用「已有 Bundle」方式投稿。"],
  },
  "bundle-duplicate-entry": {
    title: "多个声明使用了同一个组件 ID",
    reason: "完整 Bundle 中的原生组件 ID 重复，后续配置和管理无法唯一定位组件。",
    suggestions: ["检查相关来源的原生 patch，保留唯一的组件条目或明确区分条目 ID。", "重新构建来源并重新检查完整 Bundle。"],
  },
  "client-native-import": {
    title: "暂不支持这种动态模块加载",
    reason: "插件 Client 使用浏览器原生 import() 加载模块，当前分发检查仅支持 DSH 原生模块加载器，无法确认该调用的依赖范围。",
    suggestions: ["将查看器构建为 DSH 原生异步分块，通过 require.async('./client.viewer.js') 按需加载。", "将分块文件包含在发布包中，重新构建后点击「重新检查」。"],
  },
  "dynamic-module-request": {
    title: "模块引用无法静态确定",
    reason: "模块引用使用了当前静态检查暂不支持的表达式，检查器无法确认目标模块。",
    suggestions: ["使用明确的模块名称或文件路径；Client 按需加载请使用 DSH 原生异步分块。", "确认实际运行依赖随包交付，重新构建后点击「重新检查」。"],
  },
  "missing-file": {
    title: "发布包缺少引用文件",
    reason: "声明或引用的文件没有包含在实际发布包中。",
    suggestions: ["先构建对应入口或分块，再检查 package.json 的 files、exports 以及实际引用路径。", "将缺失文件包含在发布包中，重新构建后点击「重新检查」。"],
  },
  "undeclared-dependency": {
    title: "模块引用缺少依赖声明",
    reason: "引用的模块未在包的运行依赖或宿主依赖中声明。",
    suggestions: ["普通运行依赖写入 dependencies 并随包交付；DSH 宿主模块写入 peerDependencies，并使用当前镜像支持的公开入口。", "重新构建后点击「重新检查」。"],
  },
  "unbundled-dependency": {
    title: "运行依赖未声明随包打包",
    reason: "运行依赖未完整列入包的随包依赖声明。",
    suggestions: ["在 bundledDependencies（或 bundleDependencies）中声明所有运行依赖，并准备好对应的 node_modules 文件。", "重新构建后点击「重新检查」，核对实际发布文件。"],
  },
  "invalid-bundled-declaration": {
    title: "随包依赖声明无效",
    reason: "随包依赖声明的类型不合法，或包含未在运行依赖中声明的条目。",
    suggestions: ["检查 bundledDependencies（或 bundleDependencies）的格式，删除未在 dependencies 或 optionalDependencies 中声明的条目。", "保留需要随包交付的有效运行依赖，重新构建后点击「重新检查」。"],
  },
  "missing-dependency": {
    title: "发布包缺少运行依赖",
    reason: "运行依赖的文件未包含在实际发布包中。",
    suggestions: ["将该依赖加入 bundledDependencies（或 bundleDependencies），准备对应的 node_modules 文件。", "重新构建后点击「重新检查」，确认依赖已进入发布包。"],
  },
  "dependency-version": {
    title: "依赖版本与声明不匹配",
    reason: "随包依赖或宿主依赖的实际版本不满足 package.json 中声明的范围。",
    suggestions: ["对齐依赖版本与 package.json 中的版本范围；宿主依赖须匹配当前 DSH 镜像。", "重新构建后点击「重新检查」。"],
  },
  "host-module-unavailable": {
    title: "当前 DSH 镜像未提供此宿主模块入口",
    reason: "声明的宿主依赖或模块入口不在当前镜像已验证的可用范围中。",
    suggestions: ["使用当前 DSH 镜像支持的公开模块入口；普通第三方依赖请随包交付。", "重新构建后点击「重新检查」。"],
  },
  "client-module-unavailable": {
    title: "当前 Client 无法取得此模块",
    reason: "该模块不在当前 DSH 客户端可用模块及声明的加载关系中。",
    suggestions: ["检查 dsh.client 的 inject、external 和模块引用，使用当前 DSH 提供的模块。", "插件自身的代码构建为原生 Client 或异步分块，再点击「重新检查」。"],
  },
  "unsupported-module-loader": {
    title: "暂不支持这种模块加载器用法",
    reason: "模块加载器的调用方式超出当前分发检查能够确认的范围。",
    suggestions: ["通过原生 factory 参数使用 require 或 require.async，并传入明确的模块名称。", "避免将加载器作为任意数据传递，重新构建后点击「重新检查」。"],
  },
} as const;

/** Finite inspection rules shared by the platform and native DSH author extension. */
export type PluginDiagnosticRule = keyof typeof guidance;

/** Only package-relative metadata crosses inspection, HTTP and Host Remote boundaries. Positions are one-based. */
export interface PluginDiagnostic {
  rule: PluginDiagnosticRule;
  file?: string;
  line?: number;
  column?: number;
  reference?: string;
}

/** A user-facing explanation and a copyable task for the plugin author. */
export interface PluginDiagnosticDescription {
  rule: PluginDiagnosticRule;
  title: string;
  reason: string;
  location?: string;
  reference?: string;
  suggestions: readonly string[];
  copyText: string;
}

/** Drops unknown rules, source snippets, transport details, secret paths and invalid positions. */
export function publicPluginDiagnostic(value: unknown): PluginDiagnostic | undefined {
  if (!value || typeof value !== "object") return;
  const row = value as Record<string, unknown>;
  if (typeof row.rule !== "string" || !Object.hasOwn(guidance, row.rule)) return;
  const result: PluginDiagnostic = { rule: row.rule as PluginDiagnosticRule };
  const file = publicPluginLocation(row.file);
  if (file) {
    result.file = file;
    if (Number.isSafeInteger(row.line) && (row.line as number) > 0 && (row.line as number) <= 10_000_000) {
      result.line = row.line as number;
      if (Number.isSafeInteger(row.column) && (row.column as number) > 0 && (row.column as number) <= 10_000_000)
        result.column = row.column as number;
    }
  }
  if (typeof row.reference === "string" && publicPluginLocation(row.reference.replace(/^\.\//, "")))
    result.reference = row.reference;
  return result;
}

/** Formats approved rules locally; arbitrary exception messages never become author guidance. */
export function describePluginDiagnostic(failure: unknown): PluginDiagnosticDescription | undefined {
  if (!failure || typeof failure !== "object") return;
  const row = failure as Record<string, unknown>;
  const diagnostic = publicPluginDiagnostic(row.diagnostic);
  if (!diagnostic) return;
  const info = guidance[diagnostic.rule];
  const location = diagnostic.file
    ? diagnostic.file + (diagnostic.line ? ":" + diagnostic.line + (diagnostic.column ? ":" + diagnostic.column : "") : "")
    : publicPluginLocation(row.location);
  const reason = info.reason + (diagnostic.reference ? " 相关引用：" + diagnostic.reference + "。" : "");
  const copyText = ["Mothership 插件投稿整改说明", "问题：" + info.title, "规则：" + diagnostic.rule,
    ...(location ? ["位置：" + location] : []), "原因：" + reason, "修复建议：",
    ...info.suggestions.map((text, index) => (index + 1) + ". " + text)].join("\n");
  return { ...info, rule: diagnostic.rule, reason, location, reference: diagnostic.reference, copyText };
}

/** Safe source ownership and finite inspection guidance for one composition failure. */
export type CompositionIssue = {
  scope: "source" | "bundle";
  code: string;
  projectId?: string;
  packageName?: string;
  packageVersion?: string;
  location?: string;
  diagnostic?: PluginDiagnostic;
  relatedProjects?: string[];
};

// oxlint-disable-next-line no-control-regex -- 项目标识中的路径段不允许控制字符。
const validCompositionProjectId = (value: unknown): value is string => typeof value === "string" && value.length <= 300 && (value === "workspace" || /^workspace\/[^.\\/:\x00-\x1f\x7f][^\\/:\x00-\x1f\x7f]*$/.test(value) || (value.startsWith("installed/") && validName(value.slice(10))));
const validName = (value: unknown): value is string => typeof value === "string" && value.length <= 214 && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(value);
const validVersion = (value: unknown): value is string => typeof value === "string" && value.length <= 256 && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/.test(value);
/** Only approved public metadata crosses the native Remote or becomes copyable author guidance. */
export function publicCompositionIssues(value: unknown): CompositionIssue[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 32).flatMap(input => {
    if (!input || typeof input !== "object") return [];
    const row = input as CompositionIssue;
    if (!["source", "bundle"].includes(row.scope) || !["unknown-project", "source-changed", "unsafe-file", "pack-failed", "limits-unavailable", "archive-limit", "archive-path", "archive-type", "invalid-archive", "manifest", "missing-entry", "install-script", "sensitive-file", "dsh-version", "open-dependency" , "reserved"].includes(row.code)) return [];
    return [{ scope: row.scope, code: row.code,
      ...(validCompositionProjectId(row.projectId) ? { projectId: row.projectId } : {}),
      ...(validName(row.packageName) ? { packageName: row.packageName } : {}),
      ...(validVersion(row.packageVersion) ? { packageVersion: row.packageVersion } : {}),
      ...(row.code !== "sensitive-file" && publicPluginLocation(row.location) ? { location: publicPluginLocation(row.location) } : {}),
      ...(row.code !== "sensitive-file" && publicPluginDiagnostic(row.diagnostic) ? { diagnostic: publicPluginDiagnostic(row.diagnostic) } : {}),
      ...(Array.isArray(row.relatedProjects) ? { relatedProjects: row.relatedProjects.filter(validCompositionProjectId).slice(0, 32) } : {}),
    }];
  });
}
