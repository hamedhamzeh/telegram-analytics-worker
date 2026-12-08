import {
    dateLabel,
    DAY_MS,
    getDailyReport,
    getPeriodReport,
    getRecentReport,
    parseDate,
    propertyDate
} from "./reports.js";
import { runScheduledReport } from "./scheduler.js";
import { deliverDailyReport, deliverTelegramMessage, telegramReply, TELEGRAM_TEXT_LIMIT } from "./telegram.js";

const HELP = [
    "📊 Website reports",
    "/daily — yesterday, or send /daily YYYY-MM-DD for a specific date",
    "/weekly — last 7 completed days",
    "/monthly — last 30 completed days",
    "Dates use the GA4 property’s reporting time zone."
].join("\n");

export default {
    async fetch(request, env) {
        const path = new URL(request.url).pathname;
        if (path === "/" && request.method === "GET") return new Response("Hello World!");
        if (request.method === "POST") {
            if (path === "/telegram") return handleTelegramWebhook(request, env);
            if (path === "/test") return handleManualTest(request, env);
        }
        return new Response("Not found", { status: 404 });
    },

    scheduled: runScheduledReport
};

async function handleManualTest(request, env) {
    if (!env.TEST_KEY || request.headers.get("Authorization") !== `Bearer ${env.TEST_KEY}`) {
        return new Response("Unauthorized", { status: 401 });
    }
    const body = await request.json().catch(() => null);
    const start = parseDate(body?.weekStart);
    if (!Number.isFinite(start)) {
        return new Response("Give a valid weekStart in YYYY-MM-DD format.", { status: 400 });
    }
    try {
        const text = await getPeriodReport(env, "GA4 test report", start, start + 6 * DAY_MS);
        await deliverTelegramMessage(env, text);
        return new Response("GA4 report sent. Check Telegram.");
    } catch (error) {
        return new Response(error.message, { status: 502 });
    }
}

async function handleTelegramWebhook(request, env) {
    const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
    if (!env.TELEGRAM_WEBHOOK_SECRET || secret !== env.TELEGRAM_WEBHOOK_SECRET) {
        return new Response("Unauthorized", { status: 401 });
    }
    const update = await request.json().catch(() => null);
    const message = update?.message;
    const chatId = Number(env.TELEGRAM_CHAT_ID);
    if (message?.chat?.type !== "private" || message.chat.id !== chatId || typeof message.text !== "string") {
        return new Response(null, { status: 204 });
    }

    const [command, ...args] = message.text.trim().split(/\s+/);
    const name = command.split("@")[0].toLowerCase();
    if (name === "/start" || name === "/help") return telegramReply(chatId, HELP);
    if (!["/daily", "/weekly", "/monthly"].includes(name)) return new Response(null, { status: 204 });

    try {
        const today = propertyDate(env, Date.now());
        if (name !== "/daily") {
            if (args.length) return telegramReply(chatId, `Send ${name} to request the latest report.`);
            return telegramReply(chatId, await getRecentReport(env, name.slice(1), today));
        }

        const day = args.length === 0 ? today - DAY_MS : parseDate(args[0]);
        if (args.length > 1 || !Number.isFinite(day) || day > today) {
            return telegramReply(chatId, "Send /daily or choose a valid date up to today with /daily YYYY-MM-DD.");
        }
        const report = await getDailyReport(env, day);
        const note = day >= today - 2 * DAY_MS ? "\nRecent GA4 data may still change." : "";
        const text = report + note;
        if (text.length <= TELEGRAM_TEXT_LIMIT) return telegramReply(chatId, text);
        await deliverDailyReport(env, dateLabel(day), text);
        return new Response(null, { status: 204 });
    } catch (error) {
        return telegramReply(chatId, `Could not prepare your report. ${error.message}`);
    }
}
