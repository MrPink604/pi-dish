/** Minimal SSE client for tests; close() aborts the fetch. */
export interface TestSseEvent {
  event: string | null;
  data: unknown;
}

export interface TestSseReader {
  readonly events: TestSseEvent[];
  /** True once the server ended the response (not after close()). */
  readonly ended: boolean;
  waitFor(pred: (event: TestSseEvent) => boolean, timeout?: number): Promise<TestSseEvent>;
  waitForEnd(timeout?: number): Promise<void>;
  close(): void;
}

function sseReader(url: string): TestSseReader {
  const ctrl = new AbortController();
  const events: TestSseEvent[] = [];
  let ended = false;
  let notify = (): void => {};
  void (async () => {
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.body) throw new Error('SSE response has no body');
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev: TestSseEvent = { event: null, data: null };
          for (const line of chunk.split('\n')) {
            if (line.startsWith('event: ')) ev.event = line.slice(7);
            else if (line.startsWith('data: ')) {
              try { ev.data = JSON.parse(line.slice(6)); } catch {}
            }
          }
          if (ev.event) { events.push(ev); notify(); }
        }
      }
      ended = true;
      notify();
    } catch {} // aborted on close()
  })();
  const until = async (done: () => boolean, timeout: number, what: string): Promise<void> => {
    const deadline = Date.now() + timeout;
    while (!done()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise<void>(resolve => { notify = resolve; setTimeout(resolve, 100); });
    }
  };
  const waitFor = async (pred: (event: TestSseEvent) => boolean, timeout = 5000): Promise<TestSseEvent> => {
    let hit: TestSseEvent | undefined;
    await until(() => !!(hit = events.find(pred)), timeout, 'SSE event');
    return hit!;
  };
  return {
    events,
    get ended() { return ended; },
    waitFor,
    waitForEnd: (timeout = 5000) => until(() => ended, timeout, 'SSE end'),
    close: () => ctrl.abort(),
  };
}

export { sseReader };
