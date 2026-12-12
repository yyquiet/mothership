/** Public capabilities from the currently enabled model revision. */
export type ModelDefinition = { alias: string; contextWindow: number; supportsImages?: boolean };

/** Private connection to the platform-managed LiteLLM instance. */
export type ModelGateway = { baseURL: URL; key: string };
