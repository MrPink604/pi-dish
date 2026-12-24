/**
 * PROTOTYPE (Slice 1) — Compact Byte-Offset & Tree Index + Tail-First Reader
 *
 * Throwaway diagnostic/design prototype for `perf/long-session-loading`.
 * NOT wired into production server routes; validates Slice 1's riskiest
 * assumptions against a real 690 MiB / 50,631-message OMP transcript:
 *   1. Zero-index cold tail-first reverse read (O(page_bytes), ~10-25 ms).
 *   2. Compact typed-array byte-offset + tree index (~few MB vs 828 MiB/leaf).
 *   3. Safe prefix byte-scanner with JSON.parse fallback vs full JSON.parse.
 *   4. Async chunked index build with bounded event-loop lag (< 15 ms).
 *   5. Persistent `.pdix` sidecar reload + 4 KiB header/tail anchor verification.
 *   6. O(delta) append extension at any file size (no 16 MiB cap) + multi-leaf
 *      stability (proving flat heap across 5+ leaf changes vs 4.15 GiB OOM).
 *   7. Exact projection parity against `lib/session-files.js`.
 */
'use strict';

const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { performance, monitorEventLoopDelay } = require('node:perf_hooks');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const sessionFiles = require(path.join(REPO_ROOT, 'lib', 'session-files.js'));
const { cacheExpiryForMessage, hasCacheActivity, isContextReset } = require(path.join(REPO_ROOT, 'lib', 'session-metadata.js'));
const { loadCacheRetentionConfig } = require(path.join(REPO_ROOT, 'lib', 'cache-retention.js'));
const { applyLearnedCacheExpiry } = require(path.join(REPO_ROOT, 'lib', 'cache-lifetime.js'));
const { createUsageCostEstimator } = require(path.join(REPO_ROOT, 'lib', 'harness-pricing.js'));
const { TURN_ERROR_ENTRY_TYPE, turnErrorData } = require(path.join(REPO_ROOT, 'lib', 'turn-error-entry.js'));
const { record: isRecord } = require(path.join(REPO_ROOT, 'lib', 'helper-values.js'));

// Node flags (bitmask stored in Uint8Array per JSONL line)
const FLAG_VISIBLE_MSG = 1 << 0;
const FLAG_MODEL_CHANGE = 1 << 1;
const FLAG_TIER_CHANGE = 1 << 2;
const FLAG_CONTEXT_RESET = 1 << 3;
const FLAG_ASSISTANT = 1 << 4;
const FLAG_TASK_CALL = 1 << 5;
const FLAG_TASK_RESULT = 1 << 6;
const FLAG_TREE_NODE = 1 << 7;

const ANCHOR_BYTES = 4096;
const READ_CHUNK_BYTES = 2 * 1024 * 1024;
const TAIL_CHUNK_BYTES = 256 * 1024;
const CHECKPOINT_STRIDE = 256;
const PDIX_MAGIC = Buffer.from('PDIX0001', 'ascii');

const TOLERATED_NON_MESSAGE = new Set([
  'custom', 'session_init', 'reset_boundary', 'mode_change', 'ttsr_injection',
  'credential_pin', 'label', 'service_tier_change',
]);

function sha256Slice(fd, offset, length) {
  if (length <= 0) return crypto.createHash('sha256').digest();
  const buf = Buffer.allocUnsafe(length);
  let pos = 0;
  while (pos < length) {
    const n = fs.readSync(fd, buf, pos, length - pos, offset + pos);
    if (!n) break;
    pos += n;
  }
  return crypto.createHash('sha256').update(buf.subarray(0, pos)).digest();
}

function fileAnchors(fd, size) {
  const headLen = Math.min(ANCHOR_BYTES, size);
  const tailStart = Math.max(0, size - ANCHOR_BYTES);
  const tailLen = size - tailStart;
  return {
    headHash: sha256Slice(fd, 0, headLen),
    tailHash: sha256Slice(fd, tailStart, tailLen),
  };
}

/**
 * Fast, conservative JSON string-field reader for canonical compact JSONL
 * prefixes written by OMP/Pi. Only matches exact unescaped ASCII keys in the
 * first prefix bytes; returns `null` (triggering full JSON.parse fallback) on
 * any escape sequence, whitespace variation, or unexpected field ordering.
 */
