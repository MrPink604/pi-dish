// Generated from src/core/host-health.ts; edit that source and run npm run build:core.
import os = require('os');
export interface HostHealthCpu {
    readonly cores: number;
    readonly model: string | null;
    /** Busy share 0..1 over `windowMs`; null when no window could be measured. */
    readonly utilization: number | null;
    readonly windowMs: number | null;
    /** 1/5/15-minute load averages; null where the platform reports none. */
    readonly load: readonly [number, number, number] | null;
}
export interface HostHealthBytes {
    readonly totalBytes: number;
    readonly availableBytes: number;
}
export interface HostHealthDisk extends HostHealthBytes {
    readonly path: string;
    readonly fsType: string | null;
}
export type HostActivityReason = 'gamescope' | 'steam-game' | 'gpu-process';
export interface HostHealthGpu {
    readonly name: string | null;
    /** Busy share 0..1; null when utilization could not be read. */
    readonly utilization: number | null;
    readonly memory: HostHealthBytes | null;
    readonly temperatureC: number | null;
    /** Instantaneous board power draw in watts, when reported. */
    readonly powerWatts?: number | null;
}
export interface HostHealthActivity {
    /** True when at least one local activity signal (idle time, lock state, or game/fullscreen check) succeeded. */
    readonly known: boolean;
    /** Seconds since last local graphical user input, when measurable. */
    readonly idleSeconds?: number;
    /** True when the active local graphical session is locked (logind LockedHint). */
    readonly locked?: boolean;
    /** True when a game, gamescope, or non-allowlisted GPU graphics app is running. */
    readonly fullscreenOrGame?: boolean;
    /** Short privacy-safe category explaining fullscreenOrGame (never window titles or command lines). */
    readonly reason?: HostActivityReason;
}
export interface HostHealth {
    readonly sampledAt: string;
    readonly uptimeSec: number;
    readonly platform: string;
    readonly arch: string;
    readonly cpu: HostHealthCpu;
    readonly memory: HostHealthBytes;
    readonly disk: (HostHealthBytes & {
        readonly path: string;
    }) | null;
    readonly disks: readonly HostHealthDisk[];
    readonly gpus: readonly HostHealthGpu[];
    readonly activity?: HostHealthActivity;
    /** Derived hint: true when fullscreenOrGame is true or idleSeconds < 300 (5 min); omitted when unknown. */
    readonly ownerBusy?: boolean;
}
export interface LoginctlSessionInfo {
    readonly graphical: boolean;
    readonly active: boolean;
    readonly idleHint: boolean;
    readonly idleSeconds: number | null;
    readonly locked: boolean;
}
export interface NvidiaGpuProcess {
    readonly type: string;
    readonly name: string;
    readonly usedMiB: number | null;
}
export interface WaylandIdleMonitor {
    read(): number | null;
    close(): void;
}
export interface MountEntry {
    readonly source: string;
    readonly mount: string;
    readonly fsType: string | null;
}
export interface HostHealthDeps {
    cpus(): os.CpuInfo[];
    loadavg(): number[];
    totalmem(): number;
    freemem(): number;
    uptime(): number;
    readMeminfo(): string | null;
    readMounts?(): string | null;
    readDrmGpus?(): readonly HostHealthGpu[];
    execCommand?(file: string, args: readonly string[], timeoutMs: number): Promise<string | null>;
    createWaylandIdleMonitor?(): WaylandIdleMonitor | null;
    hasUserDbus?(): boolean;
    hasX11Display?(): boolean;
    /** Overall deadline for a single sample() call (default 5000 ms; override for tests). */
    sampleTimeoutMs?: number;
    statfs(path: string): {
        bsize: number;
        blocks: number;
        bavail: number;
    } | null;
    homedir(): string;
    platform: string;
    arch: string;
    now(): number;
    sleep(ms: number): Promise<void>;
}
/** Threshold for ownerBusy: local input within the last 5 minutes counts as busy. */
export declare const OWNER_BUSY_IDLE_SECONDS = 300;
/** Parse Linux `/proc/mounts` into deduplicated local partition mounts. */
export declare function parseProcMounts(text: string | null): MountEntry[];
/** Parse macOS `df -kPl` into deduplicated local disk mounts. */
export declare function parseMacOsDf(text: string | null): MountEntry[];
/** Parse `nvidia-smi --query-gpu=... --format=csv,noheader,nounits` output (6 or 7 fields). */
export declare function parseNvidiaSmi(text: string | null): HostHealthGpu[];
/** Parse `ioreg -r -d 1 -w 0 -c IOAccelerator` output on macOS. */
export declare function parseMacOsGpus(text: string | null): HostHealthGpu[];
/** Read non-NVIDIA Linux GPUs exposing busy% or VRAM via `/sys/class/drm`. */
export declare function readLinuxDrmGpus(drmDir?: string): HostHealthGpu[];
/** Parse `loginctl show-session` key=value output for a local graphical session. */
export declare function parseLoginctlSession(text: string | null, nowMs: number): LoginctlSessionInfo | null;
/** Parse idle milliseconds from `busctl --user call ...` (`t 42000` / `u 42000`) or `xprintidle` (`42000`). */
export declare function parseIdleMillisToSeconds(text: string | null): number | null;
/** Parse `nvidia-smi -q -d PIDS` output into GPU process entries. */
export declare function parseNvidiaSmiPids(text: string | null): NvidiaGpuProcess[];
/**
 * Privacy-minimal fullscreen/game heuristic from `ps -eo args=` and
 * `nvidia-smi -q -d PIDS`. Returns only a short category, never titles or cmdlines.
 */
export declare function detectFullscreenOrGame(psOutput: string | null, nvidiaPidsOutput: string | null): {
    readonly fullscreenOrGame: boolean;
    readonly reason?: HostActivityReason;
    readonly checked: boolean;
};
/** Derived busy hint: true when fullscreenOrGame; false when locked (and no game); else idleSeconds < 5 min; undefined when unknown. */
export declare function deriveOwnerBusy(activity: HostHealthActivity): boolean | undefined;
/**
 * Passive Wayland `ext_idle_notifier_v1` client (pure Unix socket, `unref()`'d).
 * Tracks local keyboard/mouse input idle duration on KDE Plasma 6 Wayland and
 * other modern Wayland compositors without polling or spawning subprocesses.
 */
export declare function createWaylandIdleMonitor(resolveSocketPath?: () => string | null, now?: () => number, idleTimeoutMs?: number): WaylandIdleMonitor;
export declare const defaultHostHealthDeps: HostHealthDeps;
/** `MemAvailable` in bytes from /proc/meminfo text, or null when absent. */
export declare function parseMemAvailable(text: string | null): number | null;
export declare function createHostHealth(deps?: HostHealthDeps): {
    read: () => Promise<HostHealth>;
    close: () => void;
};
