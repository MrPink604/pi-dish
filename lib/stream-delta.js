// Generated from src/core/stream-delta.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.extractDeltaBlocks = extractDeltaBlocks;
exports.assistantEnvelopeSignature = assistantEnvelopeSignature;
exports.deltaBlocksIntegrity = deltaBlocksIntegrity;
exports.computeDeltaPatches = computeDeltaPatches;
exports.decodeDeltaBaseMeta = decodeDeltaBaseMeta;
exports.decodeDeltaFrame = decodeDeltaFrame;
exports.applyDeltaPatches = applyDeltaPatches;
/**
 * Opt-in SSE append-delta codec (`?delta=1`, confirmed by `init.delta === 1`).
 *
 * Fidelity boundary: deltas convey only rendered `text`/`thinking` block appends
 * while an assistant envelope is unchanged. Usage-only or non-rendered metadata
 * updates (e.g. signatures) are not transmitted mid-stream; `message_end` remains
 * authoritative for the final persisted message and metadata. Any envelope change,
 * non-append rewrite, `toolCall`/media block, or integrity mismatch falls back to
 * a full `message_update` snapshot or client resync.
 */
const helper_values_1 = require("./helper-values");
const HEX_8 = /^[0-9a-f]{8}$/;
const isNonNegInt = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isPosInt = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const hasOtherPayload = (b) => b.id !== undefined || b.name !== undefined || b.arguments !== undefined || b.url !== undefined
    || b.data !== undefined || b.path !== undefined || b.mimeType !== undefined || b.taskSubagents !== undefined;
/** Extract append-only text/thinking blocks; returns null on toolCall, media, string content, or non-assistant. */
function extractDeltaBlocks(message) {
    if (!(0, helper_values_1.record)(message) || message.role !== 'assistant' || !Array.isArray(message.content))
        return null;
    const out = [];
    for (const block of message.content) {
        if (!(0, helper_values_1.record)(block) || hasOtherPayload(block))
            return null;
        if (block.type === 'text' && typeof block.text === 'string' && block.thinking === undefined)
            out.push({ type: 'text', text: block.text });
        else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.text === undefined)
            out.push({ type: 'thinking', text: block.thinking });
        else
            return null;
    }
    return out;
}
/** Envelope identity for an assistant stream message; any change forces a fresh full base snapshot. */
function assistantEnvelopeSignature(message) {
    if (!(0, helper_values_1.record)(message) || message.role !== 'assistant')
        return null;
    return JSON.stringify([
        message.id ?? null, message.index ?? null, message.timestamp ?? null,
        message.model ?? null, message.responseModel ?? null, message.provider ?? null,
        message.stopReason ?? null, message.errorMessage ?? null, message.isError === true,
    ]);
}
/** FNV-1a 32-bit checksum and total UTF-16 code-unit length across all blocks and boundaries. */
function deltaBlocksIntegrity(blocks) {
    let hash = 0x811c9dc5, len = 0;
    const mix = (v) => { hash ^= v & 0xff; hash = Math.imul(hash, 0x01000193); };
    mix(blocks.length);
    for (const block of blocks) {
        mix(0x1f);
        mix(block.type === 'text' ? 1 : 2);
        const { text } = block, n = text.length;
        len += n;
        mix(n);
        mix(n >>> 8);
        mix(n >>> 16);
        for (let j = 0; j < n; j++) {
            const code = text.charCodeAt(j);
            mix(code);
            mix(code >>> 8);
        }
    }
    return { len, hash: (hash >>> 0).toString(16).padStart(8, '0') };
}
/** Append-only patches from `prev` to `next`, or null on any non-append mutation. */
function computeDeltaPatches(prev, next) {
    if (next.length < prev.length)
        return null;
    const patches = [];
    for (let i = 0; i < next.length; i++) {
        const cur = next[i], old = prev[i];
        if (!old)
            patches.push({ i, type: cur.type, append: cur.text });
        else if (old.type !== cur.type || !cur.text.startsWith(old.text))
            return null;
        else if (cur.text.length > old.text.length)
            patches.push({ i, type: cur.type, append: cur.text.slice(old.text.length) });
    }
    return patches;
}
function decodeDeltaBaseMeta(value) {
    if (!(0, helper_values_1.record)(value) || !isPosInt(value.base) || value.seq !== 0 || !isNonNegInt(value.len))
        return null;
    if (typeof value.hash !== 'string' || !HEX_8.test(value.hash))
        return null;
    return { base: value.base, seq: 0, len: value.len, hash: value.hash };
}
function decodeDeltaFrame(value) {
    if (!(0, helper_values_1.record)(value) || !isPosInt(value.base) || !isPosInt(value.seq) || !isNonNegInt(value.len))
        return null;
    if (typeof value.hash !== 'string' || !HEX_8.test(value.hash) || !Array.isArray(value.blocks) || !value.blocks.length)
        return null;
    const blocks = [];
    for (const raw of value.blocks) {
        if (!(0, helper_values_1.record)(raw) || !isNonNegInt(raw.i) || typeof raw.append !== 'string')
            return null;
        if (raw.type !== 'text' && raw.type !== 'thinking')
            return null;
        blocks.push({ i: raw.i, type: raw.type, append: raw.append });
    }
    return { base: value.base, seq: value.seq, len: value.len, hash: value.hash, blocks };
}
/** Apply a validated delta frame without mutating `prev`; returns null on index/type/length/hash mismatch. */
function applyDeltaPatches(prev, frame) {
    const next = prev.map(block => ({ ...block }));
    for (const patch of frame.blocks) {
        if (patch.i === next.length)
            next.push({ type: patch.type, text: patch.append });
        else if (patch.i < next.length && next[patch.i].type === patch.type)
            next[patch.i] = { type: patch.type, text: next[patch.i].text + patch.append };
        else
            return null;
    }
    const integrity = deltaBlocksIntegrity(next);
    return integrity.len === frame.len && integrity.hash === frame.hash ? next : null;
}
