# Telegram Analytics Worker

Get website traffic reports in your private Telegram chat. The Worker reads an existing Google Analytics 4 (GA4) property and sends a weekly digest. Ask for a daily, weekly, or monthly report whenever you need one. BigQuery and Cloudflare D1 can add individual visitor rows and automatic daily delivery.

A daily summary with fictional numbers looks like this:

```text
📊 Daily GA4 summary · 2026-03-10
👥 Total visitors: 42
🆕 New users: 16

🏙️ Top 5 cities by visitors
1. Toronto, Canada · 12
```

## First reply

Use Node.js 22.13 or later, a Cloudflare account, a Telegram account, and a website that already sends data to GA4.

1. [Create a Telegram bot and find your chat ID](#1-create-your-telegram-bot).
2. [Give a Google service account Viewer access to your GA4 property](#2-connect-google-analytics).
3. [Deploy the Worker and add its runtime settings](#3-deploy-on-cloudflare).
4. [Register the Telegram webhook](#4-connect-telegram-to-the-worker), then send `/daily` in your private chat with the bot.

Telegram delivers commands and messages. GA4 supplies the counts and engagement metrics. Cloudflare runs the webhook and the weekly schedule. For optional visitor details, BigQuery stores the exported events and D1 remembers which daily reports have been delivered.

## 1. Create your Telegram bot

1. Open the official [@BotFather](https://t.me/BotFather) chat. Send `/newbot`, choose a display name and a username ending in `bot`, and save the token privately.
2. Open your new bot in Telegram and press **Start**.
3. In PowerShell, generate a one-time message and a webhook secret. Keep this window open for the rest of the setup.

   ```powershell
   $chatChallenge = "setup-$([guid]::NewGuid().ToString('N'))"
   $webhookSecret = [guid]::NewGuid().ToString('N')
   $chatChallenge
   ```

4. Send the printed `setup-…` message in the bot’s private chat. Run this block in the same PowerShell window and paste the BotFather token at the masked prompt.

   ```powershell
   & {
       $secret = Read-Host 'Paste your BotFather token' -AsSecureString
       $token = [System.Net.NetworkCredential]::new('', $secret).Password
       try {
           $updates = Invoke-RestMethod "https://api.telegram.org/bot$token/getUpdates" -ErrorAction Stop
       } catch {
           throw 'Telegram lookup failed. Check the token and whether a webhook is already registered.'
       }
       $message = $updates.result | ForEach-Object { $_.message } |
           Where-Object { $_.chat.type -eq 'private' -and $_.text -eq $chatChallenge } |
           Select-Object -Last 1
       if (-not $message) { throw 'Send the setup message in the private bot chat and retry.' }
       $message.chat.id
   }
   ```

   Save the number as `TELEGRAM_CHAT_ID`. If you already have this bot connected to a Worker, use the chat ID stored there. Telegram supports `getUpdates` until a webhook is registered. [Telegram Bot API](https://core.telegram.org/bots/api#getupdates)

## 2. Connect Google Analytics

1. In Google Cloud, select or create a project for the bot and enable the **Google Analytics Data API**. [API page](https://console.cloud.google.com/apis/library/analyticsdata.googleapis.com)
2. In **IAM & Admin → Service Accounts**, create a service account. Copy its email address. The GA4-only setup gets its report permission from Analytics. [Create a service account](https://docs.cloud.google.com/iam/docs/service-accounts-create)
3. In GA4, open your website property and go to **Admin → Property access management → Add users**. Give the service account email **Viewer** access to that property. Adding a reader requires GA4 Administrator access. [GA4 access management](https://support.google.com/analytics/answer/9305788)
4. In **GA4 → Admin → Property details**, record the numeric **Property ID** and the reporting time zone. Use an IANA time-zone name such as `America/Toronto` or `Asia/Tehran` for the Worker setting. [Find your property ID](https://developers.google.com/analytics/devguides/reporting/data/v1/property-id)
5. In Google Cloud, open the service account and select **Keys → Add key → Create new key → JSON**. Use the complete downloaded file as `GOOGLE_SERVICE_ACCOUNT_JSON`. Keep it outside the repository. If your organization disables key creation, ask its Google Cloud administrator about a permitted credential setup. [Create a service account key](https://docs.cloud.google.com/iam/docs/keys-create-delete)

## 3. Deploy on Cloudflare

From the project directory, run:

```powershell
npm ci
npm test
npx wrangler login
npm run deploy
```

The default configuration deploys `src/worker.js` as `weekly-analytics-bot` with a weekly trigger at **17:30 UTC on Wednesdays**. If you choose another Worker name, update `name` in `wrangler.jsonc` to match. For an existing installation with BigQuery and D1, follow the [existing Worker migration](docs/bigquery-and-d1.md#migrate-an-existing-worker) to deploy with both schedules and the existing database.

In **Workers & Pages → your Worker → Settings → Variables and Secrets**, add the runtime settings below. Run `$webhookSecret` in your setup PowerShell window to copy that generated value into Cloudflare.

- **Secret** `TELEGRAM_BOT_TOKEN` holds the BotFather token.
- **Secret** `TELEGRAM_CHAT_ID` holds the number from the private chat lookup.
- **Secret** `TELEGRAM_WEBHOOK_SECRET` holds the generated webhook secret.
- **Secret** `GOOGLE_SERVICE_ACCOUNT_JSON` holds the complete Google key JSON.
- **Text** `GA4_PROPERTY_ID` holds the numeric GA4 property ID.
- **Text** `GA4_TIME_ZONE` holds the property’s reporting time zone in IANA format.

Apply the settings and open the Worker URL. The `Hello World!` reply confirms it is reachable. `keep_vars: true` preserves runtime text values configured in the dashboard when Wrangler deploys. [Cloudflare Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/) · [Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/)

### Deploy through the dashboard instead

Run `npm ci` and `npm run build`. In the Worker dashboard, paste the generated `weekly-analytics-worker.js` into **Edit code** and deploy. Add the same runtime settings, and under **Settings → Triggers → Cron Triggers** add `30 17 * * WED` for the weekly digest. Edit files in `src/` and rebuild when updating the paste-ready bundle.

## 4. Connect Telegram to the Worker

In the same PowerShell window, run this block. Use the deployed Worker URL and the BotFather token when prompted.

```powershell
& {
    if (-not $webhookSecret) { throw 'Open the PowerShell window where you generated the webhook secret.' }
    $workerUrl = (Read-Host 'Worker HTTPS URL').Trim().TrimEnd('/')
    $secret = Read-Host 'Paste your BotFather token' -AsSecureString
    $token = [System.Net.NetworkCredential]::new('', $secret).Password
    $body = @{
        url = "$workerUrl/telegram"
        secret_token = $webhookSecret
        allowed_updates = @('message')
    } | ConvertTo-Json -Compress

    try {
        $result = Invoke-RestMethod "https://api.telegram.org/bot$token/setWebhook" -Method Post `
            -ContentType 'application/json' -Body $body -ErrorAction Stop
        if (-not $result.ok) { throw 'Telegram rejected the webhook.' }
    } catch {
        throw 'Webhook setup failed. Check the Worker URL and the BotFather token.'
    }
    $result | Select-Object ok, description
}
```

After `ok` shows `True`, send `/help` to verify the private chat and webhook, then send `/daily`. If `/help` works and `/daily` returns a Google access error, check the service account’s Viewer role and Data API in step 2. For webhook errors, confirm the registered URL ends in `/telegram` and that the registered secret matches the Worker setting. [Telegram webhook setup](https://core.telegram.org/bots/api#setwebhook)

## Commands and metrics

- `/daily` gives total visitors, new users, and top cities for yesterday. `/daily YYYY-MM-DD` selects a day in the property’s reporting time zone.
- `/weekly` covers the last seven completed days. The Wednesday digest runs the same report.
- `/monthly` covers the last 30 completed days and runs on request.
- `/help` lists the commands.

Total visitors is GA4’s count of distinct users in the selected period. New visitors started using your site in that period. Active visitors meet GA4’s active-user criteria and can include new visitors. Weekly and monthly reports show total engagement time and average engagement time per active visitor. Engagement measures time with the site in focus. Summary location rankings use distinct visitor counts. Weekly and monthly reports include separate rankings for countries and cities. GA4 can take 24–48 hours to process data, so yesterday’s figures may change. [GA4 metrics](https://developers.google.com/analytics/devguides/reporting/data/v1/api-schema) · [Data freshness](https://support.google.com/analytics/answer/11198161)

## Optional visitor details and daily delivery

Follow the [BigQuery and D1 guide](docs/bigquery-and-d1.md) to add two visitor lists to `/daily`, page times for visits exceeding 30 seconds, and a four-hour check for new daily exports. It also covers connecting an existing Worker to GitHub and verifying the deployment before publishing.

## Development

Run `npm ci`, `npm test`, and `npm run build`. The tests use simulated Google and Telegram responses and an in-memory copy of the D1 schema. See [AGENTS.md](AGENTS.md) for the module layout. Contributions use the [MIT License](LICENSE).
