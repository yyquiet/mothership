import { colors } from "./theme";

/** Shared vector strokes for the wordmark and browser icon. */
export const brandMarkPaths = ["M5 24V8l11 11L27 8v16", "M11 24v-8m10 8v-8"] as const;

/** Standalone browser icon using the same glyph and palette as the console brand. */
export const brandIconUrl = "data:image/svg+xml," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">`
  + `<rect width="32" height="32" rx="7" fill="${colors.forest}"/>`
  + `<g fill="none" stroke="${colors.accent}" stroke-width="3" stroke-linejoin="round">`
  + brandMarkPaths.map(path => `<path d="${path}"/>`).join("") + "</g></svg>",
);
