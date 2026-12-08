import { createBigQueryClient, lookupDailyTable } from "./google.js";
import { isDailyExportCron, normalizeCron } from "./cron.js";
import {
    bigQueryDetailsEnabled,
    dateLabel,
    DAY_MS,
    getExportedDailyReport,
    getRecentReport,
    propertyDate
} from "./reports.js";
import { deliverDailyReport, deliverTelegramMessage } from "./telegram.js";

const DELIVERY_LEASE_MS = 5 * 60 * 1000;
const WEDNESDAY_CRON = /^\d{1,2} \d{1,2} [*?] \* (?:WED|4)$/;

export async function runScheduledReport(controller, env) {
    const cron = normalizeCron(controller.cron);
    const today = propertyDate(env, controller.scheduledTime);
    if (isDailyExportCron(cron)) {
        if (!bigQueryDetailsEnabled(env))
            throw new Error("Set ENABLE_BIGQUERY_DETAILS=true to run the daily export trigger.");
        await checkForDailyExport(env, today);
        return;
    }
    if (WEDNESDAY_CRON.test(cron)) {
        const text = await getRecentReport(env, "weekly", today);
        await deliverTelegramMessage(env, text);
        return;
    }
    throw new Error(`Unknown analytics Cron Trigger: ${controller.cron}`);
}

async function checkForDailyExport(env, today) {
    const db = env.REPORT_STATE;
    if (!db) throw new Error("Add the REPORT_STATE D1 binding to enable daily delivery.");
    const yesterday = dateLabel(today - DAY_MS);
    await db
        .prepare("INSERT INTO daily_report_delivery (report_date) VALUES (?) ON CONFLICT DO NOTHING")
        .bind(yesterday)
        .run();

    // Keep checking recent pending dates when Google publishes an export late.
    const { results: pending } = await db
        .prepare(
            `
    SELECT report_date FROM daily_report_delivery
    WHERE sent_at_ms IS NULL AND report_date BETWEEN ? AND ?
      AND (lease_until_ms IS NULL OR lease_until_ms <= ?)
    ORDER BY report_date DESC`
        )
        .bind(dateLabel(today - 4 * DAY_MS), yesterday, Date.now())
        .all();
    if (!pending.length) return;
    const client = await createBigQueryClient(env);

    for (const { report_date: date } of pending) {
        const table = await lookupDailyTable(client, date);
        if (!table) continue;

        const lease = crypto.randomUUID();
        const now = Date.now();
        const claim = await db
            .prepare(
                `
      UPDATE daily_report_delivery SET lease_token = ?, lease_until_ms = ?
      WHERE report_date = ? AND sent_at_ms IS NULL
        AND (lease_until_ms IS NULL OR lease_until_ms <= ?)`
            )
            .bind(lease, now + DELIVERY_LEASE_MS, date, now)
            .run();
        if (claim.meta.changes !== 1) continue;

        const text = await getExportedDailyReport(client, date, table);
        await deliverDailyReport(env, date, `${text}\n\n📥 First daily export · GA4 may still add late events.`);
        await db
            .prepare(
                `
      UPDATE daily_report_delivery SET sent_at_ms = ?, lease_token = NULL, lease_until_ms = NULL
      WHERE report_date = ? AND lease_token = ?`
            )
            .bind(Date.now(), date, lease)
            .run();
        return;
    }
}
