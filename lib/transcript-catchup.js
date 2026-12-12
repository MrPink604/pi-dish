// Generated from src/core/transcript-catchup.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.catchupEffects = catchupEffects;
const helper_content_1 = require("./helper-content");
const helper_values_1 = require("./helper-values");
/** Fold the omitted prefix without projecting tool results or decoding render rows.
 * Only the last mood is visible; every pending prompt needs its own matching echo. */
function catchupEffects(rows, start, end, collectEchoes) {
    const effects = { assistant: false, echoes: [] };
    for (let i = start; i < end; i++) {
        const row = rows[i];
        if (!(0, helper_values_1.record)(row))
            continue;
        if (row.role === 'assistant')
            effects.assistant = true;
        if (collectEchoes && row.role === 'user')
            effects.echoes.push((0, helper_content_1.extractTextBlocks)(row.content));
        if (!Array.isArray(row.content))
            continue;
        for (const block of row.content) {
            if ((0, helper_values_1.record)(block) && block.type === 'toolCall' && block.name === 'set_mood') {
                const args = (0, helper_values_1.record)(block.arguments) ? block.arguments : {};
                const description = args.description ?? args.label, face = args.kaomoji || args.face || args.mood;
                effects.mood = { description: typeof description === 'string' ? description : '', face: typeof face === 'string' ? face : '' };
            }
        }
    }
    return effects;
}
