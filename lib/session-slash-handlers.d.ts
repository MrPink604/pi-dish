// Generated from src/core/session-slash-handlers.ts; edit that source and run npm run build:core.
import { type RouteHandler } from './http-boundary';
import tmux = require('./tmux');
import type { LiveSession } from './session-ownership';
export interface SlashCommandPorts {
    getLiveSession(sessionId: string): Promise<LiveSession | null>;
    locatePiPane(sessionId: string): Promise<tmux.PaneTarget | null>;
    /**
     * Starts a pi session on this host, the one a bot's relay makes its model calls from, with the same HOME and agent
     * directory: a sign-in there is the bot's. Resolves to its route id once it registered.
     */
    startSignInSession(): Promise<string>;
}
export declare function createSlashCommandHandler(ports: SlashCommandPorts): {
    command: RouteHandler;
};
