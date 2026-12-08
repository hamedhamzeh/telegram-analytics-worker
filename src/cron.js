export function normalizeCron(expression) {
    return expression.trim().toUpperCase().replace(/\s+/g, " ");
}

export function isDailyExportCron(expression) {
    return /^(?:[0-5]?\d) (?:\*\/4|0\/4|0-23\/4|0,4,8,12,16,20) \* \* \*$/.test(normalizeCron(expression));
}
