import type { Manifest } from "@mothership/console-sdk";
/** Account-filtered navigation and operations. Bound pages use only the resource URL. */
export type CatalogItem = Pick<Manifest, "slots" | "operations" | "key" | "groups" | "directory"> & {
  pages: (Manifest["pages"][number] & { resourceType?: string })[];
  id: string;
  generation: string;
  digest: string;
};
/** Artifact metadata without configuration values. */
export type Candidate = { manifest: Manifest; digest: string };
/** Null counts indicate unavailable or restricted data, never zero impact. */
export type ExtensionImpact = {
  resources: number | null;
  versions: number | null;
  grants: number | null;
  references: number | null;
  referenceLabels?: string[];
};
/** Persisted intent is separate from the code activated by the last startup. */
export type Installation = {
  id: string;
  key: string;
  revision: number;
  configRevision: number;
  desired: string | null;
  running: string | null;
  uninstalled: boolean;
  cleanupPending: boolean;
  failure: string | null;
  history: (Candidate & { available: boolean })[];
  bindings: number;
  impact?: ExtensionImpact;
};
/** Startup manifest from the actual host, including deployment-dependent entries. */
export type Builtin = { key: string; configured: boolean; conditional: boolean };
/** Management-only inventory. The snapshot identifies the exact intent being confirmed. */
export type Summary = {
  items: Installation[];
  storage: boolean;
  safe: boolean;
  sdkVersion: string;
  builtins: Builtin[];
  hasDirectory: boolean;
  restart: { mode: "automatic" | "manual" | "denied"; bootId: string; snapshot: string; pending: boolean };
};
