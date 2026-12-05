import { publicPluginLocation } from "./sensitive-path";

/** Verified image properties supplied by the application composition root. */
export interface PluginCompatibility {
  readonly dshVersion: string;
  readonly hostPeers: Readonly<Record<string, string>>;
  readonly clientBootstrap: readonly string[];
  /** Image Client modules installed dynamically by a named Host. */
  readonly clientProviders?: Readonly<Record<string, string>>;
  readonly clientGraph: readonly string[];
  readonly clientSeeds: readonly string[];
  readonly hostImports: readonly string[];
  readonly hostRequires: readonly string[];
  readonly patchModules: readonly string[];
  readonly nodeBuiltins: readonly string[];
  readonly profileRows: readonly {
    readonly id: string;
    readonly name: string;
    readonly group?: boolean;
    readonly parent?: string;
    readonly enabled: boolean;
  }[];
  readonly reservedPackages: readonly string[];
  readonly reservedRows: readonly string[];
}

/** Trusted deployment limits. Byte limits include framing for the incoming compressed/uncompressed streams. */
export interface ArchiveLimits {
  compressedBytes: number;
  unpackedBytes: number;
  fileBytes: number;
  files: number;
}

/** The caller chooses an exact DSH image and supplies its independently verified capabilities. */
export interface InspectionOptions {
  signal?: AbortSignal;
  /** Wall-clock cutoff also checked before synchronous manifest analysis. */
  deadline?: number;
  dshVersion: string;
  limits?: ArchiveLimits;
  compatibility: PluginCompatibility;
}

/** Stable rejection classification, without echoing untrusted source into diagnostics. */
export class PluginInspectionError extends Error {
  constructor(
    readonly code:
      | "archive-limit"
      | "archive-path"
      | "archive-type"
      | "invalid-archive"
      | "manifest"
      | "missing-entry"
      | "install-script"
      | "sensitive-file"
      | "dsh-version"
      | "open-dependency"
      | "reserved",
    readonly location?: string,
  ) {
    super("Plugin inspection rejected: " + code);
  }
}

/** Includes a package location only after its public diagnostic projection succeeds. */
export function reject(code: PluginInspectionError["code"], location?: string): never {
  throw new PluginInspectionError(code, publicPluginLocation(location));
}

/** An immutable, memory-bounded package index. No candidate file reaches the filesystem. */
export type ArchiveIndex = Map<string, { bytes: Buffer; sha256: string }>;
