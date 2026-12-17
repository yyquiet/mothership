export type Source = "builtin" | "extension";
export const statuses = ["running", "cancelling", "success", "failed", "cancelled", "timeout", "skipped", "interrupted"] as const;
export type Status = typeof statuses[number];
export type Trigger = "scheduled" | "manual";
export type Plan = { enabled: boolean; cron: string; timeoutSeconds: number };
export type Overrides = { [K in keyof Plan]: Plan[K] | null };
export interface Run {
  id: string;
  taskId: string;
  source: Source;
  ownerId: string;
  owner: string;
  key: string;
  title: string;
  version: string;
  trigger: Trigger;
  actorId: string | null;
  status: Status;
  scheduledAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  reason: string | null;
  reasonCode?: string | null;
}
export interface Task extends Plan {
  id: string;
  source: Source;
  ownerId: string;
  owner: string;
  version: string;
  key: string;
  title: string;
  revision: number;
  defaults: Plan;
  overrides: Overrides;
  next: string | null;
  active: { id: string; status: "running" | "cancelling" } | null;
  last: Run | null;
}
export interface Overview {
  tasks: Task[];
  unavailable: string[];
  registrationFailures?: { owner: string; code: string; message: string }[];
  success: number;
  failed: number;
}
