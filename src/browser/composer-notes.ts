export function createComposerNotes(document: Document) {
  let disposed = false, events = new AbortController(), shown = 0, current = 0;
  /** Hides the note; given the id `show` returned, only while that note is still the one shown. */
  function hide(id?: number) {
    if (id !== undefined && id !== current) return;
    current = 0; events.abort(); const element = document.getElementById('composerNote'); if (element) { element.style.display = 'none'; element.textContent = ''; }
  }
  /** Shows `text` in place of any note, and returns its id (0 when nothing was shown). */
  function show(text: string): number {
    if (disposed) return 0; const element = document.getElementById('composerNote'); if (!element) return 0;
    hide(); events = new AbortController(); const owned = events;
    const message = document.createElement('span'); message.className = 'composer-note-text'; message.textContent = text;
    const dismiss = document.createElement('button'); dismiss.type = 'button'; dismiss.className = 'composer-note-dismiss'; dismiss.title = 'Dismiss'; dismiss.textContent = '✕';
    dismiss.addEventListener('click', () => { if (!owned.signal.aborted && element.contains(dismiss)) hide(); }, { signal: owned.signal });
    element.append(message, dismiss); element.style.display = '';
    current = ++shown;
    return current;
  }
  return { show, hide, dispose() { hide(); disposed = true; } };
}