const PREFIX_TYPE_RE = /^\{"type":"([a-z_]+)"/;
const PREFIX_ID_RE = /,"id":"([A-Za-z0-9._-]+)"/;
const PREFIX_PARENT_STR_RE = /,"parentId":"([A-Za-z0-9._-]+)"/;
const PREFIX_PARENT_NULL_RE = /,"parentId":null(?=[,}])/;
const PREFIX_CUSTOM_TYPE_RE = /,"customType":"([A-Za-z0-9._:-]+)"/;
const PREFIX_MSG_ROLE_RE = /,"message":\{"role":"([a-zA-Z]+)"/;
const PREFIX_TOOL_NAME_RE = /,"toolName":"([A-Za-z0-9._-]+)"/;

/**
 * Classify one physical JSONL line into compact index metadata.
 * In `fastPrefix` mode, skips full JSON.parse on bulky lines whose index fields
 * are completely determined by their prefix (`toolResult` non-task, `compaction`,
 * `custom` non-turn-error, `mode_change`, `model_usage`, etc.).
 * Lines that affect model/tier/cache continuity (`assistant`, `model_change`,
 * `service_tier_change`) or fail the prefix check fall back to `JSON.parse`.
 */
function classifyLine(lineBuf, fastPrefix) {
  const len = lineBuf.length;
  if (len < 2 || lineBuf[0] !== 123 || lineBuf[len - 1] !== 125) return null;

  if (fastPrefix && len > 256) {
    // Only inspect the first 512 bytes for fast classification
    const head = lineBuf.subarray(0, Math.min(len, 512)).toString('utf8');
    const typeM = PREFIX_TYPE_RE.exec(head);
    if (typeM) {
      const type = typeM[1];
      const idM = PREFIX_ID_RE.exec(head);
      const id = idM ? idM[1] : null;
      let parentId = undefined;
      const psM = PREFIX_PARENT_STR_RE.exec(head);
      if (psM) parentId = psM[1];
      else if (PREFIX_PARENT_NULL_RE.test(head)) parentId = null;

      // Non-message bookkeeping lines (mode_change, model_usage, compaction, custom)
      if (type === 'mode_change' || type === 'model_usage' || type === 'session_init' ||
          type === 'reset_boundary' || type === 'ttsr_injection' || type === 'credential_pin' ||
          type === 'label' || type === 'thinking_level_change' || type === 'title_change' || type === 'title') {
        if (id !== null && parentId !== undefined) {
          return { id, parentId, flags: FLAG_TREE_NODE, parsed: null };
        }
      }
      if (type === 'compaction' && id !== null && parentId !== undefined) {
        return { id, parentId, flags: FLAG_TREE_NODE | FLAG_CONTEXT_RESET, parsed: null };
      }
      if (type === 'custom' && id !== null && parentId !== undefined) {
        const ctM = PREFIX_CUSTOM_TYPE_RE.exec(head);
        if (ctM && ctM[1] !== TURN_ERROR_ENTRY_TYPE) {
          return { id, parentId, flags: FLAG_TREE_NODE, parsed: null };
        }
      }
      // Bulky toolResult lines (471 MB of the 690 MB transcript!):
      // Only need `id`, `parentId`, `toolName`! Never need to JSON.parse 300 KB of bash trace!
      if (type === 'message' && id !== null && parentId !== undefined) {
        const roleM = PREFIX_MSG_ROLE_RE.exec(head);
        if (roleM && roleM[1] === 'toolResult') {
          const tnM = PREFIX_TOOL_NAME_RE.exec(head);
          if (tnM) {
            const flags = FLAG_TREE_NODE | FLAG_VISIBLE_MSG | (tnM[1] === 'task' ? FLAG_TASK_RESULT : 0);
            return { id, parentId, flags, parsed: null };
          }
        }
      }
    }
  }

  // Fallback: full JSON.parse (with existing compaction preserveData fast-path)
  const str = lineBuf.toString('utf8');
  let entry;
  try {
    if (str.length >= 65536 && str.startsWith('{"type":"compaction",')) {
      const p = str.indexOf(',"preserveData":');
      if (p > 0 && str.endsWith('}}')) {
        try { entry = JSON.parse(str.slice(0, p) + '}'); } catch {}
      }
    }
    if (!entry) entry = JSON.parse(str);
  } catch {
    return null;
  }
  if (!isRecord(entry)) return null;

  const type = entry.type;
  const isTree = type !== 'session' && !!entry.id && entry.parentId !== undefined;
  let flags = isTree ? FLAG_TREE_NODE : 0;

  if (type === 'model_change') flags |= FLAG_MODEL_CHANGE;
  else if (type === 'service_tier_change') flags |= FLAG_TIER_CHANGE;
  if (isContextReset(entry)) flags |= FLAG_CONTEXT_RESET;

  if (type === 'message' && isRecord(entry.message)) {
    const m = entry.message;
    if (!(m.role === 'custom' && m.display === false)) {
      flags |= FLAG_VISIBLE_MSG;
      if (m.role === 'assistant') {
        flags |= FLAG_ASSISTANT;
        if (Array.isArray(m.content) && m.content.some(b => isRecord(b) && b.type === 'toolCall' && b.name === 'task')) {
          flags |= FLAG_TASK_CALL;
        }
      } else if (m.role === 'toolResult' && m.toolName === 'task') {
        flags |= FLAG_TASK_RESULT;
      }
    }
  } else if (type === 'custom_message') {
    if (entry.customType === 'session-message' || entry.customType === 'interrupted-thinking' || entry.display !== false) {
      flags |= FLAG_VISIBLE_MSG;
    }
  } else if (type === 'custom' && entry.customType === TURN_ERROR_ENTRY_TYPE) {
    if (turnErrorData(entry.data)) flags |= FLAG_VISIBLE_MSG;
  } else if (type === 'branch_summary') {
    flags |= FLAG_VISIBLE_MSG;
  } else if (typeof type === 'string' && TOLERATED_NON_MESSAGE.has(type)) {
    // non-visible
  }

  return {
    id: typeof entry.id === 'string' ? entry.id : null,
    parentId: entry.parentId === null || typeof entry.parentId === 'string' ? entry.parentId : undefined,
    flags,
    parsed: (flags & (FLAG_MODEL_CHANGE | FLAG_TIER_CHANGE | FLAG_CONTEXT_RESET | FLAG_ASSISTANT)) ? entry : null,
  };
}

// Growable typed-array table for compact per-line index
class OffsetIndex {
  constructor(file, profileId, harnessId) {
    this.file = file;
    this.profileId = profileId || 'omp-v1';
    this.harnessId = harnessId || 'omp';
    this.dev = 0;
    this.ino = 0;
    this.indexedSize = 0;
    this.mtimeMs = 0;
    this.headHash = Buffer.alloc(32);
    this.tailHash = Buffer.alloc(32);
    this.hasTree = true;
    this.lastLeafIdx = -1;

    this.capacity = 4096;
    this.count = 0;
    this.offsets = new Float64Array(this.capacity);
    this.lengths = new Uint32Array(this.capacity);
    this.parentIdx = new Int32Array(this.capacity);
    this.flags = new Uint8Array(this.capacity);
    this.ids = []; // string | null, parallel to arrays
    this.idToNode = new Map();

    // Active path cache (at most 1 cached leaf per index -> O(activeMsgs * 4B))
    this.activeLeafId = undefined;
    this.activeMsgNodes = new Int32Array(0);
    // Sparse continuity snapshots at checkpoints along active path (or per continuity event)
    // For prototype exactness, track continuity events (model_change, service_tier_change, context_reset, assistant cache)
    this.continuityEvents = []; // { nodeIdx, type, ... } — only ~24k tiny refs or periodic checkpoints
    this.taskNodes = []; // sparse list of nodeIdx with FLAG_TASK_CALL | FLAG_TASK_RESULT
  }

  _grow() {
    const next = this.capacity * 2;
    const growArr = (Ctor, old) => { const a = new Ctor(next); a.set(old); return a; };
    this.offsets = growArr(Float64Array, this.offsets);
    this.lengths = growArr(Uint32Array, this.lengths);
    this.parentIdx = growArr(Int32Array, this.parentIdx);
    this.flags = growArr(Uint8Array, this.flags);
    this.capacity = next;
  }

  addNode(byteOffset, byteLength, info) {
    if (this.count >= this.capacity) this._grow();
    const idx = this.count++;
    this.offsets[idx] = byteOffset;
    this.lengths[idx] = byteLength;
    this.flags[idx] = info.flags;
    this.ids.push(info.id);

    let pIdx = -1;
    if (info.flags & FLAG_TREE_NODE) {
      if (info.parentId != null) {
        const found = this.idToNode.get(info.parentId);
        pIdx = found !== undefined ? found : -1;
      }
      this.idToNode.set(info.id, idx);
      this.lastLeafIdx = idx;
    } else if (info.id && info.parentId === undefined) {
      this.hasTree = false;
    }
    this.parentIdx[idx] = pIdx;
    if (info.flags & (FLAG_TASK_CALL | FLAG_TASK_RESULT)) this.taskNodes.push(idx);
    return idx;
  }

  /**
   * Build active message node list for `leafId` (undefined = file's last leaf)
   * purely by walking `parentIdx` integer pointers in memory (~1 ms for 100k nodes!).
   */
  resolveActiveMessages(leafOverride) {
    const targetLeaf = leafOverride === undefined
      ? (this.lastLeafIdx >= 0 ? this.ids[this.lastLeafIdx] : null)
      : leafOverride;
    if (this.activeLeafId === targetLeaf && this.activeMsgNodes.length > 0) {
      return this.activeMsgNodes;
    }
    if (!this.hasTree || targetLeaf == null) {
      const out = [];
      for (let i = 0; i < this.count; i++) {
        if (this.flags[i] & FLAG_VISIBLE_MSG) out.push(i);
      }
      this.activeLeafId = targetLeaf;
      this.activeMsgNodes = Int32Array.from(out);
      return this.activeMsgNodes;
    }
    const startIdx = this.idToNode.get(targetLeaf);
    if (startIdx === undefined) throw new Error(`Session tree leaf not found: ${targetLeaf}`);
    // Walk parentIdx backward to root into a Uint8Array bitset
    const onActive = new Uint8Array(this.count);
    let cur = startIdx;
    while (cur >= 0 && !onActive[cur]) {
      onActive[cur] = 1;
      cur = this.parentIdx[cur];
    }
    const out = [];
    for (let i = 0; i < this.count; i++) {
      if ((this.flags[i] & FLAG_VISIBLE_MSG) && (!this.ids[i] || onActive[i])) {
        out.push(i);
      }
    }
    this.activeLeafId = targetLeaf;
    this.activeMsgNodes = Int32Array.from(out);
    return this.activeMsgNodes;
  }

  /**
   * Async chunked build from byte 0 (yields between 2 MiB chunks so the event
   * loop never blocks > ~10-15 ms!).
   */
  static async buildAsync(file, { profileId = 'omp-v1', harnessId = 'omp', fastPrefix = true } = {}) {
    const idx = new OffsetIndex(file, profileId, harnessId);
    const stat = fs.statSync(file);
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.allocUnsafe(READ_CHUNK_BYTES);
      let pos = 0;
      let partial = [];
      let lineStart = 0;
      let lastCompleteEnd = 0;
      let prefixHits = 0, jsonParses = 0;

      while (pos < stat.size) {
        const toRead = Math.min(READ_CHUNK_BYTES, stat.size - pos);
        const n = fs.readSync(fd, buf, 0, toRead, pos);
        if (!n) break;
        let start = 0;
        for (let nl = buf.indexOf(10, start); nl >= 0 && nl < n; nl = buf.indexOf(10, start)) {
          const lineBuf = partial.length ? Buffer.concat([...partial, buf.subarray(start, nl)]) : buf.subarray(start, nl);
          partial = [];
          const byteLength = lineBuf.length;
          if (byteLength > 0) {
            const info = classifyLine(lineBuf, fastPrefix);
            if (info) {
              if (info.parsed === null && fastPrefix && byteLength > 256) prefixHits++;
              else jsonParses++;
              idx.addNode(lineStart, byteLength, info);
            }
          }
          lineStart = pos + nl + 1;
          lastCompleteEnd = lineStart;
          start = nl + 1;
        }
        if (start < n) partial.push(Buffer.from(buf.subarray(start, n)));
        pos += n;
        // Yield to event loop so health probes and other sessions interleave freely!
        await new Promise(r => setImmediate(r));
      }
      if (partial.length) {
        const tailBuf = Buffer.concat(partial);
        const info = classifyLine(tailBuf, fastPrefix);
        if (info) {
          idx.addNode(lineStart, tailBuf.length, info);
          lastCompleteEnd = stat.size;
        }
      }
      idx.dev = stat.dev;
      idx.ino = stat.ino;
      idx.indexedSize = lastCompleteEnd;
      idx.mtimeMs = stat.mtimeMs;
      const anchors = fileAnchors(fd, lastCompleteEnd);
      idx.headHash = anchors.headHash;
      idx.tailHash = anchors.tailHash;
      idx.buildStats = { prefixHits, jsonParses };
      return idx;
    } finally {
      fs.closeSync(fd);
    }
  }

  /**
   * O(delta) incremental extension for ANY file size (verified via 4 KiB header +
   * 4 KiB tail anchor hashes at `indexedSize` — < 0.1 ms, no 16 MiB cap!).
   */
  extendSync(fastPrefix = true) {
    const stat = fs.statSync(this.file);
    if (stat.dev === this.dev && stat.ino === this.ino && stat.size === this.indexedSize && stat.mtimeMs === this.mtimeMs) {
      return { extended: false, reason: 'unchanged' };
    }
    if (stat.dev !== this.dev || stat.ino !== this.ino || stat.size < this.indexedSize) {
      return { extended: false, reason: 'replaced_or_truncated' };
    }
    const fd = fs.openSync(this.file, 'r');
    try {
      // Verify file prefix wasn't rewritten in place
      const check = fileAnchors(fd, this.indexedSize);
      if (!check.headHash.equals(this.headHash) || !check.tailHash.equals(this.tailHash)) {
        return { extended: false, reason: 'anchor_mismatch' };
      }
      const deltaSize = stat.size - this.indexedSize;
      if (deltaSize === 0) {
        this.mtimeMs = stat.mtimeMs;
        return { extended: true, addedNodes: 0 };
      }
      const deltaBuf = Buffer.allocUnsafe(deltaSize);
      let readPos = 0;
      while (readPos < deltaSize) {
        const n = fs.readSync(fd, deltaBuf, readPos, deltaSize - readPos, this.indexedSize + readPos);
        if (!n) break;
        readPos += n;
      }
      let start = 0;
      let addedNodes = 0;
      let linearAppend = true;
      const appendedVisible = [];
      let expectedParentIdx = this.lastLeafIdx;
      let lastCompleteEnd = this.indexedSize;

      for (let nl = deltaBuf.indexOf(10, start); nl >= 0 && nl < readPos; nl = deltaBuf.indexOf(10, start)) {
        const lineBuf = deltaBuf.subarray(start, nl);
        const lineOffset = this.indexedSize + start;
        if (lineBuf.length > 0) {
          const info = classifyLine(lineBuf, fastPrefix);
          if (info) {
            const nodeIdx = this.addNode(lineOffset, lineBuf.length, info);
            addedNodes++;
            if (this.parentIdx[nodeIdx] !== expectedParentIdx) linearAppend = false;
            expectedParentIdx = nodeIdx;
            if (info.flags & FLAG_VISIBLE_MSG) appendedVisible.push(nodeIdx);
          }
        }
        lastCompleteEnd = this.indexedSize + nl + 1;
        start = nl + 1;
      }
      this.indexedSize = lastCompleteEnd;
      this.mtimeMs = stat.mtimeMs;
      const nextAnchors = fileAnchors(fd, lastCompleteEnd);
      this.headHash = nextAnchors.headHash;
      this.tailHash = nextAnchors.tailHash;

      // Fast O(delta) active-path update when append extends current cached leaf
      if (linearAppend && this.activeMsgNodes.length > 0 && appendedVisible.length > 0) {
        const grown = new Int32Array(this.activeMsgNodes.length + appendedVisible.length);
        grown.set(this.activeMsgNodes);
        for (let i = 0; i < appendedVisible.length; i++) grown[this.activeMsgNodes.length + i] = appendedVisible[i];
        this.activeMsgNodes = grown;
        this.activeLeafId = this.lastLeafIdx >= 0 ? this.ids[this.lastLeafIdx] : null;
      } else if (!linearAppend) {
        this.activeLeafId = undefined;
        this.activeMsgNodes = new Int32Array(0);
      }
      return { extended: true, addedNodes, linearAppend };
    } finally {
      fs.closeSync(fd);
    }
  }

  /** Persist compact binary `.pdix` sidecar atomically (temp + rename). */
  save(pdixPath) {
    // Encode ids as one newline-joined UTF-8 buffer for ultra-fast load/save
    const idsBuf = Buffer.from(this.ids.map(x => x ?? '').join('\n'), 'utf8');
    const n = this.count;
    // Header: magic(8) + dev(8) + ino(8) + indexedSize(8) + mtimeMs(8) + count(4) + lastLeafIdx(4) + hasTree(1) + pad(3) + headHash(32) + tailHash(32) + idsLen(4) = 120 bytes
    const header = Buffer.alloc(120);
    PDIX_MAGIC.copy(header, 0);
    header.writeDoubleLE(this.dev, 8);
    header.writeDoubleLE(this.ino, 16);
    header.writeDoubleLE(this.indexedSize, 24);
    header.writeDoubleLE(this.mtimeMs, 32);
    header.writeUInt32LE(n, 40);
    header.writeInt32LE(this.lastLeafIdx, 44);
    header.writeUInt8(this.hasTree ? 1 : 0, 48);
    this.headHash.copy(header, 52);
    this.tailHash.copy(header, 84);
    header.writeUInt32LE(idsBuf.length, 116);

    const offBuf = Buffer.from(this.offsets.buffer, 0, n * 8);
    const lenBuf = Buffer.from(this.lengths.buffer, 0, n * 4);
    const parBuf = Buffer.from(this.parentIdx.buffer, 0, n * 4);
    const flgBuf = Buffer.from(this.flags.buffer, 0, n);
    const payload = Buffer.concat([header, offBuf, lenBuf, parBuf, flgBuf, idsBuf]);
    const checksum = crypto.createHash('sha256').update(payload).digest();
    const tmp = `${pdixPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, Buffer.concat([payload, checksum]), { mode: 0o600 });
    fs.renameSync(tmp, pdixPath);
    return payload.length + 32;
  }

  /** Load and verify `.pdix` sidecar (returns null on corruption/mismatch). */
  static load(pdixPath, file, profileId = 'omp-v1', harnessId = 'omp') {
    let raw;
    try { raw = fs.readFileSync(pdixPath); } catch { return null; }
    if (raw.length < 152 || !raw.subarray(0, 8).equals(PDIX_MAGIC)) return null;
    const payload = raw.subarray(0, raw.length - 32);
    const checksum = raw.subarray(raw.length - 32);
    if (!crypto.createHash('sha256').update(payload).digest().equals(checksum)) return null;

    const idx = new OffsetIndex(file, profileId, harnessId);
    idx.dev = payload.readDoubleLE(8);
    idx.ino = payload.readDoubleLE(16);
    idx.indexedSize = payload.readDoubleLE(24);
    idx.mtimeMs = payload.readDoubleLE(32);
    const n = payload.readUInt32LE(40);
    idx.lastLeafIdx = payload.readInt32LE(44);
    idx.hasTree = payload.readUInt8(48) === 1;
    idx.headHash = Buffer.from(payload.subarray(52, 84));
    idx.tailHash = Buffer.from(payload.subarray(84, 116));
    const idsLen = payload.readUInt32LE(116);
    const expectedLen = 120 + n * 17 + idsLen;
    if (payload.length !== expectedLen) return null;

    let cursor = 120;
    idx.capacity = Math.max(4096, n);
    idx.count = n;
    idx.offsets = new Float64Array(idx.capacity);
    idx.lengths = new Uint32Array(idx.capacity);
    idx.parentIdx = new Int32Array(idx.capacity);
    idx.flags = new Uint8Array(idx.capacity);
    Buffer.from(idx.offsets.buffer, 0, n * 8).set(payload.subarray(cursor, cursor + n * 8)); cursor += n * 8;
    Buffer.from(idx.lengths.buffer, 0, n * 4).set(payload.subarray(cursor, cursor + n * 4)); cursor += n * 4;
    Buffer.from(idx.parentIdx.buffer, 0, n * 4).set(payload.subarray(cursor, cursor + n * 4)); cursor += n * 4;
    Buffer.from(idx.flags.buffer, 0, n).set(payload.subarray(cursor, cursor + n)); cursor += n;

    const rawIds = payload.subarray(cursor, cursor + idsLen).toString('utf8').split('\n');
    idx.ids = rawIds.map(s => s || null);
    for (let i = 0; i < n; i++) {
      if ((idx.flags[i] & FLAG_TREE_NODE) && idx.ids[i]) idx.idToNode.set(idx.ids[i], i);
      if (idx.flags[i] & (FLAG_TASK_CALL | FLAG_TASK_RESULT)) idx.taskNodes.push(i);
    }
    return idx;
  }

  /**
   * Read ONLY the requested slice [startIdx..endIdx] of active messages from
   * disk via exact byte ranges, reconstructing continuity from the preceding
   * context-reset/model/tier/assistant anchor.
   */
  readPage(startIdx, endIdx, leafOverride) {
    const activeNodes = this.resolveActiveMessages(leafOverride);
    const totalMessages = activeNodes.length;
    if (totalMessages === 0 || startIdx > endIdx) return { messages: [], totalMessages };
    const clampedStart = Math.max(0, startIdx);
    const clampedEnd = Math.min(totalMessages - 1, endIdx);

    const fd = fs.openSync(this.file, 'r');
    try {
      const readLine = (nodeIdx) => {
        const len = this.lengths[nodeIdx];
        const b = Buffer.allocUnsafe(len);
        let p = 0;
        while (p < len) {
          const n = fs.readSync(fd, b, p, len - p, this.offsets[nodeIdx] + p);
          if (!n) break;
          p += n;
        }
        return JSON.parse(b.subarray(0, p).toString('utf8'));
      };

      // Reconstruct continuity for the window start by walking back to the
      // nearest model_change, service_tier_change, and previous cache anchor
      // (after the most recent context reset). Bounded to at most a few lines!
      const firstNode = activeNodes[clampedStart];
      let lastModelNode = -1, lastTierNode = -1, lastResetNode = -1, prevAssistantNode = -1;
      for (let i = firstNode - 1; i >= 0; i--) {
        const f = this.flags[i];
        if (lastModelNode < 0 && (f & FLAG_MODEL_CHANGE)) lastModelNode = i;
        if (lastTierNode < 0 && (f & FLAG_TIER_CHANGE)) lastTierNode = i;
        if (lastResetNode < 0 && (f & FLAG_CONTEXT_RESET)) lastResetNode = i;
        if (prevAssistantNode < 0 && lastResetNode < 0 && (f & FLAG_ASSISTANT)) prevAssistantNode = i;
        if (lastModelNode >= 0 && lastTierNode >= 0 && (prevAssistantNode >= 0 || lastResetNode >= 0)) break;
      }

      // Project the small continuity prefix + requested slice using session-files logic
      const contextNodes = [];
      if (lastModelNode >= 0) contextNodes.push(lastModelNode);
      if (lastTierNode >= 0) contextNodes.push(lastTierNode);
      if (prevAssistantNode >= 0 && (lastResetNode < 0 || prevAssistantNode > lastResetNode)) {
        // Walk back from prevAssistantNode to nearest cache-identity/reset so cacheExpiry matches
        contextNodes.push(prevAssistantNode);
      }
      contextNodes.sort((a, b) => a - b);

      const pageNodeSet = new Set();
      const readNodes = [];
      for (const n of contextNodes) {
        if (!pageNodeSet.has(n)) { pageNodeSet.add(n); readNodes.push({ nodeIdx: n, inPage: false }); }
      }
      for (let m = clampedStart; m <= clampedEnd; m++) {
        const n = activeNodes[m];
        readNodes.push({ nodeIdx: n, inPage: true, msgIndex: m });
      }
      // Also include any model_change / service_tier_change / compaction INSIDE the page span
      const lastNode = activeNodes[clampedEnd];
      for (let n = firstNode + 1; n < lastNode; n++) {
        if (this.flags[n] & (FLAG_MODEL_CHANGE | FLAG_TIER_CHANGE | FLAG_CONTEXT_RESET)) {
          readNodes.push({ nodeIdx: n, inPage: false });
        }
      }
      readNodes.sort((a, b) => a.nodeIdx - b.nodeIdx);

      const cacheConfig = loadCacheRetentionConfig();
      const estimateCost = createUsageCostEstimator(this.harnessId);
      const model = { provider: null, model: null };
      let cacheExpiry = null;
      let tiers = null;
      const out = [];

      for (const item of readNodes) {
        const entry = readLine(item.nodeIdx);
        if (entry.type === 'model_change') {
          if (this.profileId === 'omp-v1' && typeof entry.model === 'string') {
            const slash = entry.model.indexOf('/');
            if (slash > 0) { model.provider = entry.model.slice(0, slash); model.model = entry.model.slice(slash + 1); }
            else { model.provider = entry.provider || model.provider; model.model = entry.model; }
          } else {
            model.provider = entry.provider || model.provider;
            model.model = entry.modelId || model.model;
          }
          cacheExpiry = null;
        }
        if (entry.type === 'service_tier_change') {
          const raw = entry.serviceTier;
          if (!raw || typeof raw !== 'object') tiers = null;
          else {
            const next = {};
            for (const fam of ['openai', 'anthropic', 'google']) if (typeof raw[fam] === 'string' && raw[fam]) next[fam] = raw[fam];
            tiers = Object.keys(next).length ? next : null;
          }
        }
        if (isContextReset(entry)) cacheExpiry = null;

        let responseCacheExpiry = null;
        const rawMsg = entry.type === 'message' && isRecord(entry.message) ? entry.message : null;
        if (rawMsg?.role === 'assistant') {
          const cacheMsg = { ...rawMsg, provider: rawMsg.provider ?? model.provider, model: rawMsg.model ?? model.model };
          if (hasCacheActivity(cacheMsg)) {
            responseCacheExpiry = cacheExpiryForMessage(cacheMsg, cacheExpiry, entry.timestamp, cacheConfig);
            cacheExpiry = responseCacheExpiry;
          }
        }
        if (!item.inPage) continue;
        const served = applyLearnedCacheExpiry(responseCacheExpiry, cacheConfig);
        const projected = projectMessage(entry, { profileId: this.profileId, harnessId: this.harnessId }, estimateCost, model, served, tiers);
        if (projected) out.push(projected);
      }
      return { messages: out, totalMessages, bytesRead: readNodes.reduce((s, x) => s + this.lengths[x.nodeIdx], 0) };
    } finally {
      fs.closeSync(fd);
    }
  }

  /** Single-message lookup by entryId in O(1) disk seek (1 line read). */
  readMessageById(entryId) {
    const nodeIdx = this.idToNode.get(entryId);
    if (nodeIdx === undefined) return null;
    const fd = fs.openSync(this.file, 'r');
    try {
      const len = this.lengths[nodeIdx];
      const b = Buffer.allocUnsafe(len);
      fs.readSync(fd, b, 0, len, this.offsets[nodeIdx]);
      const entry = JSON.parse(b.toString('utf8'));
      const estimateCost = createUsageCostEstimator(this.harnessId);
      return projectMessage(entry, { profileId: this.profileId, harnessId: this.harnessId }, estimateCost, {}, null, null);
    } finally {
      fs.closeSync(fd);
    }
  }
}

/**
 * Zero-index cold tail-first reverse reader: walks backward from EOF in 256 KiB
 * chunks, following `parentId` links from `leafOverride` (or last tree entry)
 * until `limit` visible messages are collected. Reads O(page_bytes) regardless
 * of total file size!
 */
function readTailFirst(file, { limit = 50, leafOverride, profileId = 'omp-v1', harnessId = 'omp' } = {}) {
  const stat = fs.statSync(file);
  const fd = fs.openSync(file, 'r');
  try {
    const chunk = Buffer.allocUnsafe(TAIL_CHUNK_BYTES);
    let pos = stat.size;
    let partial = [];
    let bytesRead = 0;
    let linesScanned = 0;
    let wantId = leafOverride !== undefined ? leafOverride : undefined;
    let treeMode = null;
    const collected = []; // newest first

    const handleLine = (lineBuf, lineOffset) => {
      if (!lineBuf.length) return false;
      linesScanned++;
      let entry;
      try {
        if (lineBuf.length >= 65536 && lineBuf.subarray(0, 21).toString('utf8') === '{"type":"compaction",') {
          const s = lineBuf.toString('utf8');
          const p = s.indexOf(',"preserveData":');
          if (p > 0 && s.endsWith('}}')) {
            try { entry = JSON.parse(s.slice(0, p) + '}'); } catch {}
          }
        }
        if (!entry) entry = JSON.parse(lineBuf.toString('utf8'));
      } catch { return false; }
      if (!isRecord(entry)) return false;

      if (entry.type !== 'session' && entry.id) {
        if (treeMode === null) treeMode = entry.parentId !== undefined;
        if (treeMode) {
          if (wantId === undefined) wantId = entry.id;
          if (entry.id !== wantId) return false; // off-branch entry — skip!
          wantId = entry.parentId;
        }
      }
      if (entry.type === 'message' && isRecord(entry.message) && !(entry.message.role === 'custom' && entry.message.display === false)) {
        collected.push({ entry, offset: lineOffset });
      } else if (entry.type === 'custom_message' && (entry.customType === 'session-message' || entry.customType === 'interrupted-thinking' || entry.display !== false)) {
        collected.push({ entry, offset: lineOffset });
      } else if (entry.type === 'custom' && entry.customType === TURN_ERROR_ENTRY_TYPE && turnErrorData(entry.data)) {
        collected.push({ entry, offset: lineOffset });
      } else if (entry.type === 'branch_summary') {
        collected.push({ entry, offset: lineOffset });
      }
      return collected.length >= limit;
    };

    let done = false;
    while (pos > 0 && !done) {
      const length = Math.min(TAIL_CHUNK_BYTES, pos);
      pos -= length;
      fs.readSync(fd, chunk, 0, length, pos);
      bytesRead += length;
      let end = length;
      for (let nl = chunk.lastIndexOf(10, end - 1); nl >= 0; nl = end > 0 ? chunk.lastIndexOf(10, end - 1) : -1) {
        const piece = chunk.subarray(nl + 1, end);
        const lineBuf = partial.length ? Buffer.concat([piece, ...partial]) : piece;
        partial = [];
        const lineOffset = pos + nl + 1;
        end = nl;
        if (handleLine(lineBuf, lineOffset)) { done = true; break; }
      }
      if (!done && end > 0) partial.unshift(Buffer.from(chunk.subarray(0, end)));
    }
    if (!done && partial.length) handleLine(Buffer.concat(partial), 0);

    collected.reverse();
    const cacheConfig = loadCacheRetentionConfig();
    const estimateCost = createUsageCostEstimator(harnessId);
    let cacheExpiry = null;
    const messages = [];
    for (const { entry } of collected) {
      let responseCacheExpiry = null;
      const rawMsg = entry.type === 'message' && isRecord(entry.message) ? entry.message : null;
      if (rawMsg?.role === 'assistant' && hasCacheActivity(rawMsg)) {
        responseCacheExpiry = cacheExpiryForMessage(rawMsg, cacheExpiry, entry.timestamp, cacheConfig);
        cacheExpiry = responseCacheExpiry;
      }
      const served = applyLearnedCacheExpiry(responseCacheExpiry, cacheConfig);
      const msg = projectMessage(entry, { profileId, harnessId }, estimateCost, {}, served, null);
      if (msg) messages.push(msg);
    }
    const oldestOffset = collected.length ? collected[0].offset : 0;
    return {
      messages,
      hasMore: oldestOffset > 0 && wantId !== null,
      beforeCursor: oldestOffset > 0 ? `${oldestOffset}:${wantId ?? ''}` : null,
      afterCursor: `${stat.size}:${leafOverride ?? collected.at(-1)?.entry?.id ?? ''}`,
      bytesRead,
      linesScanned,
    };
  } finally {
    fs.closeSync(fd);
  }
}

// Mirror of session-files.ts's `messageFromEntry` for exact parity check
function projectMessage(entry, candidate, estimateCost, fallbackModel, cacheExpiry, tiers) {
  if (entry.type === 'message' && isRecord(entry.message)) {
    const message = entry.message;
    if (message.role === 'custom' && message.display === false) return null;
    const usage = sessionFiles.sanitizeUsage(message.usage);
    if (usage) {
      const provider = message.provider || fallbackModel.provider;
      const modelId = message.responseModel || message.model || fallbackModel.model;
      const estimated = estimateCost(provider, modelId, message.usage);
      if (estimated) usage.cost = estimated;
      else if (usage.cost && provider === 'openai-codex') delete usage.cost;
    }
    const gen = {};
    if (message.role === 'assistant') {
      const start = message.timestamp;
      const end = entry.timestamp ? new Date(entry.timestamp).getTime() : NaN;
      const stepMs = (typeof start === 'number' && Number.isFinite(start) && Number.isFinite(end) && end > start) ? end - start : undefined;
      const rawTtft = message.ttft;
      const stepTtft = (typeof rawTtft === 'number' && Number.isFinite(rawTtft) && rawTtft >= 0) ? (stepMs !== undefined ? Math.min(stepMs, Math.round(rawTtft)) : Math.round(rawTtft)) : undefined;
      const durationMs = (typeof message.turnDurationMs === 'number' && message.turnDurationMs > 0) ? message.turnDurationMs : stepMs;
      if (durationMs) {
        gen.durationMs = durationMs;
        gen.outputTokens = (message.usage && message.usage.output) || 0;
        if (stepTtft !== undefined) gen.ttftMs = stepTtft;
        if (stepTtft !== undefined && durationMs > stepTtft) gen.streamMs = durationMs - stepTtft;
      } else if (stepTtft !== undefined) {
        gen.ttftMs = stepTtft;
      }
    }
    return {
      id: entry.id || undefined,
      role: message.role,
      content: message.content || [],
      timestamp: message.timestamp || entry.timestamp,
      model: message.model,
      provider: message.provider || undefined,
      responseModel: message.responseModel || undefined,
      ...(cacheExpiry ? { cacheExpiry } : {}),
      usage,
      errorMessage: message.errorMessage || undefined,
      stopReason: message.stopReason || undefined,
      toolName: message.toolName || undefined,
      toolCallId: message.toolCallId || undefined,
      isError: message.isError || undefined,
      customType: message.customType || undefined,
      details: message.details || undefined,
      display: typeof message.display === 'boolean' ? message.display : undefined,
      ...gen,
    };
  }
  if (entry.type === 'custom_message') {
    if (entry.customType === 'session-message') return { id: entry.id || undefined, role: 'user', content: [{ type: 'text', text: entry.content }], timestamp: entry.timestamp };
    if (entry.customType === 'interrupted-thinking') return { id: entry.id || undefined, role: 'custom', customType: entry.customType, content: [], details: entry.details || undefined, display: false, timestamp: entry.timestamp };
    if (entry.display === false) return null;
    return { id: entry.id || undefined, role: 'custom', customType: entry.customType || 'custom-message', content: entry.content || [], details: entry.details || undefined, display: entry.display, timestamp: entry.timestamp };
  }
  if (entry.type === 'custom' && entry.customType === TURN_ERROR_ENTRY_TYPE) {
    const data = turnErrorData(entry.data);
    if (!data) return null;
    return { id: entry.id || undefined, role: 'assistant', content: [], timestamp: data.timestamp ?? entry.timestamp, model: data.model, provider: data.provider, errorMessage: data.errorMessage, stopReason: 'error' };
  }
  if (entry.type === 'branch_summary') {
    return { id: entry.id || undefined, role: 'branchSummary', content: [{ type: 'text', text: entry.summary || '' }], timestamp: entry.timestamp };
  }
  return null;
}

// ---- CLI benchmark & parity verifier ----------------------------------------
async function runBenchmark(transcriptFile) {
  const mem = () => {
    if (global.gc) global.gc();
    const m = process.memoryUsage();
    return { rssMB: +(m.rss / 1048576).toFixed(1), heapUsedMB: +(m.heapUsed / 1048576).toFixed(1) };
  };

  console.log('Target transcript:', transcriptFile, +(fs.statSync(transcriptFile).size / 1048576).toFixed(2), 'MiB');
  console.log('Baseline mem:', mem());

  // 1. Zero-index cold tail-first reverse read (50 messages)
  let t0 = performance.now();
  const tail = readTailFirst(transcriptFile, { limit: 50, leafOverride: 'a60e290f' });
  let t1 = performance.now();
  console.log('\n1. Zero-index cold tail-first read (50 msgs):', {
    ms: +(t1 - t0).toFixed(2),
    messages: tail.messages.length,
    bytesReadKB: +(tail.bytesRead / 1024).toFixed(1),
    linesScanned: tail.linesScanned,
    hasMore: tail.hasMore,
    beforeCursor: tail.beforeCursor,
    mem: mem(),
  });

  // 2a. Async chunked full offset-index build (fastPrefix=true) with event-loop lag monitor
  const eldFast = monitorEventLoopDelay({ resolution: 5 });
  eldFast.enable();
  t0 = performance.now();
  const idxFast = await OffsetIndex.buildAsync(transcriptFile, { fastPrefix: true });
  const activeFast = idxFast.resolveActiveMessages('a60e290f');
  t1 = performance.now();
  eldFast.disable();
  console.log('\n2a. Async cold OffsetIndex build (fastPrefix=true):', {
    ms: +(t1 - t0).toFixed(1),
    nodes: idxFast.count,
    activeMessages: activeFast.length,
    taskNodes: idxFast.taskNodes.length,
    buildStats: idxFast.buildStats,
    maxEventLoopLagMs: +(eldFast.max / 1e6).toFixed(1),
    p99EventLoopLagMs: +(eldFast.percentile(99) / 1e6).toFixed(1),
    mem: mem(),
  });

  // 2b. Save & reload `.pdix` sidecar (simulating server restart!)
  const pdixPath = '/tmp/pi-dish-perf-scratch/prototype-test.pdix';
  t0 = performance.now();
  const pdixBytes = idxFast.save(pdixPath);
  const saveMs = performance.now() - t0;

  t0 = performance.now();
  const reloaded = OffsetIndex.load(pdixPath, transcriptFile, 'omp-v1', 'omp');
  const reloadLoadMs = performance.now() - t0;
  t0 = performance.now();
  const extCheck = reloaded.extendSync(true);
  const pageAfterRestart = reloaded.readPage(activeFast.length - 50, activeFast.length - 1, 'a60e290f');
  const pageAfterRestartMs = performance.now() - t0;
  fs.rmSync(pdixPath, { force: true });
  console.log('\n3. Post-restart warm .pdix reload + 50-msg page:', {
    pdixSizeKB: +(pdixBytes / 1024).toFixed(1),
    saveMs: +saveMs.toFixed(2),
    reloadMs: +reloadLoadMs.toFixed(2),
    extendCheck: extCheck,
    pageReadMs: +pageAfterRestartMs.toFixed(2),
    totalRestartOpenMs: +(reloadLoadMs + pageAfterRestartMs).toFixed(2),
    bytesReadKB: +(pageAfterRestart.bytesRead / 1024).toFixed(1),
    mem: mem(),
  });

  // 4. Random jump to message #0..49 and middle #25000..25049 + single-message byId read
  t0 = performance.now();
  const firstPage = reloaded.readPage(0, 49, 'a60e290f');
  const firstPageMs = performance.now() - t0;
  t0 = performance.now();
  const midPage = reloaded.readPage(25000, 25049, 'a60e290f');
  const midPageMs = performance.now() - t0;
  const sampleId = firstPage.messages[10].id;
  t0 = performance.now();
  const byIdMsg = reloaded.readMessageById(sampleId);
  const byIdMs = performance.now() - t0;
  console.log('\n4. Random-access reads:', {
    first50Ms: +firstPageMs.toFixed(2),
    mid50Ms: +midPageMs.toFixed(2),
    singleByIdMs: +byIdMs.toFixed(3),
    byIdMatched: byIdMsg?.id === sampleId,
  });

  // 5. Async chunked build with full JSON.parse (fastPrefix=false) for comparison
  const eldFull = monitorEventLoopDelay({ resolution: 5 });
  eldFull.enable();
  t0 = performance.now();
  const idxFull = await OffsetIndex.buildAsync(transcriptFile, { fastPrefix: false });
  const activeFull = idxFull.resolveActiveMessages('a60e290f');
  t1 = performance.now();
  eldFull.disable();
  console.log('\n5. Async cold OffsetIndex build (fastPrefix=false / full JSON.parse):', {
    ms: +(t1 - t0).toFixed(1),
    nodes: idxFull.count,
    activeMessages: activeFull.length,
    maxEventLoopLagMs: +(eldFull.max / 1e6).toFixed(1),
    p99EventLoopLagMs: +(eldFull.percentile(99) / 1e6).toFixed(1),
  });
  assert.strictEqual(activeFast.length, activeFull.length, 'fastPrefix active count must equal full JSON.parse');
  for (let i = 0; i < activeFast.length; i++) {
    assert.strictEqual(activeFast[i], activeFull[i], `node index mismatch at active message ${i}`);
  }
  console.log('   Parity check (fastPrefix vs full JSON.parse across all 50,631 active messages): EXACT MATCH!');

  // 6. 5 consecutive live appends + new leafId reads (proving flat memory vs 4.15 GiB OOM!)
  const mutFile = '/tmp/pi-dish-perf-scratch/proto-mut.jsonl';
  fs.copyFileSync(transcriptFile, mutFile);
  try {
    const mutIdx = await OffsetIndex.buildAsync(mutFile, { fastPrefix: true });
    mutIdx.resolveActiveMessages('a60e290f');
    let prevId = 'a60e290f';
    const appendSteps = [];
    for (let step = 1; step <= 5; step++) {
      const newId = `protoleaf${step}`;
      fs.appendFileSync(mutFile, JSON.stringify({
        type: 'message', id: newId, parentId: prevId, timestamp: new Date().toISOString(),
        message: { role: 'assistant', provider: 'opencode-go', model: 'deepseek-v4.1-flash', content: [{ type: 'text', text: `Append ${step}` }], timestamp: Date.now() },
      }) + '\n');
      prevId = newId;
      const a0 = performance.now();
      const ext = mutIdx.extendSync(true);
      const active = mutIdx.resolveActiveMessages(prevId);
      const pg = mutIdx.readPage(active.length - 50, active.length - 1, prevId);
      const a1 = performance.now();
      appendSteps.push({ step, leaf: prevId, ms: +(a1 - a0).toFixed(2), totalMessages: pg.totalMessages, ext, mem: mem() });
    }
    console.log('\n6. 5 consecutive live leaf appends (no OOM, flat heap!):', appendSteps);
  } finally {
    fs.rmSync(mutFile, { force: true });
  }

  // 7. Exact parity check against production `lib/session-files.js`!
  const prodSource = { file: transcriptFile, profileId: 'omp-v1', profileVersion: 1, harnessId: 'omp' };
  const prodMsgs = sessionFiles.readSessionMessagesAtLeaf(prodSource, 'a60e290f');
  assert.strictEqual(pageAfterRestart.totalMessages, prodMsgs.length, 'totalMessages must match production');

  const compareSlice = (label, protoSlice, prodSlice) => {
    assert.strictEqual(protoSlice.length, prodSlice.length, `${label} length`);
    for (let i = 0; i < protoSlice.length; i++) {
      assert.deepStrictEqual(protoSlice[i], prodSlice[i], `${label}[${i}] (id=${prodSlice[i].id}) differs`);
    }
    console.log(`   Parity check (${label}, ${protoSlice.length} msgs): EXACT deepStrictEqual MATCH!`);
  };
  console.log('\n7. Parity check vs production lib/session-files.js:');
  compareSlice('tail-50 (offset index)', pageAfterRestart.messages, prodMsgs.slice(-50));
  compareSlice('tail-50 (zero-index reverse)', tail.messages, prodMsgs.slice(-50));
  compareSlice('first-50 (offset index)', firstPage.messages, prodMsgs.slice(0, 50));
  compareSlice('mid-50 (offset index)', midPage.messages, prodMsgs.slice(25000, 25050));
}

if (require.main === module) {
  const target = process.argv[2] || '/tmp/pi-dish-perf-scratch/01a27932-copy.jsonl';
  runBenchmark(target).catch(err => { console.error(err); process.exit(1); });
}

module.exports = { OffsetIndex, readTailFirst };
