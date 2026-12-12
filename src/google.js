import { fetchForJson, postForJson } from "./http.js";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const ANALYTICS_SCOPE = "https://www.googleapis.com/auth/analytics.readonly";
const BIGQUERY_SCOPE = "https://www.googleapis.com/auth/bigquery.readonly";
const BIGQUERY_API = "https://bigquery.googleapis.com/bigquery/v2";

const VISITOR_LIMIT = 10;
export const PAGE_BREAKDOWN_THRESHOLD_MS = 30_000;
const encoder = new TextEncoder();

function googleServiceAccount(env) {
    if (!env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim()) {
        throw new Error("Set GOOGLE_SERVICE_ACCOUNT_JSON in the Worker settings.");
    }
    try {
        const account = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON);
        if (account.type === "service_account" && account.client_email && account.private_key) return account;
    } catch {
        // Report the same configuration error for invalid JSON and missing key fields.
    }
    throw new Error("Check that GOOGLE_SERVICE_ACCOUNT_JSON contains the whole key file.");
}

function ga4PropertyId(env) {
    const propertyId = env.GA4_PROPERTY_ID?.trim() ?? "";
    if (!/^\d+$/.test(propertyId)) throw new Error("Check the numeric GA4_PROPERTY_ID.");
    return propertyId;
}

// Google exchanges a short-lived, signed assertion for a read-only access token.
async function getGoogleAccessToken(account, scope = ANALYTICS_SCOPE) {
    let assertion;
    try {
        const keyBytes = Uint8Array.from(
            atob(account.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "")),
            (character) => character.charCodeAt(0)
        );
        const key = await crypto.subtle.importKey(
            "pkcs8",
            keyBytes,
            { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
            false,
            ["sign"]
        );
        const now = Math.floor(Date.now() / 1000);
        const header = { alg: "RS256", typ: "JWT", kid: account.private_key_id };
        const claims = {
            iss: account.client_email,
            scope,
            aud: GOOGLE_TOKEN_URL,
            iat: now,
            exp: now + 300
        };
        const unsigned = [header, claims].map((part) => base64Url(encoder.encode(JSON.stringify(part)))).join(".");
        const signature = await crypto.subtle.sign(key.algorithm.name, key, encoder.encode(unsigned));
        assertion = `${unsigned}.${base64Url(new Uint8Array(signature))}`;
    } catch {
        throw new Error(
            "Could not read or sign with GOOGLE_SERVICE_ACCOUNT_JSON. Check that you copied the whole key file."
        );
    }

    const credentials = await postForJson(
        GOOGLE_TOKEN_URL,
        new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion
        }),
        { "Content-Type": "application/x-www-form-urlencoded" },
        "Google sign-in"
    );
    if (!credentials?.access_token) {
        throw new Error("Google sign-in returned no access token.");
    }
    return credentials.access_token;
}

function base64Url(bytes) {
    return btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
}

export async function fetchPeriodAnalytics(env, startDate, endDate) {
    const client = await createAnalyticsClient(env);
    const dateRanges = [{ startDate, endDate }];
    const [totals, countries, cities] = await fetchAnalyticsReports(client, [
        { dateRanges, metrics: [{ name: "newUsers" }, { name: "activeUsers" }, { name: "userEngagementDuration" }] },
        geographyRanking(dateRanges, ["country"]),
        geographyRanking(dateRanges, ["city", "country"])
    ]);
    return {
        newUsers: reportMetric(totals, 0),
        activeUsers: reportMetric(totals, 1),
        engagementSeconds: reportMetric(totals, 2),
        countries: geographyRows(countries),
        cities: geographyRows(cities)
    };
}

async function fetchAnalyticsReports({ propertyId, headers }, requests) {
    const data = await postForJson(
        `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:batchRunReports`,
        JSON.stringify({ requests }),
        { ...headers, "Content-Type": "application/json" },
        "GA4 reporting"
    );
    if (data?.reports?.length !== requests.length) throw new Error("GA4 returned an incomplete report.");
    return data.reports;
}

