// Generated from src/core/relay-socket.ts; edit that source and run npm run build:core.
/** The bridge socket for a session: short and hashed, as a Unix socket path must be. */
export declare function relaySocketPath(sessionId: string): string;
/**
 * Takes the launch's `PI_DISH_SPAWN_TOKEN` out of this relay's environment and returns it. The relay alone needs it,
 * to publish in its registry claim; nothing it starts (the model or agent CLI, the tools they run, the sessions CLI)
 * inherits it, so none can print or reuse it.
 */
export declare function takeSpawnToken(): string | null;
/** pi-dish's own version, which a relay reports as its wrapper version. */
export declare function relayWrapperVersion(): string;
