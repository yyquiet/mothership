import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

export type Role = "member" | "admin";
export interface IdentityDependencies { db: PostgresJsDatabase; baseURL: string; secret: string }
export interface Actor { userId: string; email: string; platformAdmin: boolean }
export class IdentityError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
