import type { ResourceAccess, ResourceScope, SystemPublicationDependencies } from "@mothership/publications";
import { z } from "zod";
import type { ResourceDeclaration } from "../contracts";

const text = (length: number) => z.string().trim().min(1).max(length).regex(/^[^\u0000-\u001f]+$/);
const identifier = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/).refine(key => !Object.hasOwn(Object.prototype, key) && key !== "prototype");
const fields = z.record(identifier, text(120)).refine(values => Object.keys(values).length <= 16);

/** Parse the declaration at installation, before importing any enterprise module. */
export const resourceDeclarationSchema = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  title: text(120),
  protocol: z.int().positive(),
  fields, inputs: fields,
  tool: identifier,
  description: text(600),
}) satisfies z.ZodType<ResourceDeclaration>;

/** Server-only handler. The host derives all form values from the authorized version. */
export type ResourceRegistration = ResourceDeclaration & {
  installationId: string;
  packageKey: string;
  generation: string;
  run(args: { definition: Record<string, string>; input: Record<string, string>; signal: AbortSignal }): string | Promise<string>;
};

/** Only registrations active in this process and in durable installation state are returned. */
export type ResourceRegistry = (connection?: SystemPublicationDependencies["db"]) => Promise<readonly ResourceRegistration[]>;

/** Trusted control-plane readers for the runtime and publication hooks. */
export type ExtensionResourceDependencies = SystemPublicationDependencies & {
  registry: ResourceRegistry;
  access: ResourceAccess;
  authorizeAgent(scope: ResourceScope, agentVersionId: string, versionId: string): Promise<boolean>;
};
