function readNestedMessage(value: unknown, seen: Set<object>): string | null {
    if (typeof value === "string") {
        const trimmed = value.trim();
        if (!trimmed) return null;

        try {
            const parsed = JSON.parse(trimmed);
            return readNestedMessage(parsed, seen) ?? trimmed;
        } catch {
            return trimmed;
        }
    }

    if (!value || typeof value !== "object" || seen.has(value)) return null;
    seen.add(value);

    const record = value as Record<string, unknown>;
    for (const key of ["message", "error", "responseBody", "data", "cause"]) {
        const message = readNestedMessage(record[key], seen);
        if (message && message !== "[object Object]") return message;
    }

    return null;
}

export function getErrorMessage(error: unknown): string {
    return readNestedMessage(error, new Set()) ?? "Unknown AI provider error";
}

export type ProviderErrorCategory =
    | "context_overflow"
    | "output_limit"
    | "rate_limit"
    | "authentication"
    | "invalid_model"
    | "payload_too_large"
    | "timeout"
    | "tool_failure"
    | "unknown";

function readStatus(error: unknown, seen = new Set<object>()): number | null {
    if (!error || typeof error !== "object" || seen.has(error)) return null;
    seen.add(error);
    const record = error as Record<string, unknown>;
    for (const key of ["status", "statusCode", "code"]) {
        const value = record[key];
        if (typeof value === "number" && Number.isInteger(value)) return value;
        if (typeof value === "string" && /^\d{3}$/.test(value)) return Number(value);
    }
    for (const key of ["response", "cause", "error"]) {
        const status = readStatus(record[key], seen);
        if (status !== null) return status;
    }
    return null;
}

export function classifyProviderError(error: unknown) {
    const message = getErrorMessage(error);
    const normalized = message.toLowerCase();
    const status = readStatus(error);
    let category: ProviderErrorCategory = "unknown";
    if (status === 429) category = "rate_limit";
    else if (status === 401 || status === 403) category = "authentication";
    else if (status === 413) category = "payload_too_large";
    else if (/context.{0,20}(length|window)|too many (input )?tokens|maximum context/.test(normalized)) category = "context_overflow";
    else if (/max(imum)? (output|completion)|output size limit|finish.reason.{0,10}length/.test(normalized)) category = "output_limit";
    else if (/rate.?limit|too many requests|\b429\b/.test(normalized)) category = "rate_limit";
    else if (/unauthori[sz]ed|invalid api key|authentication|\b401\b|\b403\b/.test(normalized)) category = "authentication";
    else if (/unsupported model|model.{0,20}(not found|invalid)/.test(normalized)) category = "invalid_model";
    else if (/payload.{0,20}(large|size)|request body.{0,20}(large|limit)|\b413\b/.test(normalized)) category = "payload_too_large";
    else if (/timed? out|timeout|aborted|cancelled/.test(normalized)) category = "timeout";
    else if (/tool.{0,20}(failed|error|invalid)/.test(normalized)) category = "tool_failure";
    return { category, message, status };
}
