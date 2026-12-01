import { isManaged } from "../definition";

const addressPlaceholder = "［连接地址］";
const urlAuthority = /(?:https?:)?\/\/[^/\s<>"'`(){}\\，。；：！？、?&#]+/gi;
const urlSuffix = /[^\s<>"'`(){}\\，。；：！？、]+/y;
const escapePattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const normalizeHostname = (value: string) => value.replace(/[.,;!:]+$/, "").toLowerCase();
const parseHttpLink = (value: string) => URL.parse(value.startsWith("//") ? "https:" + value : value);
const percentByte = /%([0-9a-f]{2})/gi;
const escapedBytes = /(?:%[0-9a-f]{2})+/gi;
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const decodeLimit = 3;

/** Decodes valid escapes independently of malformed ones and bounds nested encoding work. */
function decodedText(value: string) {
  for (let pass = 0; pass < decodeLimit; pass++) {
    const next = value.replace(escapedBytes, group => decoder.decode(Uint8Array.from(group.matchAll(percentByte),
      match => Number.parseInt(match[1]!, 16))));
    if (next === value) return value;
    value = next;
  }
  return /%[0-9a-f]{2}/i.test(value) ? null : value;
}

function redactor(configured: string | undefined) {
  if (!configured) return (text: string) => text;
  const url = URL.parse(configured);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return (text: string) => text;

  const aliases = [...new Set([configured, url.href, url.origin, url.host, url.hostname])].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(String.raw`(?<![a-z0-9.])(?:${aliases.map(escapePattern).join("|")})(?![a-z0-9]|\.[a-z0-9])`, "gi");
  const replace = (text: string) => text.replace(pattern, addressPlaceholder);
  const privateHost = normalizeHostname(url.hostname);

  function redactPlain(text: string): string {
    let offset = 0;
    let result = "";
    // Match authorities separately so a nested public link is also recognized as its own host.
    for (const match of text.matchAll(urlAuthority)) {
      const authority = match[0], start = match.index;
      if (start < offset) continue;
      result += replace(text.slice(offset, start));
      offset = start + authority.length;
      const target = parseHttpLink(authority);
      if (!target) result += replace(authority);
      else if (normalizeHostname(target.hostname) === privateHost) {
        urlSuffix.lastIndex = offset;
        offset += urlSuffix.exec(text)?.[0].length ?? 0;
        result += addressPlaceholder;
      } else {
        const userInfoEnd = authority.lastIndexOf("@") + 1;
        result += replace(authority.slice(0, userInfoEnd)) + authority.slice(userInfoEnd);
      }
    }
    return result + replace(text.slice(offset));
  }
  return (text: string) => text.replace(/\S+/g, part => {
    if (!part.includes("%")) return redactPlain(part);
    // Compare decoded text independent of its shape. Use the original bytes for unaffected text and links.
    const decoded = decodedText(part);
    if (decoded === part) return redactPlain(part);
    return decoded === null || redactPlain(decoded) !== decoded ? addressPlaceholder : part;
  });
}

function schemaObject(value: Record<string, unknown>, redact: (text: string) => string): Record<string, unknown> {
  const entries = Object.entries(value).map(([key, child]) => ({ key, safeKey: redact(key), child }));
  const used = new Set(entries.filter(({ key, safeKey }) => key === safeKey).map(({ key }) => key));
  return Object.fromEntries(entries.map(({ key, safeKey, child }) => {
    let name = safeKey;
    if (safeKey !== key) {
      // Redacted keys can converge. Keep independent fields, including any original use of the placeholder.
      while (used.has(name)) name += "*";
      used.add(name);
    }
    return [name, schemaValue(child, redact)];
  }));
}

function schemaValue(value: unknown, redact: (text: string) => string): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map(item => schemaValue(item, redact));
  if (value !== null && typeof value === "object") return schemaObject(value as Record<string, unknown>, redact);
  return value;
}

/** Projects the publication name, description and optional tools while concealing echoes of the configured HTTP address. */
export function projectMemberMcp(definition: unknown, { name = "", includeTools = true }: { name?: string; includeTools?: boolean } = {}) {
  if (!isManaged(definition)) return { name, description: "", tools: [] };
  const { connection, tools } = definition;
  const redact = redactor(connection.transport === "http" ? connection.url : undefined);
  return {
    name: redact(name),
    description: redact(connection.description ?? ""),
    tools: includeTools ? tools.map(({ name, description, inputSchema }) => ({
      name: redact(name), description: description === undefined ? undefined : redact(description),
      inputSchema: schemaObject(inputSchema, redact),
    })) : [],
  };
}
