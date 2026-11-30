import { bootstrapCss } from "./palette.mjs";

/** Adds only presentation and a public navigation URL to native DSH index responses. */
export function apply(ctx, config = {}) {
  let consoleUrl;
  if (config.consoleUrl) {
    const url = new URL(config.consoleUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid console URL");
    consoleUrl = url.origin;
  }
  ctx.on("webserver/index-inject", table => {
    table.push({ kind: "style", text: bootstrapCss });
    table.push({ kind: "global", name: "__MOTHERSHIP_APPEARANCE__", value: { consoleUrl } });
  });
}
