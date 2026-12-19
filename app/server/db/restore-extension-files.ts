import { restoreExtensionFiles } from "@mothership/console-extensions";
import { createS3ObjectStore } from "@mothership/oss";
import { storageConfig } from "../config";
import { ConfigurationError, runOperatorCommand } from "../operator-errors";
import { openDatabase } from "./database";

// 不在正常迁移、启动或包回退时执行。必须由运维显式确认使用离线恢复副本。
await runOperatorCommand("DATABASE_OPEN", async stage => {
  if (process.argv.length !== 3 || process.argv[2] !== "--offline")
    throw new ConfigurationError("CONFIG_EXTENSION_RESTORE_OFFLINE_REQUIRED");
  const url = process.env.DATABASE_URL;
  if (!url) throw new ConfigurationError("CONFIG_DATABASE_URL_REQUIRED");
  const storage = storageConfig();
  if (!storage) throw new ConfigurationError("CONFIG_S3_INCOMPLETE");
  const { db, client } = openDatabase(url);
  try {
    stage("EXTENSION_FILE_RESTORE_FAILED");
    const store = createS3ObjectStore(storage);
    try {
      const count = await restoreExtensionFiles(db, store);
      console.log(`Restored ${count} extension file entries.`);
    } finally { store.close(); }
    stage("DATABASE_CLOSE");
  } finally { await client.end(); }
});
