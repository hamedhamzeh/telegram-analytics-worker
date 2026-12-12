import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker from "../src/worker.js";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const account = {
  type: "service_account",
  client_email: "worker-test@example.invalid",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
};
const migration = readFileSync(new URL("../migrations/0001_daily_report_delivery.sql", import.meta.url), "utf8");
const env = {
  GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify(account),
  GA4_PROPERTY_ID: "12345",
  GA4_TIME_ZONE: "UTC",
  TELEGRAM_BOT_TOKEN: "test-token",
  TELEGRAM_CHAT_ID: "1234",
  TELEGRAM_WEBHOOK_SECRET: "test-webhook-secret",
};
const details = {
  ...env,
  ENABLE_BIGQUERY_DETAILS: "true",
  GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({ ...account, project_id: "analytics-fixture" }),
};
const now = Date.parse("2026-03-11T17:30:00Z");
const date = "2026-03-10";
const sample = {
  total_visitors: 2,
  new_users: 1,
  total_returning: 1,
  new_visitors: [{ city: "Paris", country: "France", engaged_ms: 42000, pages: [{ path: "/", engaged_ms: 42000 }] }],
  returning_visitors: [{ city: null, country: "Canada", engaged_ms: 30000, pages: [] }],
};

function command(text, settings = env, { id = 1234, secret = env.TELEGRAM_WEBHOOK_SECRET, type = "private" } = {}) {
  return worker.fetch(new Request("https://worker.example.invalid/telegram", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": secret },
    body: JSON.stringify({ message: { text, chat: { id, type } } }),
  }), settings);
}

function mockGoogle(t, route) {
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "https://oauth2.googleapis.com/token") {
      const payload = options.body.get("assertion").split(".")[1];
      const { scope } = JSON.parse(Buffer.from(payload, "base64url").toString());
      return Response.json({ access_token: scope });
    }
    return route(url, options);
  });
}

function mockDailyTotals(url, options) {
  assert.match(url, /properties\/12345:batchRunReports$/);
  const { requests } = JSON.parse(options.body);
  const [{ dateRanges, metrics }, cities] = requests;
  assert.deepEqual(dateRanges, [{ startDate: date, endDate: date }]);
  assert.deepEqual(metrics.map(({ name }) => name), ["totalUsers", "newUsers"]);
  return Response.json({ reports: [
    { rows: [{ metricValues: [{ value: "7" }, { value: "2" }] }] },
    mockCities(cities, dateRanges),
  ] });
}

function mockCities(request, dateRanges) {
  assert.deepEqual(request.dateRanges, dateRanges);
  assert.deepEqual(request.dimensions, [{ name: "city" }, { name: "country" }]);
  assert.deepEqual(request.metrics, [{ name: "totalUsers" }]);
  assert.deepEqual(request.orderBys[0], { metric: { metricName: "totalUsers" }, desc: true });
  assert.equal(request.limit, "5");
  return { rows: [
    { dimensionValues: [{ value: "Paris" }, { value: "France" }], metricValues: [{ value: "4" }] },
    { dimensionValues: [{ value: "(not set)" }, { value: "Canada" }], metricValues: [{ value: "1" }] },
  ] };
}

function mockExport(url, options, report = sample) {
  if (url.includes("/tables/")) {
    assert.match(url, /analytics_12345\/tables\/events_20260310\?fields=location$/);
    return Response.json({ location: "EU" });
  }
  assert.match(url, /bigquery\.googleapis\.com\/bigquery\/v2\/projects\/analytics-fixture\/queries$/);
  const { location, query } = JSON.parse(options.body);
  assert.equal(location, "EU");
  assert.match(query, /is_active AND NOT is_new/);
  assert.match(query, /displayed\.engaged_ms > 30000/);
  assert.match(query, /STRUCT\(city, country\)/);
  assert.match(query, /origin\.city AS city, origin\.country AS country/g);
  return Response.json({ jobComplete: true, rows: [{ f: [{ v: JSON.stringify(report) }] }] });
}

function mockPeriod(url, options, start, end) {
  assert.match(url, /properties\/12345:batchRunReports$/);
  const { requests } = JSON.parse(options.body);
  assert.deepEqual(requests[0].dateRanges, [{ startDate: start, endDate: end }]);
  assert.deepEqual(requests[0].metrics.map(({ name }) => name), ["newUsers", "activeUsers", "userEngagementDuration"]);
  assert.deepEqual(requests[1].dateRanges, requests[0].dateRanges);
  assert.deepEqual(requests[1].metrics, [{ name: "totalUsers" }]);
  assert.deepEqual(requests[1].orderBys[0], { metric: { metricName: "totalUsers" }, desc: true });
  assert.equal(requests[1].limit, "5");
  return Response.json({ reports: [
    { rows: [{ metricValues: [{ value: "12" }, { value: "20" }, { value: "900" }] }] },
    { rows: [{ dimensionValues: [{ value: "France" }], metricValues: [{ value: "8" }] }] },
    mockCities(requests[2], requests[0].dateRanges),
  ] });
}

