import {
    createAnalyticsClient,
    createBigQueryClient,
    fetchDailyTotals,
    fetchPeriodAnalytics,
    lookupDailyTable,
    PAGE_BREAKDOWN_THRESHOLD_MS,
    queryVisitors
} from "./google.js";

export const DAY_MS = 24 * 60 * 60 * 1000;
const PERIODS = {
    weekly: { title: "Weekly website report", days: 7 },
    monthly: { title: "Monthly website report", days: 30 }
};

export function parseDate(date) {
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
    const timestamp = Date.parse(`${date}T00:00:00Z`);
    return Number.isFinite(timestamp) && dateLabel(timestamp) === date ? timestamp : NaN;
}

export function dateLabel(timestamp) {
    return new Date(timestamp).toISOString().slice(0, 10);
}

export function propertyDate(env, timestamp) {
    if (!env.GA4_TIME_ZONE?.trim()) throw new Error("Set GA4_TIME_ZONE in the Worker settings.");
    let date;
    try {
        const formatter = new Intl.DateTimeFormat("en-US", {
            timeZone: env.GA4_TIME_ZONE.trim(),
            year: "numeric",
            month: "2-digit",
            day: "2-digit"
        });
        date = Object.fromEntries(formatter.formatToParts(timestamp).map(({ type, value }) => [type, value]));
    } catch {
        throw new Error("Check GA4_TIME_ZONE. Use a time zone such as Asia/Tehran.");
    }
    return Date.parse(`${date.year}-${date.month}-${date.day}T00:00:00Z`);
}

export function getRecentReport(env, period, today) {
    const { title, days } = PERIODS[period];
    return getPeriodReport(env, title, today - days * DAY_MS, today - DAY_MS);
}

export async function getPeriodReport(env, title, firstDay, lastDay) {
    const start = dateLabel(firstDay);
    const end = dateLabel(lastDay);
    const { newUsers, activeUsers, engagementSeconds, countries, cities } = await fetchPeriodAnalytics(env, start, end);
    const average =
        engagementSeconds !== null && Number(activeUsers) > 0 ? Number(engagementSeconds) / Number(activeUsers) : null;
    return [
        `📊 ${title}`,
        `📅 ${start} to ${end}`,
        "",
        `🆕 New visitors: ${newUsers ?? "Unavailable"}`,
        `👥 Active visitors: ${activeUsers ?? "Unavailable"}`,
        `⏱️ Total engagement time: ${formatDuration(engagementSeconds)}`,
        `📈 Average engagement per active visitor: ${formatDuration(average)}`,
        "",
        formatGeographyRanking("🌍 Top 5 countries by visitors", countries),
        "",
        formatGeographyRanking("🏙️ Top 5 cities by visitors", cities),
        "",
        "Recent GA4 data may still change."
    ].join("\n");
}

export async function getDailyReport(env, day) {
    const date = dateLabel(day);
    const withDetails = bigQueryDetailsEnabled(env);
    const client = withDetails
        ? await createBigQueryClient(env, { includeAnalytics: true })
        : await createAnalyticsClient(env);
    if (withDetails) {
        const table = await lookupDailyTable(client, date);
        if (table) return getExportedDailyReport(client, date, table);
    }

    const { totalVisitors, newUsers, cities } = await fetchDailyTotals(client, date);
    return [
        `📊 Daily GA4 summary · ${date}`,
        `👥 Total visitors: ${totalVisitors ?? "Unavailable"}`,
        `🆕 New users: ${newUsers ?? "Unavailable"}`,
        "",
        formatGeographyRanking("🏙️ Top 5 cities by visitors", cities),
        ...(withDetails
            ? ["", "Individual rows are unavailable because the BigQuery daily export was not found for this date."]
            : [])
    ].join("\n");
}

export function bigQueryDetailsEnabled(env) {
    return (
        String(env.ENABLE_BIGQUERY_DETAILS ?? "")
            .trim()
            .toLowerCase() === "true"
    );
}

export async function getExportedDailyReport(client, date, table) {
    const visitors = await queryVisitors(client, table);
    return [
        `📊 Daily website report · ${date}`,
        `👥 Total visitors: ${visitors.total_visitors}`,
        `🆕 New users: ${visitors.new_users}`,
        "",
        formatVisitorList("🆕 New users", "New user", visitors.new_visitors, visitors.new_users),
        "",
        formatVisitorList(
            "🔁 Returning active users",
            "Returning active user",
            visitors.returning_visitors,
            visitors.total_returning
        )
    ].join("\n");
}

function formatVisitorList(heading, label, visitors, total) {
    if (!visitors.length) return `${heading}\nNone recorded.`;
    const rows = visitors.map(({ city, country, engaged_ms, pages }, index) => {
        const lines = [
            `${label} ${index + 1}`,
            `🌍 Origin: ${formatLocation(city, country)}`,
            `⏱️ Time spent: ${formatDuration(engaged_ms / 1000)}`
        ];
        if (engaged_ms > PAGE_BREAKDOWN_THRESHOLD_MS) {
            if (pages.length) {
                lines.push(
                    "📄 Page time",
                    ...pages.map((page) => `  • ${page.path} · ${formatDuration(page.engaged_ms / 1000)}`)
                );
                const unattributed = engaged_ms - pages.reduce((total, page) => total + Number(page.engaged_ms), 0);
                if (unattributed >= 1000) lines.push(`  • Unattributed · ${formatDuration(unattributed / 1000)}`);
            } else {
                lines.push("📄 Page time unavailable for this visitor.");
            }
        }
        return lines.join("\n");
    });
    return [`${heading} · ${visitors.length} of ${total}`, ...rows].join("\n\n");
}

function formatGeographyRanking(heading, places) {
    const rows = places.map(({ name, country, visitors }, index) =>
        `${index + 1}. ${formatLocation(name, country)} · ${visitors}`
    );
    return [heading, ...(rows.length ? rows : ["No location data reported."])].join("\n");
}

function formatLocation(city, country) {
    return [city, country].filter(Boolean).join(", ") || "Unknown";
}

function formatDuration(value) {
    if (value == null) return "Unavailable";
    const seconds = Math.round(Number(value));
    if (!Number.isFinite(seconds)) return "Unavailable";
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds / 60) % 60;
    const remainder = `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
    return hours > 0 ? `${hours}h ${remainder}` : remainder;
}
