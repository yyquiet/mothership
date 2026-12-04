import { fileURLToPath } from "node:url";
import { buildClient } from "../image/build/client.mjs";

if (!process.argv[2]) throw Error("Supply a disposable output directory for the controlled native bundle");
await buildClient(
  new URL("../image/plugins/", import.meta.url),
  process.argv[2],
  fileURLToPath(new URL("./plugin-market-client-fixture.mjs", import.meta.url)),
);
