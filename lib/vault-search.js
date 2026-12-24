// Generated from src/core/vault-search.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.decodeVaultSearchPayload = decodeVaultSearchPayload;
exports.decodeVaultSearchReply = decodeVaultSearchReply;
exports.createVaultSearch = createVaultSearch;
/**
 * Runs the hub's own `pi-dish-vault search --json` CLI for item metadata only.
 * Never logs or returns `error.message` or `error.cmd` (they carry search text).
 */
const node_child_process_1 = require("node:child_process");
const helper_refs_1 = require("./helper-refs");
const runtime_resources_1 = require("./runtime-resources");
const wire_protocol_1 = require("./wire-protocol");
const PASS_ENV = ['XDG_CONFIG_HOME', 'AAC_BIN', 'PI_DISH_VAULT_RELAY_URL'];
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const isVaultField = (value) => typeof value === 'string' && (helper_refs_1.VAULT_FIELDS.includes(value) || helper_refs_1.VAULT_CUSTOM_FIELD_RE.test(value));
function cleanText(value, max) {
    if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value))
        return undefined;
    const trimmed = value.trim();
    return trimmed && trimmed.length <= max ? trimmed : undefined;
}
function decodePreviewFields(value) {
    if (!Array.isArray(value))
        return [];
    const out = [];
    for (const raw of value) {
        if (out.length >= 16)
            break;
        const entry = (0, wire_protocol_1.asRecord)(raw);
        const field = typeof entry.field === 'string' && helper_refs_1.VAULT_CUSTOM_FIELD_RE.test(entry.field) ? entry.field : null;
        const kind = entry.kind === 'text' || entry.kind === 'boolean' ? entry.kind : null;
        const text = cleanText(entry.value, 120);
        if (field && kind && text)
            out.push({ field, kind, value: text });
    }
    return out;
}
function decodeVaultSearchPayload(parsed, allowRich = false) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.results))
        return null;
    const obj = parsed;
    const results = [];
    for (const raw of obj.results.slice(0, 100)) {
        const row = (0, wire_protocol_1.asRecord)(raw);
        if (typeof row.id !== 'string' || !helper_refs_1.VAULT_ITEM_ID_RE.test(row.id))
            continue;
        const item = {
            id: row.id, name: typeof row.name === 'string' ? row.name.slice(0, 256) : '', kind: typeof row.kind === 'string' ? row.kind.slice(0, 32) : '',
            uris: Array.isArray(row.uris) ? row.uris.filter((u) => typeof u === 'string').slice(0, 64) : [],
            fields: Array.isArray(row.fields) ? row.fields.filter(isVaultField).slice(0, 64) : [],
        };
        if (allowRich) {
            const username = cleanText(row.username, 200);
            const folder = cleanText(row.folder, 256);
            const previewFields = decodePreviewFields(row.previewFields);
            if (username)
                item.username = username;
            if (folder)
                item.folder = folder;
            if (previewFields.length)
                item.previewFields = previewFields;
        }
        results.push(item);
    }
    return { results, truncated: obj.truncated === true };
}
function decodeVaultSearchReply(stdout) {
    let parsed;
    try {
        parsed = JSON.parse(stdout);
    }
    catch {
        return null;
    }
    return decodeVaultSearchPayload(parsed, false);
}
function createVaultSearch(rootDirectory, options = {}) {
    const scriptPath = options.scriptPath ?? (0, runtime_resources_1.runtimeResourcePath)(rootDirectory, 'skills/pi-dish-vault/scripts/pi-dish-vault.js');
    const timeout = options.timeoutMs ?? 40_000, maxBuffer = options.maxBuffer ?? 1024 * 1024, getEnv = options.env ?? (() => process.env);
    let inFlight = false;
    return (text) => {
        if (inFlight)
            return Promise.resolve({ ok: false, status: 429, error: 'A vault search is already running' });
        inFlight = true;
        const src = getEnv(), env = { PATH: src.PATH || '', HOME: src.HOME || '', NO_COLOR: src.NO_COLOR || '1' };
        for (const key of PASS_ENV)
            if (src[key])
                env[key] = src[key];
        return new Promise(resolve => {
            (0, node_child_process_1.execFile)(process.execPath, [scriptPath, 'search', '--json', ` ${text}`], { timeout, maxBuffer, encoding: 'utf8', env }, (error, stdout, stderr) => {
                inFlight = false;
                if (error) {
                    const err = error;
                    if (err.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && (err.killed || err.signal === 'SIGTERM' || err.code === 'ETIMEDOUT')) {
                        console.error('[vault] search timed out');
                        return resolve({ ok: false, status: 502, error: 'search timed out' });
                    }
                    const code = typeof err.code === 'number' || typeof err.code === 'string' ? err.code : (err.signal ?? 'unknown');
                    console.error(`[vault] search failed (exit ${code})`);
                    const lines = (typeof stderr === 'string' ? stderr : '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
                    return resolve({ ok: false, status: 502, error: lines.length ? lines[lines.length - 1].slice(0, 300) : 'Vault search failed' });
                }
                const decoded = decodeVaultSearchReply(stdout);
                if (!decoded) {
                    console.error('[vault] search returned invalid JSON');
                    return resolve({ ok: false, status: 502, error: 'Vault search returned invalid JSON' });
                }
                resolve({ ok: true, value: decoded });
            });
        });
    };
}