function geographyRanking(dateRanges, dimensions) {
    const [fieldName] = dimensions;
    return {
        dateRanges,
        dimensions: dimensions.map((name) => ({ name })),
        metrics: [{ name: "totalUsers" }],
        dimensionFilter: {
            notExpression: {
                orGroup: {
                    expressions: [
                        { filter: { fieldName, emptyFilter: {} } },
                        { filter: { fieldName, stringFilter: { matchType: "EXACT", value: "(other)" } } }
                    ]
                }
            }
        },
        orderBys: [
            { metric: { metricName: "totalUsers" }, desc: true },
            ...dimensions.map((dimensionName) => ({ dimension: { dimensionName } }))
        ],
        limit: "5"
    };
}

function geographyRows(report) {
    return (report.rows ?? [])
        .map((row) => ({
            name: locationName(row.dimensionValues?.[0]?.value),
            country: locationName(row.dimensionValues?.[1]?.value),
            visitors: row.metricValues?.[0]?.value
        }))
        .filter(({ name, visitors }) => name && Number(visitors) > 0);
}

function locationName(value) {
    return value && value !== "(not set)" && value !== "(other)" ? value : null;
}

export async function createAnalyticsClient(env) {
    const propertyId = ga4PropertyId(env);
    const accessToken = await getGoogleAccessToken(googleServiceAccount(env));
    return { propertyId, headers: { Authorization: `Bearer ${accessToken}` } };
}

export async function fetchDailyTotals(client, date) {
    const dateRanges = [{ startDate: date, endDate: date }];
    const [totals, cities] = await fetchAnalyticsReports(client, [
        { dateRanges, metrics: [{ name: "totalUsers" }, { name: "newUsers" }] },
        geographyRanking(dateRanges, ["city", "country"])
    ]);
    return { totalVisitors: reportMetric(totals, 0), newUsers: reportMetric(totals, 1), cities: geographyRows(cities) };
}

function reportMetric(report, index) {
    return report.rows?.[0]?.metricValues?.[index]?.value ?? (report.metadata?.subjectToThresholding ? null : "0");
}

export async function createBigQueryClient(env, { includeAnalytics = false } = {}) {
    const propertyId = ga4PropertyId(env);
    const account = googleServiceAccount(env);
    const projectId = account.project_id;
    if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId ?? "")) {
        throw new Error("Check the project_id in the Google service account key.");
    }

    const scope = includeAnalytics ? `${ANALYTICS_SCOPE} ${BIGQUERY_SCOPE}` : BIGQUERY_SCOPE;
    const accessToken = await getGoogleAccessToken(account, scope);
    return {
        propertyId,
        projectId,
        datasetId: `analytics_${propertyId}`,
        projectUrl: `${BIGQUERY_API}/projects/${projectId}`,
        headers: { Authorization: `Bearer ${accessToken}` }
    };
}

export async function lookupDailyTable(client, date) {
    const tableId = `events_${date.replace(/-/g, "")}`;
    const { projectId, datasetId, projectUrl, headers } = client;
    const table = await fetchForJson(
        `${projectUrl}/datasets/${datasetId}/tables/${tableId}?fields=location`,
        { headers },
        "BigQuery table lookup",
        { allowNotFound: true }
    );
    if (!table) return null;
    if (!table.location) throw new Error("BigQuery did not report the export table location.");
    return { name: `${projectId}.${datasetId}.${tableId}`, location: table.location };
}

