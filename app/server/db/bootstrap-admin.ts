import { syncAuthorization } from "@mothership/authorization";
import { createIdentityModule } from "@mothership/identity";
import { openDatabase } from "./database";

const { DATABASE_URL, BETTER_AUTH_SECRET, MOTHERSHIP_URL, ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
if (!DATABASE_URL || !BETTER_AUTH_SECRET || !MOTHERSHIP_URL || !ADMIN_EMAIL || !ADMIN_PASSWORD) {
  throw new Error("DATABASE_URL, BETTER_AUTH_SECRET, MOTHERSHIP_URL, ADMIN_EMAIL and ADMIN_PASSWORD are required");
}
const { db, client } = openDatabase(DATABASE_URL);
try {
  await syncAuthorization(db);
  const identity = createIdentityModule({ db, secret: BETTER_AUTH_SECRET, baseURL: MOTHERSHIP_URL });
  await identity.bootstrapAdmin({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD, name: "Platform administrator" });
  console.info("Platform administrator is ready.");
} finally {
  await client.end();
}
