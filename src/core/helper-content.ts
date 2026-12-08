import type { ImageBlock, VideoBlock } from './helper-types';
import { record } from './helper-values';
import { truncate } from './helper-format';
import { isVideoMimeType, videoMimeForPath } from './helper-media';
import { decodeRouteSessionId, SESSION_UUID_TAIL_RE } from './helper-refs';

function compactToolRef(raw: unknown) {
  if (typeof raw !== 'string') return '';
  const ref = raw.trim();
  if (!ref) return '';
  const slash = ref.indexOf('/');
  const host = slash > 0 ? ref.slice(0, slash + 1) : '';
  const id = slash > 0 ? ref.slice(slash + 1) : ref;
  const decoded = decodeRouteSessionId(id);
  const native = decoded ? decoded.nativeSessionId : id;
  const uuid = SESSION_UUID_TAIL_RE.exec(native);
  if (uuid) return `${host}${uuid[1].slice(0, 8)}`;
  if (native.length > 16) return `${host}${native.slice(0, 12)}…`;
  return `${host}${native}`;
}

function firstArgLine(raw: unknown) {
  if (typeof raw !== 'string') return '';
  return raw.split('\n').map(line => line.trim()).find(Boolean) || '';
}

export function extractTextContent(content: unknown) {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) { const blocks: unknown[] = content; return blocks.map(c => typeof c === 'string' ? c : record(c) && c.type === 'text' && typeof c.text === 'string' ? c.text : '').join('\n'); }
  return '';
}

/** Text blocks only: extractTextContent joins non-text blocks as empty lines, so it can't equal a prompt's echo once an image is attached. */
export function extractTextBlocks(content: unknown) {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const blocks: unknown[] = content;
  return blocks
    .filter(c => typeof c === 'string' || (record(c) && c.type === 'text'))
    .map(c => typeof c === 'string' ? c : record(c) && typeof c.text === 'string' ? c.text : '')
    .join('\n');
}

