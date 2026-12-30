import { publicPluginLocation } from "./sensitive-path";
import { publicPluginDiagnostic, type PluginDiagnostic, type PluginDiagnosticRule } from "../../diagnostics";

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
  /** Native platform package names cannot be claimed as plugin roots. */
  readonly reservedRoots?: readonly string[];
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

/** Stable inspection reasons accepted by the plugin upload boundary. */
export const inspectionCodes = ["archive-limit", "archive-path", "archive-type", "invalid-archive", "manifest", "missing-entry", "install-script", "sensitive-file", "dsh-version", "open-dependency", "reserved"] as const;

/** Stable rejection classification, without echoing untrusted source into diagnostics. */
export class PluginInspectionError extends Error {
  readonly diagnostic?: PluginDiagnostic;
  constructor(
    readonly code: typeof inspectionCodes[number],
    readonly location?: string,
    diagnostic?: PluginDiagnostic,
  ) {
    super("Plugin inspection rejected: " + code);
    this.diagnostic = publicPluginDiagnostic(diagnostic);
  }
}

/** Includes a package location only after its public diagnostic projection succeeds. */
export function reject(code: PluginInspectionError["code"], location?: string, diagnostic?: PluginDiagnostic): never {
  throw new PluginInspectionError(code, publicPluginLocation(location), diagnostic);
}

/** Derives positions only when rejecting, avoiding location objects on every node in large built bundles. */
export function diagnosticAt(rule: PluginDiagnosticRule, file: string, source: string, offset: number, reference?: string): PluginDiagnostic {
  let line = 1, start = 0;
  for (const match of source.slice(0, offset).matchAll(/\r\n|[\r\n\u2028\u2029]/g)) {
    line++;
    start = match.index + match[0].length;
  }
  return { rule, file, line, column: offset - start + 1, ...(reference && { reference }) };
}

/** An immutable, memory-bounded package index. No candidate file reaches the filesystem. */
export type ArchiveIndex = Map<string, { bytes: Buffer; sha256: string; mode?: number }>;
