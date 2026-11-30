/**
 * Pure section parsing, patching, section reading, and over-cap diagnostics for
 * a bot's markdown notebook (`context_notes`).
 *
 * Sections are markdown `## ` headings (column 0, outside closed fenced code
 * blocks); each section runs to the next `## ` heading or the end of the
 * notebook. Headings match strictly on the text after `## `, trimmed.
 */

export interface NotebookSection {
  /** Trimmed text after `## `. */
  heading: string;
  /** Start character offset of the `## ` line in the document. */
  start: number;
  /** End character offset of the heading line (before any `\r` or `\n`). */
  headingEnd: number;
  /** Start character offset of the section body (after the heading line's newline, or `doc.length`). */
  bodyStart: number;
  /** End character offset of the section (start of the next `## ` line, or `doc.length`). */
  end: number;
}

export type NotebookPatchOp =
  | { op: 'replace_section'; heading: string; text: string }
  | { op: 'append_section'; heading: string; text: string }
  | { op: 'add_section'; heading: string; text: string; after?: string }
  | { op: 'delete_section'; heading: string }
  | { op: 'replace_text'; find: string; text: string };

export type NotebookResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface NotebookSectionSize {
  label: string;
  bytes: number;
}

interface LineSpan {
  start: number;
  /** End of line content, excluding trailing `\r` and `\n`. */
  contentEnd: number;
  /** Start of the next line (after `\n`), or `doc.length` for the final line. */
  nextStart: number;
  text: string;
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

function splitLineSpans(doc: string): LineSpan[] {
  if (!doc) return [];
  const lines: LineSpan[] = [];
  let pos = 0;
  while (pos < doc.length) {
    const nl = doc.indexOf('\n', pos);
    const rawEnd = nl === -1 ? doc.length : nl;
    const contentEnd = rawEnd > pos && doc[rawEnd - 1] === '\r' ? rawEnd - 1 : rawEnd;
    const nextStart = nl === -1 ? doc.length : nl + 1;
    lines.push({ start: pos, contentEnd, nextStart, text: doc.slice(pos, contentEnd) });
    pos = nextStart;
  }
  return lines;
}

/**
 * If line `index` opens a CommonMark fenced code block that has a matching
 * closing fence later in `lines`, return the closing line's index; otherwise -1.
 */
function findClosingFence(lines: readonly LineSpan[], index: number): number {
  const open = FENCE_OPEN.exec(lines[index].text);
  if (!open) return -1;
  const marker = open[1];
  const char = marker[0];
  const rest = open[2];
  // CommonMark: backtick fence info strings cannot contain backticks.
  if (char === '`' && rest.includes('`')) return -1;
  for (let j = index + 1; j < lines.length; j++) {
    const close = FENCE_CLOSE.exec(lines[j].text);
    if (close && close[1][0] === char && close[1].length >= marker.length) return j;
  }
  return -1;
}

/** Parse all `## ` sections in `doc`, ignoring `## ` lines inside closed fenced code blocks. */
export function parseNotebookSections(doc: string): NotebookSection[] {
  const lines = splitLineSpans(doc);
  const headings: { heading: string; line: LineSpan }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const close = findClosingFence(lines, i);
    if (close !== -1) {
      i = close;
      continue;
    }
    const line = lines[i];
    if (!line.text.startsWith('## ')) continue;
    const heading = line.text.slice(3).trim();
    if (!heading) continue;
    headings.push({ heading, line });
  }
  return headings.map((entry, idx) => ({
    heading: entry.heading,
    start: entry.line.start,
    headingEnd: entry.line.contentEnd,
    bodyStart: entry.line.nextStart,
    end: idx + 1 < headings.length ? headings[idx + 1].line.start : doc.length,
  }));
}

export function formatExistingHeadings(sections: readonly NotebookSection[]): string {
  if (!sections.length) return 'Existing headings: (none)';
  return `Existing headings: ${sections.map(section => JSON.stringify(section.heading)).join(', ')}`;
}

function findUniqueSection(
  sections: readonly NotebookSection[],
  rawHeading: string,
  noun: string,
): NotebookResult<NotebookSection> {
  const target = rawHeading.trim();
  if (!target) {
    return { ok: false, error: `${noun} heading must be non-empty. ${formatExistingHeadings(sections)}` };
  }
  const matches = sections.filter(section => section.heading === target);
  if (matches.length === 0) {
    return { ok: false, error: `${noun} ${JSON.stringify(target)} not found. ${formatExistingHeadings(sections)}` };
  }
  if (matches.length > 1) {
    return {
      ok: false,
      error: `${noun} ${JSON.stringify(target)} is ambiguous (matches ${matches.length} sections). ${formatExistingHeadings(sections)}`,
    };
  }
  return { ok: true, value: matches[0] };
}

