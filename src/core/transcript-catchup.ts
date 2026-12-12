import { extractTextBlocks } from './helper-content';
import { record } from './helper-values';

export interface CatchupEffects {
  assistant: boolean;
  echoes: string[];
  mood?: { description: string; face: string };
}

/** Fold the omitted prefix without projecting tool results or decoding render rows.
 * Only the last mood is visible; every pending prompt needs its own matching echo. */
export function catchupEffects(rows: readonly unknown[], start: number, end: number, collectEchoes: boolean): CatchupEffects {
  const effects: CatchupEffects = { assistant: false, echoes: [] };
  for (let i = start; i < end; i++) {
    const row = rows[i];
    if (!record(row)) continue;
    if (row.role === 'assistant') effects.assistant = true;
    if (collectEchoes && row.role === 'user') effects.echoes.push(extractTextBlocks(row.content));
    if (!Array.isArray(row.content)) continue;
    for (const block of row.content) {
      if (record(block) && block.type === 'toolCall' && block.name === 'set_mood') {
        const args = record(block.arguments) ? block.arguments : {};
        const description = args.description ?? args.label, face = args.kaomoji || args.face || args.mood;
        effects.mood = { description: typeof description === 'string' ? description : '', face: typeof face === 'string' ? face : '' };
      }
    }
  }
  return effects;
}
