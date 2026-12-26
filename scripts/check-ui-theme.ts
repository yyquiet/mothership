import { checkGeometry, checkUiConventions } from "./check-ui-geometry";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const paths = ["app/web/src/**/*.{ts,tsx,css}", "packages/*/web/**/*.{ts,tsx,css}", "packages/ui/src/**/*.{ts,tsx,css}",
  "packages/dsh-integration/image/resources/**/*.{mjs,css}"];
const failures: string[] = [];
for (const pattern of paths) {
  for await (const rawPath of new Bun.Glob(pattern).scan({ cwd: root })) {
    const path = rawPath.replaceAll("\\", "/");
    if (path.startsWith("packages/opensandbox-cluster/") || path.includes("/dist/") || path === "packages/ui/src/theme.ts") continue;
    const source = await Bun.file(root + path).text();
    failures.push(...checkGeometry(path, source), ...checkUiConventions(path, source));
    for (const [index, line] of source.split("\n").entries()) {
      // This checks palette ownership; it does not replace browser contrast or layout review.
      if (/#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})\b|\b(?:rgb|hsl)a?\(\s*\d/i.test(line)) {
        failures.push(`${path}:${index + 1}: Use a --ms-* variable or an Ant Design semantic token instead of a literal color.`);
      }
      if (/\bConfigProvider\b/.test(line) && path !== "packages/ui/src/provider.tsx") {
        failures.push(`${path}:${index + 1}: Configure Ant Design only in @mothership/ui's ThemeProvider.`);
      }
      if (/\bcolor\s*=\s*["'](?:red|orange|gold|yellow|lime|green|cyan|blue|geekblue|purple|magenta|pink)["']/.test(line)) {
        failures.push(`${path}:${index + 1}: Use semantic status colors instead of a named palette color.`);
      }
    }
  }
}
if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log("UI palette, geometry and theme ownership checks passed.");
