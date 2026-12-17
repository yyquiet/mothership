import type * as React from "react";
import type { ConfigScope, Manifest } from "./index";
import type { Extension, InputOf, OperationOf, OutputOf } from "./declaration";

/** 挂载点决定宿主传入的参数，清单不能指定或覆盖这些值。 */
export type SlotProps = {
  "knowledge.detail.tabs": { knowledgeId: string };
  "header.actions": {};
  "account.menu": {};
};
type Point = Manifest["slots"][number]["at"];
type SlotComponent = { [P in Point]: React.ComponentType<SlotProps[P]> }[Point];

/** 返回可编辑的已保存值。密钥仅在 configured 中出现字段名。 */
export type ConfigurationView = {
  fields: Manifest["config"];
  revision: number;
  values: Record<string, unknown>;
  configured: string[];
  pending: string[];
};

/** Components are supplied by the host to share its React runtime and theme. */
export type Register = (host: {
  React: typeof React;
  /** 随宿主语言更新，词典仅属于当前安装版本。 */
  useText(): (key: string, fallback: string) => string;
  config: {
    canEdit(scope: ConfigScope): boolean;
    read(scope: ConfigScope): Promise<ConfigurationView>;
    update(scope: ConfigScope, revision: number, values: Record<string, unknown>): Promise<{ revision: number }>;
  };
  ui: Record<"Button" | "Input" | "Alert" | "Space" | "Card" | "Typography" | "Form", React.ElementType>;
  api: {
    canCall(operation: string): boolean;
    call(operation: string, input?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
    /** 仅用于流式 POST。取消或提前退出只停止接收，已发出的模型请求仍可能继续生成并计费。 */
    stream(operation: string, input?: Record<string, unknown>, signal?: AbortSignal): AsyncIterable<Record<string, unknown>>;
  };
}) => {
  pages?: Record<string, React.ComponentType>;
  slots?: Record<string, SlotComponent>;
};

type Normal<T extends Extension> = Exclude<OperationOf<T>, { stream: true }>;
type Stream<T extends Extension> = Extract<OperationOf<T>, { stream: true }>;
type Args<O extends OperationOf<Extension>> = O extends { input: import("zod").ZodObject } ? [input: InputOf<O>, signal?: AbortSignal] : [input?: undefined, signal?: AbortSignal];
/** 页面只可调用声明中的操作，类型引用不会把 Zod 或宿主引入浏览器。 */
export type WebHost<T extends Extension> = Omit<Parameters<Register>[0], "api"> & {
  api: {
    canCall(key: OperationOf<T>["key"]): boolean;
    call<K extends Normal<T>["key"]>(key: K, ...args: Args<Extract<Normal<T>, { key: K }>>): Promise<OutputOf<Extract<Normal<T>, { key: K }>>>;
    stream<K extends Stream<T>["key"]>(key: K, ...args: Args<Extract<Stream<T>, { key: K }>>): AsyncIterable<OutputOf<Extract<Stream<T>, { key: K }>>>;
  };
};
