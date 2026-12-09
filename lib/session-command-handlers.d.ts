// Generated from src/core/session-command-handlers.ts; edit that source and run npm run build:core.
import type { RequestHandler } from 'express';
import type { ParsedQs } from 'qs';
import type { LiveSession, liveSessionSupports } from './session-ownership';
import { type MessageHold } from './message-hold';
type CommandHandler = RequestHandler<Record<string, string>, unknown, unknown, ParsedQs, Record<string, unknown>>;
interface SessionCommandPorts {
    getLiveSession(id: string): Promise<LiveSession | null>;
    supports: typeof liveSessionSupports;
    expandRefs(message: unknown, refs: unknown): string;
    hold: MessageHold;
    readSettings(): Record<string, unknown>;
    sessionExists(id: string): boolean;
    /** Resumes a hibernated session and returns it live; null when it was not hibernated. */
    wake(id: string): Promise<LiveSession | null>;
    /** Text input the session (or the peer hold) accepted from the composer. */
    accepted?(id: string, message: unknown): void;
}
/** HTTP admission plus server-originated text input; lifecycle, routine and recovery delivery keep their owners. */
export declare function createSessionCommandHandlers(ports: SessionCommandPorts): {
    prompt: CommandHandler;
    steer: CommandHandler;
    followUp: CommandHandler;
    deliverText(id: string, text: string, inactiveMessage?: string): Promise<string | null>;
};
export {};
