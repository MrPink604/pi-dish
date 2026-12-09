/**
 * A bot relay's model in tests (`PI_DISH_BOT_MODELS` names this module): pi-ai's faux provider under the bot's own
 * selector. Every request is answered `echo <n>: <last user text>`, where n counts the user messages in its context,
 * followed by `[<k> image(s)]` when that message holds images,
 * so a test sees what the bot's conversation holds. While `hold` exists in `PI_DISH_BOT_FAUX_DIR` an answer waits
 * for it to go, and `holding` says one is waiting: a run a test keeps in progress. pi-dish's idle-rollover draft
 * request is answered as a bot should: `Summary: <line>`, then the notebook between its markers. `Probe a child.`
 * is answered `child token: <state>`: whether a shell the relay's child shell starts finds `PI_DISH_SPAWN_TOKEN`
 * absent, empty or present (never its value). `Fail once.` is refused as an expired sign-in the first time, while
 * `failed-once` does not exist in that directory, and answered as usual after that.
 */
import fs = require('node:fs');
import { execFileSync } from 'node:child_process';
import path = require('node:path');
import { setTimeout as delay } from 'node:timers/promises';
import type { Models } from '@earendil-works/pi-ai' with { 'resolution-mode': 'import' };
import type { TranscriptContext } from '@earendil-works/pi-ai' with { 'resolution-mode': 'import' };

const TOKEN_PROBE = `if [ -z "\${PI_DISH_SPAWN_TOKEN+x}" ]; then echo absent; elif [ -z "$PI_DISH_SPAWN_TOKEN" ]; then echo empty; else echo present; fi`;

function text(message: unknown): string {
  if (!message || typeof message !== 'object') return '';
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') return content;
  return Array.isArray(content)
    ? content.map(part => part && typeof part === 'object' && (part as { type?: unknown }).type === 'text' ? String((part as { text?: unknown }).text ?? '') : '').join('')
    : '';
}

export async function openBotModels(selector: string): Promise<{ models: Models; close(): Promise<void> }> {
  const faux = await import('@earendil-works/pi-ai/providers/faux');
  const { createModels } = await import('@earendil-works/pi-ai/models');
  const slash = selector.indexOf('/');
  const handle = faux.fauxProvider({ provider: selector.slice(0, slash), models: [{ id: selector.slice(slash + 1), contextWindow: 200_000 }] });
  const dir = process.env.PI_DISH_BOT_FAUX_DIR || '';
  const answer = async (context: TranscriptContext) => {
    if (dir && fs.existsSync(path.join(dir, 'hold'))) {
      fs.writeFileSync(path.join(dir, 'holding'), '');
      while (fs.existsSync(path.join(dir, 'hold'))) await delay(50);
      fs.rmSync(path.join(dir, 'holding'), { force: true });
    }
    const last = context.messages.at(-1);
    if (last?.role === 'user' && text(last).startsWith('[pi-dish: this context window is') && text(last).includes('opening a fresh window')) {
      return faux.fauxAssistantMessage('Summary: Rolled over while idle\n<<<NOTEBOOK\nNotes kept over the rollover.\nNOTEBOOK>>>');
    }
    const users = context.messages.filter(message => message.role === 'user');
    const latest = users.at(-1);
    if (text(latest) === 'Probe a child.') {
      // `; :` keeps the outer shell from exec'ing the inner one, so the probe runs in a grandchild of the relay.
      const state = execFileSync('/bin/sh', ['-c', `/bin/sh -c '${TOKEN_PROBE}'; :`], { encoding: 'utf8' }).trim();
      return faux.fauxAssistantMessage(`child token: ${state}`);
    }
    if (text(latest) === 'Fail once.' && dir && !fs.existsSync(path.join(dir, 'failed-once'))) {
      fs.writeFileSync(path.join(dir, 'failed-once'), '');
      return faux.fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'Your authentication token has expired. Please try refreshing it.' });
    }
    const images = Array.isArray(latest?.content) ? latest.content.filter(part => part.type === 'image').length : 0;
    const note = images ? `[${images} image${images === 1 ? '' : 's'}]` : '';
    return faux.fauxAssistantMessage(`echo ${users.length}: ${[text(latest), note].filter(Boolean).join(' ')}`);
  };
  handle.appendResponses(Array.from({ length: 1000 }, () => answer));
  const models = createModels();
  models.setProvider(handle.provider);
  return { models, close: async () => {} };
}
