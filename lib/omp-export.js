// Generated from src/core/omp-export.ts; edit that source and run npm run build:core.
"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.readOmpExportData = readOmpExportData;
exports.injectOmpExportSnapshot = injectOmpExportSnapshot;
exports.stripVaultAttachmentsFromJsonl = stripVaultAttachmentsFromJsonl;
exports.stripVaultAttachmentsFromOmpHtml = stripVaultAttachmentsFromOmpHtml;
exports.exportOmpSessionHtml = exportOmpSessionHtml;
/**
 * OMP's JSONL schema and standalone viewer are not Pi's. Export raw JSONL
 * through the configured OMP CLI, preserving native records and subsessions.
 */
const fs = __importStar(require("node:fs"));
const os = __importStar(require("node:os"));
const path = __importStar(require("node:path"));
const node_child_process_1 = require("node:child_process");
const harnesses_1 = require("./harnesses");
const helper_values_1 = require("./helper-values");
const helper_refs_1 = require("./helper-refs");
const http_boundary_1 = require("./http-boundary");
const SESSION_DATA_RE = /(<script\b(?=[^>]*\bid=["']session-data["'])[^>]*>)([\s\S]*?)(<\/script>)/i;
function sessionDataMatch(html, policy = 'export') {
    const match = SESSION_DATA_RE.exec(html);
    if (!match)
        throw new Error('OMP export has no embedded session data');
    const encoded = match[2].trim();
    if (policy === 'export' && (!encoded || !/^[A-Za-z0-9+/=\s]+$/.test(encoded))) {
        throw new Error('OMP export has invalid embedded session data');
    }
    let data;
    try {
        data = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
    }
    catch (error) {
        throw new Error(`Could not parse OMP export session data: ${(0, http_boundary_1.errorMessage)(error)}`);
    }
    if (!(0, helper_values_1.record)(data) || !Array.isArray(data.entries)) {
        throw new Error('OMP export embedded session data has an invalid shape');
    }
    return { match, data: data };
}
/** Imports retain Buffer's permissive base64 decoding; exports enforce the alphabet. */
function readOmpExportData(html, policy = 'export') {
    return sessionDataMatch(html, policy).data;
}
function normalizeSnapshot(snapshot) {
    if (!(0, helper_values_1.record)(snapshot))
        return null;
    const systemPrompt = typeof snapshot.systemPrompt === 'string' ? snapshot.systemPrompt : undefined;
    const tools = Array.isArray(snapshot.tools)
        ? snapshot.tools
            .filter((tool) => !!tool
            && (typeof tool === 'object' || typeof tool === 'function')
            && 'name' in tool && typeof tool.name === 'string'
            && 'description' in tool && typeof tool.description === 'string')
            .map(tool => ({ name: tool.name, description: tool.description }))
        : undefined;
    if (systemPrompt === undefined && tools === undefined)
        return null;
    return { systemPrompt, tools };
}
function injectOmpExportSnapshot(html, snapshot) {
    const normalized = normalizeSnapshot(snapshot);
    if (!normalized)
        return html;
    const { match, data } = sessionDataMatch(html);
    if (normalized.systemPrompt !== undefined)
        data.systemPrompt = normalized.systemPrompt;
    if (normalized.tools !== undefined)
        data.tools = normalized.tools;
    const encoded = Buffer.from(JSON.stringify(data), 'utf8').toString('base64');
    return html.slice(0, match.index) + match[1] + encoded + match[3]
        + html.slice(match.index + match[0].length);
}
function stripVaultAttachmentsFromContent(content) {
    if (typeof content === 'string')
        return (0, helper_refs_1.stripVaultAttachmentsContext)(content);
    if (!Array.isArray(content))
        return content;
    for (let i = content.length - 1; i >= 0; i--) {
        const block = content[i];
        if (!(0, helper_values_1.record)(block) || block.type !== 'text' || typeof block.text !== 'string' || !block.text)
            continue;
        const stripped = (0, helper_refs_1.stripVaultAttachmentsContext)(block.text);
        if (stripped === block.text)
            return content;
        const next = content.slice();
        next[i] = { ...block, text: stripped };
        return next;
    }
    return content;
}
/** Strips trailing `<vault-attachments>` blocks from user messages in exported JSONL copies. */
function stripVaultAttachmentsFromJsonl(raw) {
    if (!raw.includes('<vault-attachments>'))
        return raw;
    let changed = false;
    const lines = raw.split('\n').map((line) => {
        if (!line.includes('<vault-attachments>'))
            return line;
        try {
            const entry = JSON.parse(line);
            if (!(0, helper_values_1.record)(entry) || entry.type !== 'message' || !(0, helper_values_1.record)(entry.message) || entry.message.role !== 'user')
                return line;
            const content = stripVaultAttachmentsFromContent(entry.message.content);
            if (content === entry.message.content)
                return line;
            changed = true;
            return JSON.stringify({ ...entry, message: { ...entry.message, content } });
        }
        catch {
            return line;
        }
    });
    return changed ? lines.join('\n') : raw;
}
/** Strips trailing `<vault-attachments>` blocks from user messages in imported OMP HTML shares. */
function stripVaultAttachmentsFromOmpHtml(html) {
    const { match, data } = sessionDataMatch(html, 'import');
    let changed = false;
    const entries = data.entries.map((entry) => {
        if (!(0, helper_values_1.record)(entry) || entry.type !== 'message' || !(0, helper_values_1.record)(entry.message) || entry.message.role !== 'user')
            return entry;
        const content = stripVaultAttachmentsFromContent(entry.message.content);
        if (content === entry.message.content)
            return entry;
        changed = true;
        return { ...entry, message: { ...entry.message, content } };
    });
    if (!changed)
        return html;
    const encoded = Buffer.from(JSON.stringify({ ...data, entries }), 'utf8').toString('base64');
    return html.slice(0, match.index) + match[1] + encoded + match[3]
        + html.slice(match.index + match[0].length);
}
function headerFirstSession(sessionPath, content) {
    const raw = content ?? fs.readFileSync(sessionPath, 'utf8');
    const cleaned = stripVaultAttachmentsFromJsonl(raw);
    const lines = cleaned.split('\n');
    const headerIndex = lines.findIndex((line) => {
        try {
            const entry = JSON.parse(line);
            return entry !== null && typeof entry === 'object' && 'type' in entry && entry.type === 'session';
        }
        catch {
            return false;
        }
    });
    if (headerIndex < 0)
        throw new Error('OMP session has no session header');
    if (headerIndex === 0 && content === undefined && cleaned === raw)
        return { sessionPath, tempDir: null };
    // OMP's offline exporter requires the header first. Move (never drop) the
    // title/init preamble in a temporary view, leaving the original bytes intact.
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-omp-export-'));
    const normalizedPath = path.join(tempDir, path.basename(sessionPath));
    const normalized = [lines[headerIndex], ...lines.slice(0, headerIndex), ...lines.slice(headerIndex + 1)];
    fs.writeFileSync(normalizedPath, normalized.join('\n'));
    // Supplied content is a public share bound to this one transcript: its
    // subsessions are not part of that binding, so they are never exposed.
    const subSessions = sessionPath.slice(0, -'.jsonl'.length);
    try {
        if (content === undefined && fs.statSync(subSessions).isDirectory()) {
            fs.symlinkSync(subSessions, normalizedPath.slice(0, -'.jsonl'.length), process.platform === 'win32' ? 'junction' : 'dir');
        }
    }
    catch (error) {
        if (!(0, helper_values_1.record)(error) || error.code !== 'ENOENT') {
            fs.rmSync(tempDir, { recursive: true, force: true });
            throw error;
        }
    }
    return { sessionPath: normalizedPath, tempDir };
}
function exportOmpSessionHtml(sessionPath, outputPath, { snapshot, content } = {}) {
    const descriptor = (0, harnesses_1.getHarness)('omp');
    if (!descriptor?.argv.export)
        throw new Error('OMP HTML export is not supported');
    const spec = (0, harnesses_1.resolveLaunchSpec)(descriptor);
    let normalized;
    try {
        normalized = headerFirstSession(sessionPath, content);
    }
    catch (error) {
        return Promise.reject(error);
    }
    const commandArgs = descriptor.argv.export({ file: normalized.sessionPath, output: outputPath });
    const args = [...spec.argv.slice(1), ...commandArgs];
    return new Promise((resolve, reject) => {
        (0, node_child_process_1.execFile)(spec.argv[0], args, {
            env: { ...process.env, ...spec.env },
            timeout: 120_000,
            maxBuffer: 10 * 1024 * 1024,
        }, (error, _stdout, stderr) => {
            try {
                if (error)
                    throw new Error((stderr || error.message).trim());
                if (!fs.existsSync(outputPath))
                    throw new Error('OMP exporter did not create an HTML file');
                const html = fs.readFileSync(outputPath, 'utf8');
                // Validate offline exports too: unrelated HTML is not a successful share.
                sessionDataMatch(html);
                if (snapshot)
                    fs.writeFileSync(outputPath, injectOmpExportSnapshot(html, snapshot));
                resolve(outputPath);
            }
            catch (exportError) {
                reject(exportError);
            }
            finally {
                if (normalized.tempDir)
                    fs.rmSync(normalized.tempDir, { recursive: true, force: true });
            }
        });
    });
}
