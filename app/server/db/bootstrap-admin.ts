import { syncAuthorization } from "@mothership/authorization";
import { createIdentityModule } from "@mothership/identity";
import { ConfigurationError, runOperatorCommand } from "../operator-errors";
import { openDatabase } from "./database";

await runOperatorCommand("DATABASE_OPEN", async stage => {
  const { DATABASE_URL, BETTER_AUTH_SECRET, MOTHERSHIP_URL, ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
  if (!DATABASE_URL || !BETTER_AUTH_SECRET || !MOTHERSHIP_URL || !ADMIN_EMAIL || !ADMIN_PASSWORD) {
    throw new ConfigurationError(
      "请设置 DATABASE_URL、BETTER_AUTH_SECRET、MOTHERSHIP_URL、ADMIN_EMAIL 和 ADMIN_PASSWORD。",
      "Set DATABASE_URL, BETTER_AUTH_SECRET, MOTHERSHIP_URL, ADMIN_EMAIL and ADMIN_PASSWORD.",
    );
  }
  const { db, client } = openDatabase(DATABASE_URL);
  try {
    stage("AUTHORIZATION_SYNC");
    await syncAuthorization(db);
    stage("ADMIN_BOOTSTRAP");
    const identity = createIdentityModule({ db, secret: BETTER_AUTH_SECRET, baseURL: MOTHERSHIP_URL });
    await identity.bootstrapAdmin({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD, name: "Platform administrator" });
    console.info("Platform administrator is ready.");
    stage("DATABASE_CLOSE");
  } finally {
    await client.end();
  }
});
