import type { Brand } from "@mothership/ui/brand";

export type StandaloneDescriptor = {
  formatVersion: 1;
  templateVersion: string;
  templateSha256: string;
  buildVersion: string;
  appearanceSha256: string;
  brandSha256: string;
  patchSha256: string;
  nodeVersion: string;
  dshVersion: string;
  pnpmVersion: string;
};
type Application = {
  name: string;
  version: string;
  description: string;
  brand: unknown;
  signal?: AbortSignal;
  maxBundleBytes?: number;
};
type Plugin = { name: string; version: string; sha256: string; size?: number };
type Receipt = { bytes: number; artifactSha256: string };

/** Projects public appearance fields in canonical order, reporting invalid source data. */
export function projectStandaloneBrand(value: unknown): { brand: Brand; fallback: boolean };
/** Returns the identity of the released template, public brand and exact runtime. */
export function standaloneDescriptor(brand: unknown): Promise<StandaloneDescriptor>;
/** Writes only to a new file and checks the digest of each frozen input while streaming. */
export function buildStandaloneArchive(options: Application & {
  output: string;
  plugins: readonly (Plugin & ({ path: string; size: number } | { bytes: Uint8Array }))[];
}): Promise<Receipt>;
/** Compares the canonical envelope to trusted bytes and passes each business Bundle to inspection in order. */
export function verifyStandaloneArchive(options: Application & {
  plugins: readonly Plugin[];
  source: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array>;
  inspect: (bytes: Buffer, index: number) => Promise<void>;
}): Promise<Receipt>;
