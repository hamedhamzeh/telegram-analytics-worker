# BigQuery visitor details and automatic delivery

Start with a working `/daily` summary from the [main setup guide](../README.md#first-reply). BigQuery adds event-level detail to `/daily`. D1 is required for automatic delivery, where the Worker checks for a new daily export every four hours and records which dates it has sent.

## Add visitor details

1. In the Google Cloud project that owns the bot’s service account, enable the [BigQuery API](https://console.cloud.google.com/apis/library/bigquery.googleapis.com).
2. In your GA4 property, open **Admin → Product links → BigQuery Links → Link**. Choose that project and a data location. Select the website’s web stream and **Daily** export. [Set up GA4 BigQuery Export](https://support.google.com/analytics/answer/9823238)
3. In **BigQuery Studio → Explorer → your project → Datasets**, look for `analytics_<GA4 property ID>` and its first `events_YYYYMMDD` table. Daily export usually starts within about a day. The Worker reads the table’s location from BigQuery. [Export schema and delivery](https://support.google.com/analytics/answer/7029846)
4. In **Google Cloud → IAM & Admin → IAM**, grant the existing service account **BigQuery Job User** on the project. Open the `analytics_…` dataset in BigQuery and use **Sharing → Permissions → Add principal** to grant **BigQuery Data Viewer** on that dataset. [BigQuery query permissions](https://docs.cloud.google.com/bigquery/docs/running-queries#required_roles)
5. In **Worker → Settings → Variables and Secrets**, add the runtime Text variable `ENABLE_BIGQUERY_DETAILS` with value `true`. Send `/daily YYYY-MM-DD` for a date with a published table.

The report lists up to ten new visitors and ten returning active visitors, ordered by engagement. Each row shows the recorded country and time with the site in focus. Engagement over 30 seconds includes time by page when the export supports attribution. Large reports arrive as a text attachment. The report groups GA4’s browser-level identifiers internally and labels visitors by row number. GA4’s aggregate reports can differ from raw BigQuery counts. Dates without an export use the GA4 summary. [GA4 export and reporting differences](https://support.google.com/analytics/answer/9358801)

The BigQuery sandbox supports daily exports within its usage limits and expires tables after 60 days. Data starts exporting after you link the property. [BigQuery sandbox limits](https://docs.cloud.google.com/bigquery/docs/sandbox#limitations)

## Enable automatic daily delivery

1. In Cloudflare, create a D1 database or select the one already bound to the Worker. Record its name and database UUID from the dashboard.
2. Initialize the table once. In the database’s **Console**, execute the SQL in [the migration](../migrations/0001_daily_report_delivery.sql). The migration can also be applied with Wrangler as shown below. It uses `CREATE TABLE IF NOT EXISTS`, which preserves prior delivery records.
3. Supply the following build variables locally or in **Worker → Settings → Builds → Build variables and secrets**. `ENABLE_BIGQUERY_DETAILS=true` belongs in the Worker’s runtime settings from the previous section. [Cloudflare build variables](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/#build-variables-and-secrets)

   - `REPORT_STATE_D1_ID` holds the D1 database UUID.
   - `REPORT_STATE_D1_NAME` holds the database name.
   - `DAILY_EXPORT_CRON` holds the four-hour cron expression. Use `0 */4 * * *` for a new schedule. For an existing trigger, copy the exact expression from the dashboard.

   For a local PowerShell deployment, replace the two example resource values before running these commands:

   ```powershell
   $env:REPORT_STATE_D1_ID = '<your D1 database UUID>'
   $env:REPORT_STATE_D1_NAME = '<your D1 database name>'
   $env:DAILY_EXPORT_CRON = '0 */4 * * *'
   node scripts/prepare-full-config.js
   ```

4. If you initialized the table in the dashboard, go straight to deployment. To initialize it through Wrangler, run:

   ```powershell
   npx wrangler d1 migrations apply REPORT_STATE --remote --config wrangler.full.generated.json
   ```

5. Deploy with `npm run deploy:full` locally or as the Workers Builds deploy command. The command validates the build variables, generates the ignored `wrangler.full.generated.json`, binds the named database as `REPORT_STATE`, and sets both the weekly and daily triggers. For a dashboard-only deployment, use the [paste-ready bundle](../README.md#deploy-through-the-dashboard-instead), add the D1 database under **Worker → Bindings**, name the binding `REPORT_STATE`, and add the four-hour trigger under **Settings → Triggers**. [D1 bindings](https://developers.cloudflare.com/d1/get-started/#3-bind-your-worker-to-your-d1-database) · [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)

When a check finds a daily export, it sends that date's report. Google can still append late events afterward. After a successful send, the D1 row has a `sent_at_ms` value. On the next check, verify the same date remains marked as sent and Telegram receives no second automatic message for it. In the D1 Console you can inspect send state with:

```sql
SELECT report_date, sent_at_ms
FROM daily_report_delivery
ORDER BY report_date DESC
LIMIT 7;
```

## Migrate an existing Worker

1. Before connecting GitHub, record the active deployment version, Worker URL, both cron expressions, and the D1 binding’s database name and UUID. Keep those notes outside Git. Keep your existing webhook registered to the same URL.
2. Create an empty **private** GitHub repository and push your local `main` branch to it. In **Workers & Pages → existing Worker → Settings → Builds → Connect**, choose that repo and select `main` for production. The Worker name must match `name` in `wrangler.jsonc`. Set the **Build command** to `npm test` and the **Deploy command** to `npm run deploy:full` for an installation that already sends daily BigQuery reports. [Connect an existing Worker](https://developers.cloudflare.com/workers/ci-cd/builds/#connect-an-existing-worker)
3. Save the three build variables from the previous section and set `ENABLE_BIGQUERY_DETAILS=true` under the runtime settings **before triggering the first production build**. Use the existing D1 UUID, name, and exact four-hour expression. Confirm the migration table exists before the first scheduled check. If preview builds are enabled, use isolated preview resources or disable preview builds during migration. [Workers Builds configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)
4. Push a commit to `main` and verify the build deploys to the same Worker. In Telegram, try `/daily YYYY-MM-DD` for an exported date, `/weekly`, and `/monthly`. Confirm both triggers and the original `REPORT_STATE` binding in the dashboard. Verify the first scheduled runs in Cloudflare’s Cron Events or Worker logs and in Telegram.
5. If the deployment fails the live checks, restore the recorded working version in **Deployments** and verify the cron expressions and D1 binding against your notes before retrying. [Cloudflare rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
6. After the private deployment and the GA4-only setup are verified, add a **Deploy to Cloudflare** button pointing to the actual GitHub repository URL. Commit and push that README change, then change the repository visibility to public under the included MIT license. [Deploy to Cloudflare buttons](https://developers.cloudflare.com/workers/platform/deploy-buttons/)

## Common fixes

- **Only summary totals appear.** Check `ENABLE_BIGQUERY_DETAILS` and confirm there is an `events_YYYYMMDD` table for the requested date in the same project as the service account. Recent exports may still be pending.
- **BigQuery reports HTTP 403.** A table lookup needs dataset-level **BigQuery Data Viewer**. A query also needs **BigQuery Job User** on the project. Confirm the roles belong to the service account email in the Worker’s key and that the BigQuery API is enabled.
- **Telegram is silent.** Press **Start**, verify the private chat ID, and make sure Telegram’s registered `/telegram` URL and webhook secret match the Worker. Try `/help` before retrying a report. [Telegram webhook info](https://core.telegram.org/bots/api#getwebhookinfo)
- **Scheduled run reports an absent binding or missing table.** Verify `REPORT_STATE` points to the intended D1 database and run the idempotent migration there. Check the build used `npm run deploy:full` and the four-hour expression matches the dashboard.
