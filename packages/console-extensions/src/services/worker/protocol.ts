import type { Invocation, ScheduleInvocation, ServiceActor } from "@mothership/console-sdk/server";

/** IPC 只传业务数据。身份、能力、代次以及父进程中的真实对象都不从子进程恢复。 */
export type Call =
  | { kind: "service"; key: string; method: string; actor: ServiceActor; input: Record<string, unknown>; requestId: string }
  | { kind: "operation"; key: string; requestId: string; actor: Invocation["actor"]; input: Invocation["input"]; stream: boolean }
  | { kind: "schedule"; key: string; task: Pick<ScheduleInvocation, "runId" | "scheduledAt" | "trigger"> }
  | { kind: "resource"; key: string; definition: Record<string, string>; input: Record<string, string> };

export type Boot = {
  installationId: string; source: string;
  handlers: string[]; resources: string[]; schedules: string[];
  services?: Record<string, string[]>;
};
export type Command =
  | { type: "boot"; boot: Boot }
  | { type: "ping"; nonce: number }
  | { type: "shutdown" }
  | { type: "run"; id: string; call: Call; services?: Record<string, string[]>; storage: boolean; transfers?: boolean; resourceStorage?: "file" | "space";
      models: false | "chat" | "stream" }
  | { type: "ack" | "cancel"; id: string }
  | { type: "reply"; id: string; seq: number; value?: unknown; failure?: string };

export type Event =
  | { type: "ready" | "invalid" | "cleanupFailed" }
  | { type: "pong"; nonce: number }
  | { type: "log"; id: string; level: "info" | "warn" | "error" }
  | { type: "cap"; id: string; seq: number; method: string; args: unknown[] }
  | { type: "result" | "chunk"; id: string; value: unknown }
  | { type: "end"; id: string }
  | { type: "error"; id: string; failure?: string };
