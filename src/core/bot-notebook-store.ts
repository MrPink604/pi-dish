import fs = require('node:fs');
import path = require('node:path');
import { BOT_MEMORY_KIND } from './bot-notebook';
import { dishDir } from './dish-store';
import { record } from './helper-values';

/** Read the saved root notebook even if the bot has no running relay. */
export function readBotNotebook(id: string, root = dishDir()): string {
  const file = path.join(root, 'bots', id, 'durable.sqlite');
  if (!fs.statSync(file, { throwIfNoEntry: false })) return '';
  const sqlite = process.getBuiltinModule('node:sqlite');
  if (!sqlite) throw new Error('node:sqlite is not available in this Node build');
  const db = new sqlite.DatabaseSync(file, { readOnly: true });
  try {
    // pi-durable's root conversation has id 1. Bot memory checkpoints every write
    // as a full base, so there are no deltas to apply.
    const row = db.prepare(`
      SELECT revision.content
      FROM documents AS doc JOIN document_revisions AS revision ON revision.document_id = doc.id
      WHERE doc.kind = ? AND doc.scope_kind = 'conversation' AND doc.owner_id = 1
        AND doc.family = 0 AND doc.retired_at IS NULL
      ORDER BY doc.created_at DESC, revision.seq DESC LIMIT 1
    `).get(JSON.stringify(BOT_MEMORY_KIND));
    const value: unknown = typeof row?.content === 'string' ? JSON.parse(row.content) : null;
    return record(value) && typeof value.notebook === 'string' ? value.notebook : '';
  } finally {
    db.close();
  }
}
