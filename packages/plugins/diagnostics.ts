import { publicPluginLocation } from "./src/services/sensitive-path";

const guidance = {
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
  return { ...info, reason, location, reference: diagnostic.reference, copyText };
}