export async function queryVisitors({ projectUrl, headers }, { name: tableName, location }) {
    // Count anonymous browser IDs in SQL and return only the summary and display fields.
    const query = `
    WITH events AS (
      SELECT
        user_pseudo_id,
        is_active_user,
        event_name,
        event_timestamp,
        NULLIF(NULLIF(geo.country, '(not set)'), '') AS country,
        NULLIF(NULLIF(geo.city, '(not set)'), '') AS city,
        COALESCE((SELECT SUM(param.value.int_value) FROM UNNEST(event_params) AS param
          WHERE param.key = 'engagement_time_msec'), 0) AS engaged_ms,
        -- An interval carried by a page_view can belong to the previous page.
        IF(event_name = 'page_view', NULL, REGEXP_EXTRACT(
          (SELECT MAX(param.value.string_value) FROM UNNEST(event_params) AS param
            WHERE param.key = 'page_location'), r'(?i)^https?://[^/?#]+([^?#]*)')) AS page_path
      FROM \`${tableName}\`
      WHERE platform = 'WEB' AND user_pseudo_id IS NOT NULL
    ), visitors AS (
      SELECT
        user_pseudo_id,
        LOGICAL_OR(COALESCE(is_active_user, FALSE)) AS is_active,
        LOGICAL_OR(COALESCE(event_name = 'first_visit', FALSE)) AS is_new,
        ARRAY_AGG(IF(city IS NULL AND country IS NULL, NULL, STRUCT(city, country)) IGNORE NULLS
          ORDER BY IF(event_name = 'first_visit', 0, 1), event_timestamp, country, city LIMIT 1
        )[SAFE_OFFSET(0)] AS origin,
        SUM(engaged_ms) AS engaged_ms
      FROM events
      GROUP BY user_pseudo_id
    ), displayed AS (
      SELECT *
      FROM visitors
      WHERE is_new OR is_active
      QUALIFY ROW_NUMBER() OVER (PARTITION BY is_new ORDER BY engaged_ms DESC, user_pseudo_id) <= ${VISITOR_LIMIT}
    ), page_totals AS (
      SELECT events.user_pseudo_id, IF(events.page_path = '', '/', events.page_path) AS path,
        SUM(events.engaged_ms) AS engaged_ms
      FROM events
      JOIN displayed USING (user_pseudo_id)
      WHERE displayed.engaged_ms > ${PAGE_BREAKDOWN_THRESHOLD_MS}
        AND events.engaged_ms > 0 AND events.page_path IS NOT NULL
      GROUP BY events.user_pseudo_id, path
    ), pages_by_visitor AS (
      SELECT user_pseudo_id, ARRAY_AGG(STRUCT(path, engaged_ms) ORDER BY engaged_ms DESC, path) AS pages
      FROM page_totals
      GROUP BY user_pseudo_id
    ), report_rows AS (
      SELECT displayed.*, IFNULL(pages_by_visitor.pages, []) AS pages
      FROM displayed LEFT JOIN pages_by_visitor USING (user_pseudo_id)
    )
    SELECT TO_JSON_STRING(STRUCT(
      (SELECT COUNT(*) FROM visitors) AS total_visitors,
      (SELECT COUNTIF(is_new) FROM visitors) AS new_users,
      (SELECT COUNTIF(is_active AND NOT is_new) FROM visitors) AS total_returning,
      ARRAY(SELECT AS STRUCT origin.city AS city, origin.country AS country, engaged_ms, pages FROM report_rows WHERE is_new
        ORDER BY engaged_ms DESC, user_pseudo_id) AS new_visitors,
      ARRAY(SELECT AS STRUCT origin.city AS city, origin.country AS country, engaged_ms, pages FROM report_rows WHERE is_active AND NOT is_new
        ORDER BY engaged_ms DESC, user_pseudo_id) AS returning_visitors
    )) AS report`;
    const signal = AbortSignal.timeout(9000);
    let result = await fetchForJson(
        `${projectUrl}/queries`,
        {
            method: "POST",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ query, location, useLegacySql: false, timeoutMs: 4000 }),
            signal
        },
        "BigQuery visitor query"
    );
    if (!result.jobComplete && result.jobReference?.jobId) {
        const jobId = encodeURIComponent(result.jobReference.jobId);
        const params = new URLSearchParams({ location, timeoutMs: "3500" });
        result = await fetchForJson(
            `${projectUrl}/queries/${jobId}?${params}`,
            { headers, signal },
            "BigQuery visitor query"
        );
    }
    if (!result.jobComplete) {
        throw new Error("BigQuery is still processing the report. Try /daily again shortly.");
    }

    const report = result.rows?.[0]?.f?.[0]?.v;
    if (typeof report !== "string") throw new Error("BigQuery returned no visitor summary.");
    return JSON.parse(report);
}
