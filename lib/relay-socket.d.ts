// Generated from src/core/relay-socket.ts; edit that source and run npm run build:core.
/** The bridge socket for a session: short and hashed, as a Unix socket path must be. */
export declare function relaySocketPath(sessionId: string): string;
/**
 * Takes the launch's `PI_DISH_SPAWN_TOKEN` out of this relay's environment and returns it. The relay alone needs it,
 * to publish in its registry claim; it is not inherited by relay children (the model or agent CLI, the tools they
 * run, the sessions CLI). A hidden launch's tmux session environment still holds it for later panes there.
 */
export declare function takeSpawnToken(): string | null;
/** pi-dish's own version, which a relay reports as its wrapper version. */
export declare function relayWrapperVersion(): string;