/** Prime's Python kernel tool wraps shell access in bash('...'): surface that command, else the first code line. */
export function ipythonCodeSummary(code: unknown) {
  if (typeof code !== 'string' || !code) return '';
  const m = /(?:^|[^A-Za-z0-9_])bash\(\s*(['"])((?:\\.|(?!\1).)*)\1/.exec(code);
  const inner = m ? m[2].replace(/\\(['"\\])/g, '$1') : code.split('\n')[0];
  return truncate(inner, 60);
}

export function getToolSummary(toolName: string, args: unknown) {
  if (!record(args)) return '';
  if (toolName === 'Bash' || toolName === 'bash') return typeof args.command === 'string' && args.command ? truncate(args.command.split('\n')[0], 60) : '';
  if (toolName === 'ipython' || toolName === 'python_repl') return ipythonCodeSummary(args.code);
  // OMP eval args lead with language ("py"); prefer the cell title, then the ipython summary.
  if (toolName === 'eval') {
    const title = typeof args.title === 'string' ? args.title.trim() : '';
    if (title) return truncate(title, 60);
    return ipythonCodeSummary(args.code);
  }
  // A bot's code mode script: its first line of code, past comments and the options line.
  if (toolName === 'codemode') {
    const line = typeof args.code === 'string' ? args.code.split('\n').map(text => text.trim()).find(text => text && !text.startsWith('//')) : '';
    return line ? truncate(line, 60) : '';
  }
  if (['Read', 'read', 'Edit', 'edit', 'Write', 'write'].includes(toolName)) return typeof args.path === 'string' ? args.path : '';
  if (toolName === 'invoke_subagent') {
    const role = typeof args.Role === 'string' ? args.Role.trim() : '';
    const typeName = typeof args.TypeName === 'string' ? args.TypeName.trim() : '';
    const label = role && typeName ? `${role} (${typeName})` : (role || typeName);
    if (label) return truncate(label, 60);
  }
  if (toolName === 'manage_subagents' && typeof args.Action === 'string') return truncate(args.Action, 40);
  if (toolName === 'define_subagent' && typeof args.Name === 'string') return truncate(args.Name, 50);
  if (toolName === 'send_message') {
    const to = typeof args.Recipient === 'string' ? args.Recipient.slice(0, 8) : '';
    const msg = typeof args.Message === 'string' ? args.Message.split('\n')[0].trim() : '';
    if (to || msg) return truncate(to && msg ? `→ ${to}: ${msg}` : (msg || `→ ${to}`), 60);
  }
  if (toolName === 'manage_task') {
    const action = typeof args.Action === 'string' ? args.Action : '';
    const rawId = typeof args.TaskId === 'string' ? args.TaskId : '';
    const shortId = rawId.includes('/') ? rawId.slice(rawId.lastIndexOf('/') + 1) : rawId;
    if (action || shortId) return truncate([action, shortId].filter(Boolean).join(' '), 50);
  }
  if (toolName === 'schedule') {
    const when = typeof args.CronExpression === 'string' && args.CronExpression
      ? args.CronExpression
      : (typeof args.DurationSeconds === 'number' ? `${args.DurationSeconds}s` : '');
    const prompt = typeof args.Prompt === 'string' ? args.Prompt.split('\n')[0].trim() : '';
    if (when || prompt) return truncate([when, prompt].filter(Boolean).join(': '), 60);
    // Bot schedule tool uses lowercase action/name/cron.
    const action = typeof args.action === 'string' ? args.action : '';
    const name = typeof args.name === 'string' ? args.name : '';
    const cron = typeof args.cron === 'string' ? args.cron : '';
    if (action || name) {
      const head = [action, name].filter(Boolean).join(' ');
      return truncate(cron ? `${head} (${cron})` : head, 60);
    }
  }
  if (toolName === 'spawn_worker') {
    const name = typeof args.name === 'string' ? args.name.trim() : '';
    const host = typeof args.host === 'string' && args.host.trim() ? args.host.trim() : '';
    const harness = typeof args.harness === 'string' && args.harness.trim() && args.harness !== 'pi' ? args.harness.trim() : '';
    const where = [harness, host].filter(Boolean).join(' · ');
    if (name) return truncate(where ? `${name} (${where})` : name, 60);
    if (where) return truncate(where, 60);
  }
  if (toolName === 'sessions') {
    const action = typeof args.action === 'string' ? args.action : '';
    const ref = compactToolRef(args.ref);
    const host = typeof args.host === 'string' && args.host.trim() ? args.host.trim() : '';
    if (action === 'send') {
      const body = firstArgLine(args.message);
      return truncate([`send ${ref || ''}`.trim(), body].filter(Boolean).join(': '), 60);
    }
    if (action === 'search') {
      const q = typeof args.query === 'string' ? args.query.trim() : '';
      return truncate(`search ${q ? `"${q}"` : ''}${host ? ` (${host})` : ''}`.trim(), 60);
    }
    if (action === 'read' || action === 'close' || action === 'wait') {
      return truncate([action, ref].filter(Boolean).join(' '), 60);
    }
    if (action) return truncate(host ? `${action} (${host})` : action, 60);
  }
  if (toolName === 'kb_search' && typeof args.query === 'string') return truncate(`"${args.query.trim()}"`, 60);
  if (toolName === 'kb_read') return truncate(typeof args.page === 'string' && args.page.trim() ? args.page.trim() : 'index', 60);
  if (toolName === 'kb_write') {
    const mode = typeof args.mode === 'string' && args.mode ? args.mode : 'append';
    const page = typeof args.page === 'string' ? args.page.trim() : '';
    if (page) return truncate(`${mode} ${page}`, 60);
  }
  if (toolName === 'context_notes') {
    const action = typeof args.action === 'string' ? args.action : '';
    if (action === 'write' && typeof args.text === 'string') {
      return truncate(`write (${args.text.length.toLocaleString()} chars)`, 60);
    }
    if (action) return truncate(action, 40);
  }
  if (toolName === 'bot_update') {
    const target = typeof args.bot === 'string' && args.bot.trim() ? `${args.bot.trim()}: ` : '';
    const fields = Object.keys(args).filter(k => k !== 'bot' && args[k] !== undefined);
    if (fields.length) return truncate(`${target}${fields.join(', ')}`, 60);
    if (target) return truncate(target.slice(0, -2), 60);
  }
  if (toolName === 'bot_create') {
    const name = typeof args.name === 'string' ? args.name.trim() : '';
    const extras = [args.fresh === true ? 'fresh' : '', typeof args.model === 'string' ? args.model : ''].filter(Boolean).join(' · ');
    if (name) return truncate(extras ? `${name} (${extras})` : name, 60);
  }
  if (toolName === 'bots') {
    const action = typeof args.action === 'string' ? args.action : '';
    const bot = typeof args.bot === 'string' ? args.bot.trim() : '';
    if (action || bot) return truncate([action, bot].filter(Boolean).join(' '), 60);
  }
  if (toolName === 'room_post') {
    const to = Array.isArray(args.to) ? args.to.filter((item): item is string => typeof item === 'string' && !!item).join(', ') : '';
    const msg = firstArgLine(args.message);
    if (to || msg) return truncate(to && msg ? `→ ${to}: ${msg}` : (to ? `→ ${to}` : msg), 60);
  }
  if (toolName === 'room_read') {
    return typeof args.limit === 'number' ? `last ${args.limit}` : 'recent';
  }
  if (toolName === 'ask_bot') {
    const bot = typeof args.bot === 'string' ? args.bot.trim() : '';
    const q = firstArgLine(args.question);
    if (bot || q) return truncate(bot && q ? `→ ${bot}: ${q}` : (bot ? `→ ${bot}` : q), 60);
  }
  if (toolName === 'history') {
    const action = typeof args.action === 'string' ? args.action : '';
    const extra = typeof args.window === 'number' ? `#${args.window}` : (typeof args.query === 'string' && args.query ? `"${args.query}"` : '');
    if (action || extra) return truncate([action, extra].filter(Boolean).join(' '), 60);
  }
  if (toolName === 'new_context' && typeof args.summary === 'string') return truncate(args.summary.trim(), 60);
  if (toolName === 'run_workflow') {
    const desc = typeof args.Description === 'string' && args.Description.trim()
      ? args.Description.trim()
      : (typeof args.ScriptPath === 'string' ? args.ScriptPath : '');
    if (desc) return truncate(desc, 60);
  }
  if (toolName === 'swarm') {
    const action = typeof args.action === 'string' ? args.action : '';
    const name = typeof args.name === 'string' ? args.name : '';
    if (action === 'add' && name) {
      const count = Array.isArray(args.tasks) ? ` (${args.tasks.length})` : (typeof args.n === 'number' && args.n > 1 ? ` ×${args.n}` : '');
      return truncate(`add @${name}${count}`, 60);
    }
    if (action === 'title' && typeof args.title === 'string') return truncate(`title "${args.title}"`, 60);
    if (action === 'kill' && name) return truncate(`kill @${name}`, 60);
    if (action === 'model') {
      const target = name ? `@${name}` : '@coordinator';
      const model = typeof args.model === 'string' ? ` → ${args.model}` : '';
      return truncate(`model ${target}${model}`, 60);
    }
    if (action) return truncate(action, 40);
  }
  if (toolName === 'post_message' && typeof args.text === 'string') {
    const ch = typeof args.channel === 'string' && args.channel ? `#${args.channel} ` : '';
    return truncate(`${ch}${args.text.split('\n')[0].trim()}`, 60);
  }
  if (toolName === 'read_board') {
    if (args.status === true) return 'status';
    const ch = typeof args.channel === 'string' && args.channel ? `#${args.channel} ` : '';
    return typeof args.since === 'number' ? `${ch}since #${args.since}` : (ch ? ch.trim() : 'all');
  }
  if (toolName === 'swarm_wait') {
    const since = typeof args.since === 'number' ? `since #${args.since}` : '';
    const all = args.mentions_only === false ? ' (all)' : '';
    return truncate(`wait ${since}${all}`.trim(), 50);
  }
  if (toolName === 'search_web' && typeof args.query === 'string') return truncate(args.query, 60);
  const keys = Object.keys(args);
  if (keys.length) {
    const first = args[keys[0]];
    if (typeof first === 'string' || typeof first === 'number' || typeof first === 'boolean') return truncate(String(first), 40);
    return truncate(keys.join(', '), 40);
  }
  return '';
}

/**
 * Unwrap Prime's `BashResult(exit_code=0, output='...', duration=0.017)` repr to
 * its output. Null for anything else, including a partial streaming prefix.
 * Linear time (the server classifies with it on the request path): the quoted
 * output is any run without line terminators whose quote characters are each
 * escaped, ending at the latest quote the closing tail accepts — the language
 * and capture of `output=(['"])((?:\\.|(?!\2).)*)\2`, without its backtracking.
 */
export function parseIpythonResult(text: unknown) {
  if (typeof text !== 'string') return null;
  const head = /^BashResult\(exit_code=(-?\d+), output=(['"])/.exec(text);
  if (!head) return null;
  const body = text.trimEnd(), start = head[0].length, quote = head[2];
  if (body[body.length - 1] !== ')') return null;
  const tail = /, duration=([0-9.eE+-]+)\)$/.exec(body);
  // The longer body wins, as the greedy regex's did: the bare `)` close first.
  const closes: [number, string | null][] = [[body.length - 2, null]];
  if (tail) closes.push([tail.index - 1, tail[1]]);
  for (const [close, duration] of closes) {
    if (close < start || body[close] !== quote) continue;
    let valid = true;
    for (let i = start; i < close && valid; i++) {
      const c = body[i];
      valid = c !== '\n' && c !== '\r' && c !== '\u2028' && c !== '\u2029' && (c !== quote || body[i - 1] === '\\');
    }
    if (valid) return { exitCode: Number(head[1]), output: pythonReprUnescape(body.slice(start, close)), durationMs: duration != null ? Math.round(Number(duration) * 1000) : null };
  }
  return null;
}

/** The object or array formatJsonToolOutput pretty-prints, else null; the server shares it so it never caps output the browser would format. */
export function parseJsonToolOutput(content: string): object | null {
  const trimmed = content.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return typeof parsed === 'object' && parsed !== null ? parsed : null;
  } catch { return null; }
}

export function pythonReprUnescape(text: string) {
  return text.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|[\s\S])/g, (_all, seq) => {
    if (seq[0] === 'x') return String.fromCharCode(parseInt(seq.slice(1), 16));
    if (seq[0] === 'u') return String.fromCharCode(parseInt(seq.slice(1), 16));
    const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', '0': '\0', '\n': '' };
    return Object.hasOwn(map, seq) ? map[seq] : seq;
  });
}

/** Drives `.message.no-text` (focus mode, tool grouping); shared by static and streaming renderers. */
export function messageHasVisibleText(msg: unknown) {
  if (!record(msg)) return false;
  if (msg.errorMessage) return true;
  if (typeof msg.content === 'string') return !!msg.content;
  return Array.isArray(msg.content) && msg.content.some((b: unknown) => record(b) && (
    (b.type === 'text' && typeof b.text === 'string' && !!b.text)
    || (b.type === 'image' && ((typeof b.url === 'string' && !!b.url) || (typeof b.data === 'string' && !!b.data)))
    || ((b.type === 'video' || ((b.type === 'file' || b.type === 'attachment') && (isVideoMimeType(b.mimeType) || videoMimeForPath(b.path || b.url) !== null)))
      && ((typeof b.url === 'string' && !!b.url) || (typeof b.data === 'string' && !!b.data) || (typeof b.path === 'string' && !!b.path)))
  ));
}

export function getToolOutputText(partialResult: unknown) {
  if (!record(partialResult) || !Array.isArray(partialResult.content)) return '';
  const blocks: unknown[] = partialResult.content;
  return blocks
    .filter((c): c is Record<string, unknown> => record(c) && c.type === 'text')
    .map(c => typeof c.text === 'string' ? c.text : '')
    .join('');
}

/** Live events carry `{ data, mimeType }`; history pages project bytes to `{ url, mimeType }`. mimeType defaults to image/png. */
export function extractImageBlocks(content: unknown) {
  if (!Array.isArray(content)) return [];
  const out: ImageBlock[] = [];
  const blocks: unknown[] = content;
  for (const block of blocks) {
    if (!record(block) || block.type !== 'image') continue;
    const mimeType = typeof block.mimeType === 'string' && block.mimeType ? block.mimeType : 'image/png';
    if (typeof block.url === 'string' && block.url) out.push({ url: block.url, mimeType });
    else if (typeof block.data === 'string' && block.data) out.push({ data: block.data, mimeType });
  }
  return out;
}

/** Extract explicit video blocks or video-typed file/attachment blocks from message content. */
export function extractVideoBlocks(content: unknown) {
  if (!Array.isArray(content)) return [];
  const out: VideoBlock[] = [];
  const blocks: unknown[] = content;
  for (const block of blocks) {
    if (!record(block)) continue;
    const url = typeof block.url === 'string' && block.url ? block.url : undefined;
    const data = typeof block.data === 'string' && block.data ? block.data : undefined;
    const filePath = typeof block.path === 'string' && block.path ? block.path : undefined;
    const name = typeof block.name === 'string' && block.name ? block.name : undefined;
    const rawMime = isVideoMimeType(block.mimeType) ? block.mimeType.trim().toLowerCase() : null;
    const inferredMime = videoMimeForPath(filePath || url || name);
    const isVideoBlock = block.type === 'video'
      || ((block.type === 'file' || block.type === 'attachment') && (rawMime !== null || inferredMime !== null));
    if (!isVideoBlock) continue;
    const mimeType = rawMime || inferredMime || 'video/mp4';
    if (url) out.push({ url, mimeType, ...(filePath ? { path: filePath } : {}), ...(name ? { name } : {}) });
    else if (filePath) out.push({ path: filePath, mimeType, ...(name ? { name } : {}) });
    else if (data) out.push({ data, mimeType, ...(name ? { name } : {}) });
  }
  return out;
}
