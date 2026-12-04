import { buildClient } from "../build/client.mjs";

await buildClient(new URL(".", import.meta.url), process.argv[2]);
