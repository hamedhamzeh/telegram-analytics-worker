import { readFile, writeFile } from "node:fs/promises";
import { isDailyExportCron, normalizeCron } from "../src/cron.js";

const databaseId = process.env.REPORT_STATE_D1_ID?.trim() ?? "";
const databaseName = process.env.REPORT_STATE_D1_NAME?.trim() ?? "";
const dailyCron = normalizeCron(process.env.DAILY_EXPORT_CRON ?? "");

if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(databaseId) ||
    databaseId === "00000000-0000-0000-0000-000000000000") {
  throw new Error("Set REPORT_STATE_D1_ID to the UUID of your existing D1 database.");
}
if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(databaseName)) {
  throw new Error("Set REPORT_STATE_D1_NAME to your D1 database name (letters, numbers, dashes or underscores).");
}
if (!isDailyExportCron(dailyCron)) {
  throw new Error("Set DAILY_EXPORT_CRON to your four-hour cron expression, for example 0 */4 * * *.");
}

const baseConfig = new URL("../wrangler.jsonc", import.meta.url);
const fullConfig = new URL("../wrangler.full.generated.json", import.meta.url);
const config = JSON.parse(await readFile(baseConfig, "utf8"));
config.triggers.crons.push(dailyCron);
config.vars = { ...config.vars, ENABLE_BIGQUERY_DETAILS: "true" };
config.d1_databases = [{
  binding: "REPORT_STATE",
  database_name: databaseName,
  database_id: databaseId,
  migrations_dir: "migrations",
}];

await writeFile(fullConfig, `${JSON.stringify(config, null, 2)}\n`);
