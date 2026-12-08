export function postForJson(url, body, headers, service) {
    return fetchForJson(url, { method: "POST", body, headers }, service);
}

export async function fetchForJson(url, options, service, { allowNotFound = false } = {}) {
    const response = await fetch(url, { ...options, redirect: "manual" }).catch(() => {
        if (options.signal?.aborted) throw new Error(`${service} timed out. Try again shortly.`);
        throw new Error(`${service} could not be reached.`);
    });
    if (allowNotFound && response.status === 404) return null;
    if (!response.ok) {
        throw new Error(`${service} returned HTTP ${response.status}.`);
    }
    return response.json().catch(() => {
        throw new Error(`${service} returned invalid JSON.`);
    });
}
