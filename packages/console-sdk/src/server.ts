/** Per-call capabilities. Secrets never enter the public configuration projection. */
export interface Invocation {
  actor: { userId: string };
  input: Record<string, string | number | boolean>;
  signal: AbortSignal;
  config: {
    read(): { revision: number; values: Record<string, string>; configured: string[] };
    update(expectedRevision: number, patch: Record<string, string>): Promise<number>;
  };
  secrets: { get(key: string): string | undefined };
}
/** Only declared handlers and tools may be returned by activate. */
export interface Contribution {
  handlers?: Record<string, (request: Invocation) => unknown>;
  resources?: Record<
    string,
    (request: { definition: Record<string, string>; input: Record<string, string>; signal: AbortSignal }) => string | Promise<string>
  >;
  dispose?: () => void | Promise<void>;
}
/** Activation is registration only. Business operations run with a verified invocation. */
export type Activate = (context: { installationId: string }) => Contribution | Promise<Contribution>;
