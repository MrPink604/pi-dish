export interface ComposerNoteAction { label: string; run(): void }
export function createComposerNotes(document: Document) {
  let disposed = false, events = new AbortController(), shown = 0, current = 0;
  /** Hides the note; given the id `show` returned, only while that note is still the one shown. */
  function hide(id?: number) {
    if (id !== undefined && id !== current) return;
    current = 0; events.abort(); const element = document.getElementById('composerNote'); if (element) { element.style.display = 'none'; element.textContent = ''; }
  }
  /**
   * Shows `text` in place of any note, and returns its id (0 when nothing was shown). A note with actions is a
   * question: its buttons are the only way out, and each one hides it before running.
   */
  function show(text: string, actions: readonly ComposerNoteAction[] = []): number {
    if (disposed) return 0; const element = document.getElementById('composerNote'); if (!element) return 0;
    hide(); events = new AbortController(); const owned = events;
    const message = document.createElement('span'); message.className = 'composer-note-text'; message.textContent = text;
    element.append(message);
    const id = ++shown;
    for (const action of actions) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'composer-note-action'; button.textContent = action.label;
      button.addEventListener('click', () => { if (owned.signal.aborted || current !== id) return; hide(); action.run(); }, { signal: owned.signal });
      element.append(button);
    }
    if (!actions.length) {
      const dismiss = document.createElement('button'); dismiss.type = 'button'; dismiss.className = 'composer-note-dismiss'; dismiss.title = 'Dismiss'; dismiss.textContent = '✕';
      dismiss.addEventListener('click', () => { if (!owned.signal.aborted && element.contains(dismiss)) hide(); }, { signal: owned.signal });
      element.append(dismiss);
    }
    element.style.display = '';
    current = id;
    return current;
  }
  return { show, hide, shown: (id: number) => id !== 0 && id === current, dispose() { hide(); disposed = true; } };
}
