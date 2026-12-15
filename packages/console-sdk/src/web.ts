import type * as React from "react";
import type { Manifest } from "./index";

/** 挂载点决定宿主传入的参数，清单不能指定或覆盖这些值。 */
export type SlotProps = {
  "knowledge.detail.tabs": { knowledgeId: string };
  "header.actions": {};
  "account.menu": {};
};
type Point = Manifest["slots"][number]["at"];
type SlotComponent = { [P in Point]: React.ComponentType<SlotProps[P]> }[Point];

/** Components are supplied by the host to share its React runtime and theme. */
export type Register = (host: {
  React: typeof React;
  ui: Record<"Button" | "Input" | "Alert" | "Space" | "Card" | "Typography" | "Form", React.ElementType>;
  api: {
    canCall(operation: string): boolean;
    call(operation: string, input?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
    /** 仅用于流式 POST。取消或提前退出只停止接收，已发出的模型请求仍可能继续生成并计费。 */
    stream(operation: string, input?: Record<string, unknown>, signal?: AbortSignal): AsyncIterable<Record<string, string | number | boolean>>;
  };
}) => {
  pages?: Record<string, React.ComponentType>;
  slots?: Record<string, SlotComponent>;
};
