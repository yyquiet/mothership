import { defaultBrand, parseBrand } from "@mothership/ui/brand";
import { initialCss } from "./palette.mjs";

/** The standalone patch carries only local, validated brand data. */
export function apply(ctx, config = {}) {
  const brand = parseBrand(config.brand) ?? defaultBrand;
  const bootstrapCss = initialCss(brand);
  ctx.on("webserver/index-inject", table => {
    table.push({ kind: "style", text: bootstrapCss });
    table.push({ kind: "global", name: "__MOTHERSHIP_APPEARANCE__", value: { brand } });
  });
}
