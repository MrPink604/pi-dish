// Generated from src/core/alert-intake.ts; edit that source and run npm run build:core.
import type { BotRegistry, BotRow } from './bot-registry';
import type { TransportHandler } from './access-handlers';
export declare const ALERTS_TOKEN_FILE = "alerts-token";
export declare const ALERTS_STATE_FILE = "alerts-state.json";
export declare const ALERTS_AUDIT_FILE = "alerts-audit.ndjson";
export declare const ALERTS_MAX_BODY_BYTES: number;
export declare const ALERTS_AUDIT_MAX_BYTES: number;
export declare const MIN_ALERT_TOKEN_LENGTH = 32;
export declare const DEFAULT_PRUNE_TTL_MS: number;
export declare const DEFAULT_RATE_LIMIT_MAX_WAKES = 6;
export declare const DEFAULT_RATE_LIMIT_WINDOW_MS: number;
export declare const DEFAULT_DELIVERY_TIMEOUT_MS = 120000;
export declare const DEFAULT_FALLBACK_BOT = "Fleet";
/** Empty default map: machine/host names belong in private ~/.pi/dish/settings.json, never Git. */
export declare const DEFAULT_ALERT_HOST_MAP: Readonly<Record<string, string>>;
export type AlertStatus = 'firing' | 'resolved';
export interface NormalizedAlert {
    status: AlertStatus;
    fingerprint: string;
    alertname: string;
    host: string | null;
    instance: string | null;
    severity: string | null;
    summary: string | null;
    description: string | null;
    valueString: string | null;
    startsAt: string | null;
    endsAt: string | null;
    generatorURL: string | null;
    dashboardURL: string | null;
    /** Routing label `host` (bounded, sanitized) when explicitly supplied. */
    routingHost: string | null;
    /** Routing label `instance` (bounded, sanitized) when explicitly supplied. */
    routingInstance: string | null;
    /** Bounded extra labels (excluding promoted alertname/host/severity). */
    labels: Record<string, string>;
    /** Bounded extra annotations (excluding promoted summary/description). */
    annotations: Record<string, string>;
}
export interface ParsedWebhook {
    status: AlertStatus | null;
    alerts: NormalizedAlert[];
}
export interface AlertFingerprintState {
    status: AlertStatus;
    notifiedStatus: AlertStatus | null;
    firstSeen: string;
    lastSeen: string;
    lastNotified: string | null;
}
export interface AlertStateStore {
    version: 1;
    fingerprints: Record<string, AlertFingerprintState>;
}
export interface AlertRateLimitConfig {
    maxWakes: number;
    windowMs: number;
}
export interface AlertConfig {
    token: string | null;
    hostMap: Record<string, string>;
    fallbackBot: string;
    rateLimit: AlertRateLimitConfig;
}
export interface AlertDelivery {
    kind: 'alert';
    requestId: string;
    text: string;
    data: Record<string, string | number>;
}
export interface AlertRouteSummary {
    alerts: number;
    transitions: number;
    woken: boolean;
    deferred: boolean;
}
export interface AlertAuditEntry {
    ts: string;
    ip: string;
    status: number;
    counts: {
        received: number;
        firing: number;
        resolved: number;
        transitions: number;
        deduped: number;
    };
    routing: Record<string, AlertRouteSummary>;
    woken: boolean;
    wokenBots: string[];
    deferredBots: string[];
    error?: string;
}
export interface AlertIntakePorts {
    bots(): BotRegistry | null;
    deliverBot(bot: BotRow, delivery: AlertDelivery): Promise<void>;
    readSettings?(): Record<string, unknown>;
    readToken?(): string | null;
    stateFile?(): string;
    auditFile?(): string;
    auditMaxBytes?: number;
    pruneTtlMs?: number;
    deliveryTimeoutMs?: number;
    rateLimitOverride?: Partial<AlertRateLimitConfig>;
    now?(): number;
    log?(line: string): void;
}
export interface AlertIntake {
    middleware: TransportHandler;
    /** Wait for all currently dispatched async deliveries to settle (useful for tests). */
    drain(): Promise<void>;
    /** Flush any due digests immediately (useful for tests with a fake clock). */
    flushDue(): void;
    /** Cancel pending digest timers on server shutdown. */
    stop(): void;
}
interface PendingAlertEntry {
    alert: NormalizedAlert;
    transitionCount: number;
    statuses: AlertStatus[];
}
/**
 * Read the dedicated alert intake token: PI_DISH_ALERTS_TOKEN env var > ~/.pi/dish/alerts-token (0600 file).
 * Settings.json is intentionally NOT a token source because it is written 0644.
 * Tokens shorter than MIN_ALERT_TOKEN_LENGTH (32 chars) are treated as unconfigured.
 */
export declare function readAlertToken(): string | null;
export declare function extractBearerToken(authorization: string | string[] | undefined): string | null;
/** Constant-time SHA-256 digest comparison so differing token lengths never leak. */
export declare function verifyAlertToken(candidate: string | null, expected: string | null): boolean;
export declare function resolveAlertConfig(settings: Record<string, unknown>, tokenOverride?: string | null, rateLimitOverride?: Partial<AlertRateLimitConfig>): AlertConfig;
/** Strip trailing `:port` from an `instance` label (e.g. `host-a:9100` -> `host-a`, `[::1]:9100` -> `::1`). */
export declare function stripInstancePort(raw: string): string;
export declare function computeAlertFingerprint(labels: Readonly<Record<string, string>>, supplied?: string | null): string;
/**
 * Validate and normalize Alertmanager v4 and Grafana 13 webhook JSON payloads.
 * Render caps and sanitization are applied at parse time so queued/pending digest
 * entries remain strictly bounded in memory.
 */
export declare function parseAlertWebhook(body: unknown): {
    ok: true;
    value: ParsedWebhook;
} | {
    ok: false;
    error: string;
};
/**
 * Resolve target active bot for an alert using `host` (or `instance` with `:port`
 * stripped, plus its first DNS label for FQDN instances) -> `hostMap` -> fallback `Fleet`.
 * Paused and retired bots are treated as inactive and fall back to `Fleet`.
 */
export declare function resolveAlertTarget(alert: Pick<NormalizedAlert, 'labels'> & Partial<Pick<NormalizedAlert, 'routingHost' | 'routingInstance'>>, config: Pick<AlertConfig, 'hostMap' | 'fallbackBot'>, bots: readonly BotRow[]): {
    bot: BotRow | null;
    matchedBotName: string;
    fallback: boolean;
};
export interface FormatAlertMessageOptions {
    digest?: boolean;
    overflowCount?: number;
    overflowFiring?: number;
    overflowResolved?: number;
    overflowAlertnames?: readonly string[];
    entries?: readonly PendingAlertEntry[];
}
/**
 * Format one or more alerts for a single bot into a single fenced message.
 * No untrusted string appears outside the dynamically-sized JSON code fence.
 */
export declare function formatAlertMessage(alerts: readonly NormalizedAlert[], options?: FormatAlertMessageOptions): string;
export declare function createAlertIntake(ports: AlertIntakePorts): AlertIntake;
export {};
