import { fileURLToPath } from "node:url";

// Test processes use an explicit build input without requiring Docker or a populated dist directory.
process.env.DSH_BUILD_CATALOG ??= fileURLToPath(new URL("./catalog-fixture.json", import.meta.url));