test("GA4-only daily commands work without a BigQuery project", async (t) => {
  mockGoogle(t, (url, options) => {
    assert.equal(options.headers.Authorization, "Bearer https://www.googleapis.com/auth/analytics.readonly");
    return mockDailyTotals(url, options);
  });
  for (const [text, settings] of [["/daily", env], [`/daily ${date}`, { ...env, ENABLE_BIGQUERY_DETAILS: "false" }]]) {
    const reply = await (await command(text, settings)).json();
    assert.match(reply.text, /Total visitors: 7\n.*New users: 2/s);
    assert.match(reply.text, /Top 5 cities by visitors\n1\. Paris, France · 4/);
    assert.doesNotMatch(reply.text, /\(not set\)|Canada/);
    assert.doesNotMatch(reply.text, /BigQuery|Individual rows/);
  }
});

test("a missing BigQuery table falls back to GA4 and permission errors surface", async (t) => {
  let status = 404;
  let summaryCalls = 0;
  mockGoogle(t, (url, options) => {
    if (url.includes("bigquery.googleapis.com")) return Response.json({}, { status });
    summaryCalls++;
    return mockDailyTotals(url, options);
  });
  assert.match((await (await command("/daily", details)).json()).text, /daily export was not found/);
  status = 403;
  assert.match((await (await command("/daily", details)).json()).text, /BigQuery table lookup returned HTTP 403/);
  assert.equal(summaryCalls, 1);
});

test("webhook and private chat validation rejects unauthorized requests and invalid dates", async (t) => {
  mockGoogle(t, () => assert.fail("Invalid commands should make no external requests"));
  assert.equal((await command("/daily", env, { secret: "incorrect" })).status, 401);
  assert.equal((await command("/weekly", env, { id: 4321 })).status, 204);
  assert.equal((await command("/monthly", env, { type: "group" })).status, 204);
  for (const text of ["/daily 2026-02-30", "/daily 2026-03-12"]) {
    assert.match((await (await command(text)).json()).text, /valid date up to today/);
  }
});

test("BigQuery details keep separate lists and attach long reports", async (t) => {
  let report = sample;
  let attachments = 0;
  mockGoogle(t, async (url, options) => {
    if (!url.endsWith("/sendDocument")) return mockExport(url, options, report);
    const file = options.body.get("document");
    assert.equal(file.name, `analytics-${date}.txt`);
    assert.match(await file.text(), /\/example-page-99/);
    attachments++;
    return Response.json({ ok: true });
  });
  const reply = await (await command("/daily", details)).json();
  assert.match(reply.text, /New user 1\n🌍 Origin: Paris, France\n.*Page time.*Returning active user 1\n🌍 Origin: Canada\n/s);
  report = { ...sample, new_visitors: [{ country: "France", engaged_ms: 70000,
    pages: Array.from({ length: 100 }, (_, i) => ({ path: `/example-page-${i}/${"x".repeat(55)}`, engaged_ms: 700 })) }] };
  assert.equal((await command("/daily", details)).status, 204);
  assert.equal(attachments, 1);
});

test("period commands use completed days and Wednesday delivers the same weekly report", async (t) => {
  let start = "2026-03-04";
  let delivered;
  mockGoogle(t, (url, options) => {
    if (!url.endsWith("/sendMessage")) return mockPeriod(url, options, start, date);
    delivered = JSON.parse(options.body).text;
    return Response.json({ ok: true });
  });
  const weekly = (await (await command("/weekly")).json()).text;
  assert.match(weekly, /New visitors: 12.*Active visitors: 20.*Total engagement time: 15m 00s.*Average engagement per active visitor: 0m 45s.*France · 8/s);
  assert.match(weekly, /Top 5 cities by visitors\n1\. Paris, France · 4/);
  await worker.scheduled({ cron: "30 17 * * WED", scheduledTime: now }, env);
  assert.equal(delivered, weekly);
  start = "2026-02-09";
  assert.match((await (await command("/monthly")).json()).text, /2026-02-09 to 2026-03-10.*Top 5 cities by visitors/s);
});

test("four-hour checks preserve the migration state and send a date once", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(migration);
  db.prepare("INSERT INTO daily_report_delivery (report_date, sent_at_ms) VALUES (?, ?)").run("2026-03-09", 1);
  db.exec(migration);
  assert.equal(db.prepare("SELECT sent_at_ms FROM daily_report_delivery WHERE report_date = ?").get("2026-03-09").sent_at_ms, 1);

  const REPORT_STATE = { prepare(sql) {
    return { bind(...values) {
      return {
        async run() { return { meta: { changes: Number(db.prepare(sql).run(...values).changes) } }; },
        async all() { return { results: db.prepare(sql).all(...values) }; },
      };
    } };
  } };
  let sent = 0;
  mockGoogle(t, (url, options) => {
    if (!url.endsWith("/sendMessage")) return mockExport(url, options);
    assert.match(JSON.parse(options.body).text, /First daily export/);
    sent++;
    return Response.json({ ok: true });
  });
  const event = { cron: "0 */4 * * *", scheduledTime: now };
  await assert.rejects(worker.scheduled(event, env), /ENABLE_BIGQUERY_DETAILS/);
  await Promise.all([
    worker.scheduled(event, { ...details, REPORT_STATE }),
    worker.scheduled(event, { ...details, REPORT_STATE }),
  ]);
  await worker.scheduled(event, { ...details, REPORT_STATE });
  assert.equal(sent, 1);
  assert.equal(db.prepare("SELECT sent_at_ms FROM daily_report_delivery WHERE report_date = ?").get(date).sent_at_ms, now);
});
