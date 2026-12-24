import { record } from '../core/helper-values';
import type { SelectionOwner, SessionState } from './session-state';

export interface ComposerPrediction {
  /** Takes a `prompt_prediction` event of `owner`'s stream. */
  offer(value: unknown, owner: SelectionOwner): void;
  /** Puts the shown prediction in the composer for editing; false when none is shown. */
  accept(): boolean;
  /** The stream that could retract the prediction is gone; the next one replays it if it still stands. */
  reset(): void;
  /** The user sent something: this turn's prediction is spent, also when a reconnect replays it. */
  sent(): void;
  /** Matches the row to the composer and selection as they are now; true while the prediction is on offer. */
  sync(): boolean;
}

/**
 * The harness's predicted next prompt, offered above an empty composer for the latest finished turn. It is model
 * output: rendered as text only, put in the composer only by the user's tap or → key, and never sent from here.
 */
export function createComposerPrediction(options: {
  document: Document; sessionState: SessionState;
  /** A turn or compaction is running: the prediction's turn is no longer the latest. */
  busy: () => boolean;
  /** Something other than text (an attachment, a side chat) holds the composer. */
  occupied: () => boolean;
  pinned: (container: HTMLElement) => boolean; scroll: (container: HTMLElement) => void;
}): ComposerPrediction {
  const { document, sessionState } = options;
  let current: { owner: SelectionOwner; id: string; text: string } | null = null, lastId = '', sentId = '', announcedId = '';
  document.getElementById('composerPrediction')?.addEventListener('click', () => { accept(); });

  function sync() {
    if (current && (options.busy() || !sessionState.ownsSelection(current.owner))) current = null;
    const row = document.getElementById('composerPrediction'), input = document.getElementById('promptInput') as HTMLTextAreaElement | null;
    // An older cached page has no row.
    if (!row || !input) return false;
    const text = current && !input.value && !options.occupied() ? current.text : '';
    if ((row.style.display === 'none') !== !text || (text && row.lastElementChild?.textContent !== text)) {
      // The row takes its height from the transcript, which stays at its end if it was there.
      const messages = document.getElementById('messages'), pinned = !!messages && options.pinned(messages);
      const label = document.createElement('span'), body = document.createElement('span');
      label.className = 'composer-prediction-label'; label.textContent = 'Suggested';
      body.className = 'composer-prediction-text'; body.textContent = text;
      row.replaceChildren(label, body);
      row.style.display = text ? '' : 'none';
      const status = document.getElementById('composerPredictionStatus');
      if (status) status.textContent = text && lastId !== announcedId ? 'Suggested prompt available. Press Right Arrow in the empty message box to insert it.' : '';
      if (text) announcedId = lastId;
      if (messages && pinned) options.scroll(messages);
    }
    return !!text;
  }
  function offer(value: unknown, owner: SelectionOwner) {
    if (!record(value) || typeof value.id !== 'string' || typeof value.text !== 'string') return;
    // The transcript still ends with a prediction just answered until the next turn starts.
    if (!value.text || value.text.length > 500 || value.id === sentId || options.busy() || !sessionState.ownsSelection(owner)) return;
    current = { owner, id: value.id, text: value.text };
    lastId = value.id;
    sync();
  }
  function accept() {
    if (!sync() || !current) return false;
    const input = document.getElementById('promptInput') as HTMLTextAreaElement;
    input.value = current.text;
    input.setSelectionRange(input.value.length, input.value.length);
    input.focus();
    // The composer's own input path: autosize, draft, autocomplete.
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  function reset() { current = null; sync(); }
  function sent() { sentId = lastId; reset(); }
  return { offer, accept, reset, sent, sync };
}
