CREATE TABLE IF NOT EXISTS daily_report_delivery (
  report_date TEXT PRIMARY KEY,
  lease_token TEXT,
  lease_until_ms INTEGER,
  sent_at_ms INTEGER
);
