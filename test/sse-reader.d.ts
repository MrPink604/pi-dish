// Generated test/tool from test/sse-reader.ts; edit that source and run npm run build:tests.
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
declare function sseReader(url: string): TestSseReader;
export { sseReader };
