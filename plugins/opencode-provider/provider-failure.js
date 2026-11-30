// Share one classification path for streamed provider-error events and thrown/nested errors.
const TIMEOUT = /\bUND_ERR_(?:BODY|HEADERS|CONNECT)_TIMEOUT\b|\bETIMEDOUT\b|\bTimeoutError\b|\b(?:body|headers?|connect|connection|request|response|read|idle)\s+(?:timed?\s*out|timeout)\b/i;
const NETWORK = /UND_ERR_SOCKET|ERR_SOCKET|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ECONNABORTED|EPIPE|socket hang up|other side closed|fetch failed|network (?:error|connection)|connection (?:reset|closed|refused)|connection lost while reading|premature (?:close|end)/i;
// OpenAI can signal temporary capacity pressure with an application code and no HTTP status.
const OVERLOADED = /\bserver[_\s-]+is[_\s-]+overloaded\b|\bservers?\b.{0,40}\boverloaded\b|\boverloaded\s+servers?\b/i;
// A free-tier/account quota is not a short-lived 429 request-rate limit.
const QUOTA = /\bQuotaExceeded\b|\b(?:insufficient[_ -]quota|quota[_ -](?:exceeded|exhausted))\b|\b(?:free|daily|monthly) usage limit (?:reached|exceeded)\b/i;

function details(value, seen = new Set(), result = { text: [], statuses: [] }) {
    if (typeof value === 'string') { result.text.push(value); return result; }
    if (!value || typeof value !== 'object' || seen.has(value)) return result;
    seen.add(value);
    for (const key of ['message', 'code', 'name', '_tag', 'type']) if (typeof value[key] === 'string') result.text.push(value[key]);
    for (const status of [value.status, value.statusCode, value.http?.status]) {
        if (Number.isInteger(status)) result.statuses.push(status);
    }
    for (const key of ['cause', 'error', 'reason']) details(value[key], seen, result);
    if (Array.isArray(value.errors)) for (const error of value.errors) details(error, seen, result);
    return result;
}

export function classifyProviderFailure(value, classification) {
    if (classification === 'context-overflow') return 'CONTEXT_WINDOW_EXCEEDED';
    if (classification === 'payload-too-large') return 'PAYLOAD_TOO_LARGE';
    if (classification === 'incomplete-stream') return 'STREAM_INTERRUPTED';
    const info = details(value), text = info.text.join('\n');
    if (/\bEMPTY_RESPONSE\b/.test(text)) return 'EMPTY_RESPONSE';
    const statuses = [...info.statuses, ...[...text.matchAll(/\bHTTP\s+(\d{3})\b/gi)].map(match => Number(match[1]))];
    if (statuses.some(status => status === 401 || status === 403) || /\bprovider\.auth\b/.test(text)) return 'INVALID_CREDENTIAL';
    if (QUOTA.test(text) || /\bprovider\.(?:quota|free-limit|chatgpt-limit)\b/.test(text)) return 'QUOTA';
    if (OVERLOADED.test(text)) return 'SERVER';
    if (statuses.includes(429) || /\bprovider\.rate-limit\b/.test(text)) return 'RATE_LIMIT';
    if (statuses.some(status => status >= 500 && status <= 599)) return 'SERVER';
    if (statuses.some(status => status === 408 || status === 409)) return 'TIMEOUT';
    if (statuses.some(status => status >= 400 && status < 500)) return 'PROVIDER_ERROR';
    if (TIMEOUT.test(text) || /\bprovider\.timeout\b/.test(text)) return 'TIMEOUT';
    if (classification === 'network' || NETWORK.test(text) || /\bprovider\.transport\b/.test(text)) return 'TRANSPORT';
    if (/\bprovider\.internal\b/.test(text)) return 'SERVER';
    return 'PROVIDER_ERROR';
}
