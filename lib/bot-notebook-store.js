// Generated from src/core/bot-notebook-store.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.readBotNotebook = readBotNotebook;
const fs = require("node:fs");
const path = require("node:path");
const bot_notebook_1 = require("./bot-notebook");
const dish_store_1 = require("./dish-store");
const helper_values_1 = require("./helper-values");
/** Read the saved root notebook even if the bot has no running relay. */
function readBotNotebook(id, root = (0, dish_store_1.dishDir)()) {
    const file = path.join(root, 'bots', id, 'durable.sqlite');
    if (!fs.statSync(file, { throwIfNoEntry: false }))
        return '';
    const sqlite = process.getBuiltinModule('node:sqlite');
    if (!sqlite)
        throw new Error('node:sqlite is not available in this Node build');
    const db = new sqlite.DatabaseSync(file, { readOnly: true });
    try {
        // pi-durable's root conversation has id 1. Bot memory checkpoints every write
        // as a full base, so there are no deltas to apply. Schema 3 (pi-durable 1.8)
        // stores the kind as plain text; a store its relay has not reopened since
        // still holds the JSON string literal of earlier versions.
        const row = db.prepare(`
      SELECT revision.content
      FROM documents AS doc JOIN document_revisions AS revision ON revision.document_id = doc.id
      WHERE doc.kind IN (?, ?) AND doc.scope_kind = 'conversation' AND doc.owner_id = 1
        AND doc.family = 0 AND doc.retired_at IS NULL
      ORDER BY doc.created_at DESC, revision.seq DESC LIMIT 1
    `).get(bot_notebook_1.BOT_MEMORY_KIND, JSON.stringify(bot_notebook_1.BOT_MEMORY_KIND));
        const value = typeof row?.content === 'string' ? JSON.parse(row.content) : null;
        return (0, helper_values_1.record)(value) && typeof value.notebook === 'string' ? value.notebook : '';
    }
    finally {
        db.close();
    }
}
