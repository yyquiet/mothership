import { createSystemPublications, systemPublicationRoutes, type SystemPublicationDependencies } from "@mothership/publications";
import { t } from "elysia";

type Draft = { text: string };
type Version = { content: string };
const schema = t.Object({ text: t.String() });

/** Compiles the public factory contracts without creating a runtime service. */
export function checkPublicationContracts(dependencies: SystemPublicationDependencies) {
  const options = { ...dependencies, kind: "skill" as const };
  const routes = { ...options, schema, path: "/api/skills" };
  const preparePublish = ({ text }: Draft): Version => ({ content: text });

  // @ts-expect-error A distinct version shape requires a transformation.
  createSystemPublications<Draft, Version>(options);
  // @ts-expect-error The HTTP factory must enforce the same transformation.
  systemPublicationRoutes<typeof schema, Version>(routes);

  return {
    unchanged: createSystemPublications<Draft>(options),
    widened: createSystemPublications<Draft, { text?: string }>(options),
    converted: createSystemPublications<Draft, Version>({ ...options, preparePublish }),
    unchangedHttp: systemPublicationRoutes(routes),
    convertedHttp: systemPublicationRoutes<typeof schema, Version>({ ...routes, preparePublish }),
  };
}
