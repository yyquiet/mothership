import type * as React from "react";
/** Components are supplied by the host to share its React runtime and theme. */
export type Register = (host: {
  React: typeof React;
  ui: Record<"Button" | "Input" | "Alert" | "Space" | "Card" | "Typography" | "Form", React.ElementType>;
  api: {
    canCall(operation: string): boolean;
    call(operation: string, input?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  };
}) => { pages?: Record<string, React.ComponentType>; slots?: Record<string, React.ComponentType<{ knowledgeId: string }>> };
