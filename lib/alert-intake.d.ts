// Generated from src/core/alert-intake.ts; edit that source and run npm run build:core.
import type { BotRegistry, BotRow } from './bot-registry';
import type { TransportHandler } from './access-handlers';
export declare const ALERTS_TOKEN_FILE = "alerts-token";
export declare const ALERTS_STATE_FILE = "alerts-state.json";
export declare const ALERTS_AUDIT_FILE = "alerts-audit.ndjson";
export declare const ALERTS_MAX_BODY_BYTES: number;
export declare const ALERTS_AUDIT_MAX_BYTES: number;
export declare const DEFAULT_PRUNE_TTL_MS: number;
export declare const DEFAULT_RATE_LIMIT_MAX_WAKES = 6;
export declare const DEFAULT_RATE_LIMIT_WINDOW_MS: number;
export declare const DEFAULT_FALLBACK_BOT = "Fleet";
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
    startsAt: string | null;
    endsAt: string | null;
    generatorURL: string | null;
    dashboardURL: string | null;
    labels: Record<string, string>;
    annotations: Record<string, string>;
}
export interface ParsedWebhook {
    status: AlertStatus | null;
    alerts: NormalizedAlert[];
}
export interface AlertFingerprintState {
    status: AlertStatus;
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
/** Read the dedicated alert intake token: env > ~/.pi/dish/alerts-token > settings.alerts.token. */
export declare function readAlertToken(settings?: Record<string, unknown>): string | null;
export declare function extractBearerToken(authorization: string | string[] | undefined): string | null;
/** Constant-time SHA-256 digest comparison so differing token lengths never leak. */
export declare function verifyAlertToken(candidate: string | null, expected: string | null): boolean;
export declare function resolveAlertConfig(settings: Record<string, unknown>, tokenOverride?: string | null, rateLimitOverride?: Partial<AlertRateLimitConfig>): AlertConfig;
/** Strip trailing `:port` from an `instance` label (e.g. `beelink:9100` -> `beelink`, `[::1]:9100` -> `::1`). */
export declare function stripInstancePort(raw: string): string;
export declare function computeAlertFingerprint(labels: Readonly<Record<string, string>>, supplied?: string | null): string;
/** Validate and normalize Alertmanager v4 and Grafana 13 webhook JSON payloads. */
export declare function parseAlertWebhook(body: unknown): {
    ok: true;
    value: ParsedWebhook;
} | {
    ok: false;
    error: string;
};
/** Resolve target active bot for an alert using `host` (or `instance` without :port) -> `hostMap` -> fallback `Fleet`. */
export declare function resolveAlertTarget(alert: Pick<NormalizedAlert, 'labels'>, config: Pick<AlertConfig, 'hostMap' | 'fallbackBot'>, bots: readonly BotRow[]): {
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
