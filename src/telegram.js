import { fetchForJson } from "./http.js";

export const TELEGRAM_TEXT_LIMIT = 4096;

export function telegramReply(chatId, text) {
    return Response.json({ method: "sendMessage", chat_id: chatId, text });
}

function telegramDestination(env) {
    const token = env.TELEGRAM_BOT_TOKEN?.trim();
    const chatId = Number(env.TELEGRAM_CHAT_ID);
    if (!token || !Number.isSafeInteger(chatId) || chatId === 0) {
        throw new Error("Check TELEGRAM_BOT_TOKEN and the numeric TELEGRAM_CHAT_ID.");
    }
    return { token, chatId };
}

async function sendTelegramMessage(token, chatId, text) {
    const result = await fetchForJson(
        `https://api.telegram.org/bot${token}/sendMessage`,
        {
            method: "POST",
            body: JSON.stringify({ chat_id: chatId, text, link_preview_options: { is_disabled: true } }),
            headers: { "Content-Type": "application/json" },
            signal: AbortSignal.timeout(8000)
        },
        "Telegram delivery"
    );
    if (!result?.ok) {
        throw new Error("Telegram did not confirm delivery.");
    }
}

export async function deliverDailyReport(env, date, text) {
    const { token, chatId } = telegramDestination(env);
    if (text.length <= TELEGRAM_TEXT_LIMIT) {
        await sendTelegramMessage(token, chatId, text);
        return;
    }

    const form = new FormData();
    form.set("chat_id", String(chatId));
    form.set("caption", `${text.split("\n", 3).join("\n")}\n📎 Full visitor and page details attached.`);
    form.set("document", new Blob([text], { type: "text/plain;charset=utf-8" }), `analytics-${date}.txt`);
    const result = await fetchForJson(
        `https://api.telegram.org/bot${token}/sendDocument`,
        { method: "POST", body: form, signal: AbortSignal.timeout(8000) },
        "Telegram delivery"
    );
    if (!result?.ok) throw new Error("Telegram did not confirm delivery.");
}

export async function deliverTelegramMessage(env, text) {
    const { token, chatId } = telegramDestination(env);
    await sendTelegramMessage(token, chatId, text);
}