function trailingLineBreakCount(slice: string): number {
  const match = /(?:\r?\n)+$/.exec(slice);
  if (!match) return 0;
  let count = 0;
  for (let i = 0; i < match[0].length; i++) {
    if (match[0][i] === '\n') count++;
  }
  return count;
}

function stripTrailingNewlines(value: string): string {
  return value.replace(/(?:\r?\n)+$/, '');
}

function normalizeText(value: string): string {
  return stripTrailingNewlines(value.replace(/\r\n/g, '\n'));
}

function sectionSeparator(doc: string, section: NotebookSection): string {
  const breaks = trailingLineBreakCount(doc.slice(section.start, section.end));
  if (section.end < doc.length) return breaks >= 2 ? '\n\n' : '\n';
  return breaks >= 1 ? '\n' : '';
}

/** Read a single `## ` section by trimmed heading, including its heading line. */
export function readNotebookSection(doc: string, heading: string): NotebookResult<string> {
  const sections = parseNotebookSections(doc);
  const found = findUniqueSection(sections, heading, 'Section');
  if (!found.ok) return found;
  const section = found.value;
  return { ok: true, value: stripTrailingNewlines(doc.slice(section.start, section.end)) };
}

/**
 * UTF-8 byte breakdown of `doc`, largest first: each `## ` section (its full
 * span up to the next `## ` heading or EOF) plus `(preamble)` when text precedes
 * the first `## ` heading. The returned byte counts sum to `Buffer.byteLength(doc, 'utf8')`.
 */
export function notebookSectionSizes(doc: string): NotebookSectionSize[] {
  const sections = parseNotebookSections(doc);
  if (!sections.length) return [];
  const sizes: NotebookSectionSize[] = [];
  const preambleBytes = Buffer.byteLength(doc.slice(0, sections[0].start), 'utf8');
  if (preambleBytes > 0) sizes.push({ label: '(preamble)', bytes: preambleBytes });
  for (const section of sections) {
    sizes.push({
      label: section.heading,
      bytes: Buffer.byteLength(doc.slice(section.start, section.end), 'utf8'),
    });
  }
  return sizes.sort((a, b) => b.bytes - a.bytes);
}

/** Refusal message when `candidate` exceeds `maxBytes`, with exact byte deficit and per-section sizes. */
export function formatOverCapRefusal(candidate: string, maxBytes: number): string {
  const bytes = Buffer.byteLength(candidate, 'utf8');
  const deficit = bytes - maxBytes;
  const sizes = notebookSectionSizes(candidate);
  if (!sizes.length) {
    return `Not saved: ${bytes} bytes is ${deficit} bytes over the ${maxBytes}-byte cap. No "## " sections found; shorten it by at least ${deficit} bytes and retry.`;
  }
  const lines = [
    `Not saved: ${bytes} bytes is ${deficit} bytes over the ${maxBytes}-byte cap.`,
    'Section sizes (largest first):',
    ...sizes.map(entry => `- ${entry.label}: ${entry.bytes} bytes`),
    `Cut at least ${deficit} bytes and retry.`,
  ];
  return lines.join('\n');
}

