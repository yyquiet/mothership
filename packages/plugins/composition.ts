/** Server/Host-only bounded native Bundle composition. This entry point never imports the application or database. */
export { composePluginBundle, inspectCompositionSource, PluginCompositionError, publicCompositionIssues } from "./src/services/composition";
export type { CompositionInput, CompositionSourceInput, CompositionSourcePreview, CompositionIssue } from "./src/services/composition";
