// Generated from src/core/session-slash-handlers.ts; edit that source and run npm run build:core.
import { type RouteHandler } from './http-boundary';
import tmux = require('./tmux');
import type { LiveSession } from './session-ownership';
/** Where a bot relay's pi reads its sign-in: its HOME and pi agent directory (`auth.json` lives in the latter). */
export interface SignInProfile {
    name: string;
    home: string;
    agentDir: string;
}
export interface SlashCommandPorts {
    getLiveSession(sessionId: string): Promise<LiveSession | null>;
    locatePiPane(sessionId: string): Promise<tmux.PaneTarget | null>;
    /**
     * Starts a pi session on this host with exactly the given HOME and agent directory, so a sign-in there lands in the
     * credentials the bot's relay reads. Resolves to its route id once it registered.
     */
    startSignInSession(profile: SignInProfile): Promise<string>;
}
export declare const SIGN_IN_SESSION_NAME = "Sign in for bots";
export declare function createSlashCommandHandler(ports: SlashCommandPorts): {
    command: RouteHandler;
};