function applyOneOp(doc: string, op: NotebookPatchOp): NotebookResult<string> {
  const sections = parseNotebookSections(doc);

  if (op.op === 'replace_section') {
    const found = findUniqueSection(sections, op.heading, 'section');
    if (!found.ok) return found;
    const section = found.value;
    const headingLine = doc.slice(section.start, section.headingEnd);
    const body = normalizeText(op.text);
    const sep = sectionSeparator(doc, section);
    const replacement = `${headingLine}${body ? `\n${body}` : ''}${sep}`;
    return { ok: true, value: doc.slice(0, section.start) + replacement + doc.slice(section.end) };
  }

  if (op.op === 'append_section') {
    const found = findUniqueSection(sections, op.heading, 'section');
    if (!found.ok) return found;
    const section = found.value;
    const headingLine = doc.slice(section.start, section.headingEnd);
    const existingBody = stripTrailingNewlines(doc.slice(section.bodyStart, section.end));
    const addition = normalizeText(op.text);
    const nextBody = !addition ? existingBody : existingBody ? `${existingBody}\n${addition}` : addition;
    const sep = sectionSeparator(doc, section);
    const replacement = `${headingLine}${nextBody ? `\n${nextBody}` : ''}${sep}`;
    return { ok: true, value: doc.slice(0, section.start) + replacement + doc.slice(section.end) };
  }

  if (op.op === 'add_section') {
    const cleanHeading = op.heading.trim();
    if (!cleanHeading || /[\r\n]/.test(cleanHeading)) {
      return { ok: false, error: 'heading must be a non-empty single line.' };
    }
    if (cleanHeading.startsWith('## ')) {
      return { ok: false, error: 'heading must omit the leading "## " prefix.' };
    }
    if (sections.some(section => section.heading === cleanHeading)) {
      return {
        ok: false,
        error: `section ${JSON.stringify(cleanHeading)} already exists. ${formatExistingHeadings(sections)}`,
      };
    }
    const body = normalizeText(op.text);
    const block = body ? `## ${cleanHeading}\n${body}` : `## ${cleanHeading}`;

    if (op.after === undefined) {
      if (!doc.trim()) return { ok: true, value: block };
      const hadTrailingNewline = trailingLineBreakCount(doc) > 0;
      const trimmed = stripTrailingNewlines(doc);
      return { ok: true, value: `${trimmed}\n\n${block}${hadTrailingNewline ? '\n' : ''}` };
    }

    const foundAnchor = findUniqueSection(sections, op.after, 'anchor section');
    if (!foundAnchor.ok) return foundAnchor;
    const anchor = foundAnchor.value;
    const rawAnchor = doc.slice(anchor.start, anchor.end);
    const anchorContent = stripTrailingNewlines(rawAnchor);
    const sep = sectionSeparator(doc, anchor);
    return {
      ok: true,
      value: doc.slice(0, anchor.start) + anchorContent + '\n\n' + block + sep + doc.slice(anchor.end),
    };
  }

  if (op.op === 'delete_section') {
    const found = findUniqueSection(sections, op.heading, 'section');
    if (!found.ok) return found;
    const section = found.value;
    const before = doc.slice(0, section.start);
    const after = doc.slice(section.end);
    if (!after) {
      const hadTrailingNewline = trailingLineBreakCount(doc) > 0;
      const trimmedBefore = stripTrailingNewlines(before);
      return { ok: true, value: trimmedBefore ? `${trimmedBefore}${hadTrailingNewline ? '\n' : ''}` : '' };
    }
    return { ok: true, value: before + after };
  }

  if (op.op === 'replace_text') {
    if (!op.find) {
      return { ok: false, error: `find must be non-empty. ${formatExistingHeadings(sections)}` };
    }
    let count = 0;
    let firstIndex = -1;
    let pos = 0;
    while (true) {
      const idx = doc.indexOf(op.find, pos);
      if (idx === -1) break;
      if (count === 0) firstIndex = idx;
      count++;
      pos = idx + 1;
    }
    if (count === 0) {
      return { ok: false, error: `find text not found (0 matches). ${formatExistingHeadings(sections)}` };
    }
    if (count > 1) {
      return {
        ok: false,
        error: `find text matched ${count} times (must match exactly once). ${formatExistingHeadings(sections)}`,
      };
    }
    return { ok: true, value: doc.slice(0, firstIndex) + op.text + doc.slice(firstIndex + op.find.length) };
  }

  // Exhaustiveness check.
  const impossible: never = op;
  return { ok: false, error: `unknown patch op: ${JSON.stringify(impossible)}` };
}

/**
 * Apply `ops` sequentially and atomically to `notebook`, checking `maxBytes` on
 * the resulting notebook. Any op failure or cap violation returns `{ ok: false }`
 * without modifying anything.
 */
export function applyNotebookPatch(
  notebook: string,
  ops: readonly NotebookPatchOp[],
  maxBytes: number,
): NotebookResult<{ notebook: string; bytes: number }> {
  if (!ops.length) {
    return { ok: false, error: 'Not saved: patch requires a non-empty ops array.' };
  }
  let current = notebook;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const next = applyOneOp(current, op);
    if (!next.ok) {
      return { ok: false, error: `Not saved: ops[${i}] (${op.op}) failed: ${next.error}` };
    }
    current = next.value;
  }
  const bytes = Buffer.byteLength(current, 'utf8');
  if (bytes > maxBytes) {
    return { ok: false, error: formatOverCapRefusal(current, maxBytes) };
  }
  return { ok: true, value: { notebook: current, bytes } };
}
