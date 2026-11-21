import { pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { organization } from "@mothership/identity/db";

export const modelGrant = pgTable("model_grants", {
  id: uuid().primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organization.id),
  alias: text().notNull(),
}, (table) => [unique().on(table.organizationId, table.alias)]);
