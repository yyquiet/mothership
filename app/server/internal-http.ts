import { isIP } from "node:net";
import { ConfigurationError } from "./operator-errors";

type Environment = Record<string, string | undefined>;
const listKey = "MOTHERSHIP_INTERNAL_HTTP_ORIGINS";
const invalidRule = () => new ConfigurationError(
  "请检查 MOTHERSHIP_INTERNAL_HTTP_ORIGINS 的 HTTP 规则。通配符仅可替代首级子域或整个端口。",
  "Check HTTP rules in MOTHERSHIP_INTERNAL_HTTP_ORIGINS. Wildcards may replace only the first subdomain or the entire port.",
);
const originFields = new Set(["MOTHERSHIP_URL", "WEKNORA_URL", "WEKNORA_FRONTEND_URL", "MOTHERSHIP_RESOURCE_ORIGIN", "MOTHERSHIP_DSH_RELEASE_ORIGIN"]);
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const domain = (host: string) => host.length <= 253 && host.split(".").every(part => label.test(part));

/** Parse a bare, concrete origin before URL normalization can erase userinfo, delimiters or paths. */
export function bareOrigin(raw: string, field: string) {
  const match = /^https?:\/\/(\[[\da-f:]+\]|[a-z0-9.-]+)(?::([1-9]\d{0,4}))?\/?$/i.exec(raw);
  const url = match && URL.parse(raw);
  if (!url || url.hostname !== match[1]!.toLowerCase() || (!url.hostname.startsWith("[") && !domain(url.hostname)))
    throw field === listKey ? invalidRule() : new ConfigurationError(
      `请为${originFields.has(field) ? " " + field + " " : "该地址"}提供 HTTP(S) 源，仅包含协议、主机和可选端口。`,
      `Use only the HTTP(S) scheme, host and optional port for ${originFields.has(field) ? field : "the origin"}.`,
    );
  return url;
}

/** Only the first DNS label and the entire port can be replaced by a star. */
function parseRule(value: string) {
  const subdomain = value.startsWith("http://*.");
  const anyPort = value.endsWith(":*");
  const raw = anyPort ? value.slice(0, -2) : value;
  if (!raw.startsWith("http://") || (anyPort && raw.endsWith("/"))) throw invalidRule();
  const { hostname, port } = bareOrigin(subdomain ? raw.replace("://*.", "://") : raw, listKey);
  if (subdomain && (isIP(hostname) || !hostname.includes("."))) throw invalidRule();
  return { hostname, subdomain, port: anyPort ? "*" : port };
}

/** Compile once per deployment. Patterns apply only to operator configuration, never to request data. */
export function internalHttpPolicy(input: Environment) {
  const enabled = input.MOTHERSHIP_INTERNAL_HTTP === "true";
  const raw = input[listKey]?.trim();
  const all = raw === "*";
  const rules = !raw || all ? [] : raw.split(",").map(value => parseRule(value.trim()));
  if (enabled && all) console.warn("MOTHERSHIP_INTERNAL_HTTP_ORIGINS=* allows plaintext HTTP for every configured origin");

  function matches(hostname: string, port: string, workbench = false) {
    if (!enabled) return false;
    return all || rules.some(rule => {
      if (rule.port !== "*" && rule.port !== port) return false;
      if (workbench) return rule.subdomain && rule.hostname === hostname;
      if (!rule.subdomain) return rule.hostname === hostname;
      const dot = hostname.indexOf(".");
      return dot > 0 && hostname.slice(dot + 1) === rule.hostname;
    });
  }

  const local = (host: string) => ["localhost", "127.0.0.1", "[::1]"].includes(host) || host.endsWith(".local");
  return {
    origin(field: string, value: string, runtime = false) {
      const url = bareOrigin(value, field);
      // Old sandbox deployments only had the switch. An explicitly empty list ends that compatibility mode.
      const exception = runtime ? enabled && raw === undefined : local(url.hostname);
      if (url.protocol === "http:" && !exception && !matches(url.hostname, url.port))
        throw new ConfigurationError(
          `${originFields.has(field) ? field : "该地址"} 请使用 HTTPS。如需内网 HTTP，请设置 MOTHERSHIP_INTERNAL_HTTP=true 并在 ${listKey} 中添加匹配规则。`,
          `Use HTTPS for ${originFields.has(field) ? field : "this origin"}. Internal HTTP requires MOTHERSHIP_INTERNAL_HTTP=true and a matching ${listKey} rule.`,
        );
      return url;
    },
    workbench(domainName: string, port: number, secure: boolean) {
      const base = domainName.toLowerCase();
      if (!domain(base) || isIP(base))
        throw new ConfigurationError(
          "请为 WORKBENCH_DOMAIN 设置有效域名，不能使用 IP 地址。",
          "Set WORKBENCH_DOMAIN to a valid domain name, excluding IP addresses.",
        );
      // Both local and cloud workspace IDs occupy a single dynamic label. An exact host cannot cover them.
      if (!secure && !local(base) && !matches(base, port && port !== 80 ? String(port) : "", true))
        throw new ConfigurationError(
          "请使用 HTTPS。工作台内网 HTTP 需要 MOTHERSHIP_INTERNAL_HTTP=true 和 MOTHERSHIP_INTERNAL_HTTP_ORIGINS 中匹配 WORKBENCH_DOMAIN 的子域通配规则。",
          "Use HTTPS. HTTP for WORKBENCH_DOMAIN requires MOTHERSHIP_INTERNAL_HTTP=true and a matching wildcard in " + listKey,
        );
      return { domain: base, port, secure };
    },
  };
}

/** Resolve console, workbench and sandbox addresses before any business plugins start. */
export function deploymentOrigins(input: Environment, policy = internalHttpPolicy(input)) {
  const platformOrigin = policy.origin("MOTHERSHIP_URL", input.MOTHERSHIP_URL ?? "");
  const port = input.WORKBENCH_PUBLIC_PORT;
  if (port && (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535))
    throw new ConfigurationError(
      "请将 WORKBENCH_PUBLIC_PORT 设为 1 到 65535 的整数。",
      "Set WORKBENCH_PUBLIC_PORT to an integer between 1 and 65535.",
    );
  const workbench = input.WORKBENCH_DOMAIN
    ? policy.workbench(input.WORKBENCH_DOMAIN, Number(port || 0), platformOrigin.protocol === "https:")
    : undefined;
  const runtime = (key: string) => input[key] ? policy.origin(key, input[key], true) : undefined;
  return { platformOrigin, workbench, resourceOrigin: runtime("MOTHERSHIP_RESOURCE_ORIGIN"),
    releaseOrigin: runtime("MOTHERSHIP_DSH_RELEASE_ORIGIN") };
}
