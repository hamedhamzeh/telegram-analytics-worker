# Repository guidance

- Start at `src/worker.js` for webhook routing and Telegram commands. `src/reports.js` formats reports, `src/google.js` queries GA4 and BigQuery, `src/telegram.js` sends messages, and `src/scheduler.js` routes cron events and records daily deliveries. `src/cron.js` shares four-hour schedule validation between the Worker and the config generator.
- Run `npm ci`, `npm test`, and `npm run build` from the repository root using Node.js 22.13 or later. Edit `src/` and regenerate the ignored dashboard bundle with `npm run build`.
- The base Wrangler config routes Wednesday to the same seven-day report as `/weekly`. The full config adds the four-hour BigQuery export check and `REPORT_STATE`. Keep the D1 migration idempotent and preserve delivery records. `/monthly` is on demand.
- Use generated test keys and fictional analytics data. Keep Google key files, Telegram tokens and chat IDs, local secrets, generated configs with resource IDs, and real visitor records out of Git, fixtures, and logs.
- Put user setup in the [README](README.md) and optional deployment instructions in the [BigQuery and D1 guide](docs/bigquery-and-d1.md).
