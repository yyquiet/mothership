import type { Manifest } from "@mothership/console-sdk";
/** Account-filtered public navigation and allowed operations. */
export type CatalogItem = Pick<Manifest, "pages" | "slots" | "operations" | "key"> & {
  id: string; generation: string; digest: string;
};
/** Artifact metadata for installation confirmation, without configuration values. */
export type Candidate = { manifest: Manifest; digest: string };
/** Persisted intent is separate from the code activated by the last startup. */
export type Installation = {
  id: string; key: string; revision: number; desired: string | null; running: string | null;
  failure: string | null; history: Candidate[]; bindings: number;
};
