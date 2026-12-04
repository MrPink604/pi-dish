/**
 * Coarse host capacity for the fleet view: one snapshot read on demand and
 * shared briefly across callers. CPU utilization is the busy share since the
 * previous snapshot (a first read takes its own short window). Memory prefers
 * Linux `MemAvailable` because `os.freemem()` counts reclaimable page cache as
 * used. `disk` describes the home filesystem for backward compatibility, while
 * `disks` enumerates mounted local partitions and `gpus` reads GPU utilization
 * and VRAM when available.
 */
import childProcess = require('child_process');
import fs = require('fs');
import net = require('net');
import os = require('os');
import path = require('path');

export interface HostHealthCpu {
  readonly cores: number;
  readonly model: string | null;
  /** Busy share 0..1 over `windowMs`; null when no window could be measured. */
  readonly utilization: number | null;
  readonly windowMs: number | null;
  /** 1/5/15-minute load averages; null where the platform reports none. */
  readonly load: readonly [number, number, number] | null;
}
export interface HostHealthBytes { readonly totalBytes: number; readonly availableBytes: number }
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
  readonly disk: (HostHealthBytes & { readonly path: string }) | null;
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

interface CpuTimes { readonly at: number; readonly busy: number; readonly total: number }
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
  statfs(path: string): { bsize: number; blocks: number; bavail: number } | null;
  homedir(): string;
  platform: string;
  arch: string;
  now(): number;
  sleep(ms: number): Promise<void>;
}

const FIRST_WINDOW_MS = 250;
const MIN_WINDOW_MS = 1000;
const MAX_WINDOW_MS = 5 * 60_000;
const SHARE_MS = 2000;
const CMD_TIMEOUT_MS = 2000;
const PROBE_TIMEOUT_MS = 1500;
const SAMPLE_DEADLINE_MS = 5000;
const MIB = 1024 * 1024;
/** Threshold for ownerBusy: local input within the last 5 minutes counts as busy. */
export const OWNER_BUSY_IDLE_SECONDS = 300;
const WAYLAND_IDLE_TIMEOUT_MS = 2000;
const WAYLAND_RECONNECT_MS = 10_000;
const WAYLAND_UNSUPPORTED_RETRY_MS = 5 * 60_000;
// Wayland frame sizes are uint16 (<= 65535); allow any legal partial frame up to 65535 B
// after draining complete frames so valid bursts >64 KiB and large partial frames both pass.
const WAYLAND_MAX_REMAINDER_BYTES = 65535;
const GPU_PROCESS_MIN_VRAM_MIB = 512;

const LOCAL_FS_TYPES = new Set([
  'ext2', 'ext3', 'ext4',
  'xfs', 'btrfs', 'zfs', 'bcachefs', 'f2fs',
  'vfat', 'fat32', 'msdos', 'exfat',
  'ntfs', 'ntfs3', 'fuseblk',
  'jfs', 'reiserfs', 'nilfs2', 'ufs',
  'virtiofs', 'drvfs', 'fuse.mergerfs',
]);

const DRM_VENDORS: Readonly<Record<string, string>> = {
  '0x1002': 'AMD GPU',
  '0x8086': 'Intel GPU',
  '0x10de': 'NVIDIA GPU',
};

const NVIDIA_SMI_ARGS = [
  '--query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw',
  '--format=csv,noheader,nounits',
] as const;

const GPU_PROCESS_ALLOWLIST = new Set([
  // Compositors, display servers, desktop shells, portals and greeters
  'xorg', 'xwayland', 'kwin_wayland', 'kwin_x11', 'plasmashell', 'krunner',
  'kded5', 'kded6', 'ksmserver', 'kscreenlocker_greet', 'ksplashqml',
  'systemsettings', 'dolphin', 'gnome-shell', 'mutter', 'gjs', 'sway',
  'hyprland', 'niri', 'wayfire', 'labwc', 'weston', 'river', 'cage',
  'picom', 'compton', 'xfwm4', 'xfdesktop', 'cinnamon', 'marco', 'openbox',
  'i3', 'bspwm', 'awesome', 'dwm', 'waybar', 'polybar', 'rofi', 'wofi',
  'dunst', 'mako', 'sddm-greeter', 'sddm-greeter-qt6', 'gdm', 'lightdm',
  'xdg-desktop-portal', 'xdg-desktop-portal-kde', 'xdg-desktop-portal-gtk',
  'xdg-desktop-portal-gnome', 'xdg-desktop-portal-hyprland', 'xdg-desktop-portal-wlr',
  // Browsers and web engines
  'chrome', 'google-chrome', 'chromium', 'chromium-browser', 'firefox',
  'firefox-bin', 'firefox-esr', 'librewolf', 'waterfox', 'zen', 'zen-bin',
  'brave', 'brave-browser', 'vivaldi-bin', 'vivaldi', 'opera', 'msedge',
  'epiphany', 'webkitwebprocess', 'webkitnetworkprocess', 'qtwebengineprocess', 'wpewebprocess',
  // Terminals, editors, Electron/chat desktop apps, Steam client UI, remote viewers
  'ghostty', 'alacritty', 'kitty', 'wezterm', 'wezterm-gui', 'foot', 'konsole',
  'gnome-terminal', 'gnome-terminal-server', 'xfce4-terminal', 'terminator',
  'tilix', 'xterm', 'urxvt', 'st', 'rio', 'warp-terminal', 'code', 'code-insiders',
  'codium', 'cursor', 'zed', 'zed-editor', 'sublime_text', 'discord', 'slack',
  'telegram-desktop', 'signal-desktop', 'element-desktop', 'obsidian', 'spotify',
  'claude-desktop', 'codex', 'electron', 'steam', 'steamwebhelper',
  'workspacesclient', 'remmina', 'rustdesk', 'moonlight', 'parsec',
  // Wine/Proton background OS helpers (not games)
  'explorer.exe', 'services.exe', 'winedevice.exe', 'plugplay.exe', 'svchost.exe',
  'lsass.exe', 'rpcss.exe', 'conhost.exe', 'tabtip.exe', 'winecfg.exe',
  'rundll32.exe', 'msiexec.exe', 'steam.exe', 'steamerrorreporter.exe', 'xalia.exe',
]);

function readTrimmed(filePath: string): string | null {
  try {
    const text = fs.readFileSync(filePath, 'utf8').trim();
    return text || null;
  } catch {
    return null;
  }
}

function parseOptionalNumber(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /^\[.*\]$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

function bytesFromUsedTotal(usedBytes: number, totalBytes: number): HostHealthBytes | null {
  if (!(totalBytes > 0) || !Number.isFinite(totalBytes) || !Number.isFinite(usedBytes) || usedBytes < 0) return null;
  const clampedUsed = Math.min(totalBytes, usedBytes);
  return { totalBytes: Math.round(totalBytes), availableBytes: Math.round(totalBytes - clampedUsed) };
}

function unescapeMountPath(raw: string): string {
  return raw.replace(/\\([0-7]{3})/g, (_, oct: string) => String.fromCharCode(parseInt(oct, 8)));
}

function isExcludedLinuxMount(mount: string): boolean {
  if (mount === '/proc' || mount.startsWith('/proc/')) return true;
  if (mount === '/sys' || mount.startsWith('/sys/')) return true;
  if (mount === '/dev' || mount.startsWith('/dev/')) return true;
  if (mount === '/snap' || mount.startsWith('/snap/')) return true;
  if (mount === '/var/snap' || mount.startsWith('/var/snap/')) return true;
  if (mount.startsWith('/var/lib/docker/') || mount.startsWith('/var/lib/containerd/') || mount.startsWith('/var/lib/kubelet/')) return true;
  if ((mount === '/run' || mount.startsWith('/run/')) && !mount.startsWith('/run/media/')) return true;
  return false;
}

function preferMount(a: string, b: string): boolean {
  if (a === '/') return true;
  if (b === '/') return false;
  if (a.length !== b.length) return a.length < b.length;
  return a < b;
}

/** Parse Linux `/proc/mounts` into deduplicated local partition mounts. */
export function parseProcMounts(text: string | null): MountEntry[] {
  if (!text) return [];
  // Later entries on the same mountpoint supersede earlier ones in /proc/mounts.
  const byMount = new Map<string, { source: string; mount: string; fsType: string }>();
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 3) continue;
    const source = unescapeMountPath(parts[0]);
    const mount = unescapeMountPath(parts[1]);
    const fsType = parts[2];
    byMount.set(mount, { source, mount, fsType });
  }
  const bySource = new Map<string, MountEntry>();
  for (const entry of byMount.values()) {
    if (/^\/dev\/loop\d+$/.test(entry.source)) continue;
    if (isExcludedLinuxMount(entry.mount)) continue;
    const allowed = LOCAL_FS_TYPES.has(entry.fsType) || (entry.fsType === 'overlay' && entry.mount === '/');
    if (!allowed) continue;
    const key = entry.source.startsWith('/') || entry.fsType === 'zfs' ? entry.source : `${entry.fsType}\0${entry.mount}`;
    const existing = bySource.get(key);
    if (!existing || preferMount(entry.mount, existing.mount)) bySource.set(key, entry);
  }
  return [...bySource.values()];
}

/** Parse macOS `df -kPl` into deduplicated local disk mounts. */
export function parseMacOsDf(text: string | null): MountEntry[] {
  if (!text) return [];
  const byMount = new Map<string, MountEntry>();
  const lines = text.split('\n');
  for (let i = 1; i < lines.length; i++) {
    const match = /^(\S+)\s+\d+\s+\d+\s+\d+\s+\d+%\s+(.+)$/.exec(lines[i].trim());
    if (!match) continue;
    const source = match[1];
    const mount = match[2].trim();
    if (!source.startsWith('/dev/disk')) continue;
    if (mount === '/dev' || mount.startsWith('/System/Volumes/') || mount.startsWith('/private/var/') || mount.startsWith('/Library/Developer/CoreSimulator/')) {
      continue;
    }
    byMount.set(mount, { source, mount, fsType: null });
  }
  return [...byMount.values()];
}

/** Parse `nvidia-smi --query-gpu=... --format=csv,noheader,nounits` output (6 or 7 fields). */
export function parseNvidiaSmi(text: string | null): HostHealthGpu[] {
  if (!text) return [];
  const isFieldToken = (raw: string): boolean => parseOptionalNumber(raw) !== null || /^\[.*\]$/.test(raw.trim());
  const gpus: HostHealthGpu[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(',');
    if (parts.length < 6) continue;
    const hasPower = parts.length >= 7 && isFieldToken(parts[parts.length - 5]);
    const offset = hasPower ? 1 : 0;
    const power = hasPower ? parseOptionalNumber(parts[parts.length - 1]) : null;
    const temp = parseOptionalNumber(parts[parts.length - 1 - offset]);
    const memTotalMiB = parseOptionalNumber(parts[parts.length - 2 - offset]);
    const memUsedMiB = parseOptionalNumber(parts[parts.length - 3 - offset]);
    const utilPct = parseOptionalNumber(parts[parts.length - 4 - offset]);
    const name = parts.slice(1, parts.length - 4 - offset).join(',').trim() || null;
    const utilization = utilPct !== null ? Math.min(1, Math.max(0, utilPct / 100)) : null;
    const memory = memTotalMiB !== null && memUsedMiB !== null
      ? bytesFromUsedTotal(memUsedMiB * MIB, memTotalMiB * MIB)
      : null;
    if (utilization === null && memory === null) continue;
    const powerWatts = power !== null && power >= 0 ? Math.round(power * 10) / 10 : null;
    gpus.push({
      name,
      utilization,
      memory,
      temperatureC: temp !== null ? Math.round(temp) : null,
      ...(powerWatts !== null ? { powerWatts } : {}),
    });
  }
  return gpus;
}

/** Parse `ioreg -r -d 1 -w 0 -c IOAccelerator` output on macOS. */
export function parseMacOsGpus(text: string | null): HostHealthGpu[] {
  if (!text) return [];
  const gpus: HostHealthGpu[] = [];
  const blocks = text.split(/(?=\+-o )/);
  for (const block of blocks) {
    if (!block.startsWith('+-o ')) continue;
    const perfMatch = /"PerformanceStatistics"\s*=\s*\{([^}]*)\}/.exec(block);
    if (!perfMatch) continue;
    const perf = perfMatch[1];
    const utilMatch = /"Device Utilization %"\s*=\s*(\d+)/.exec(perf);
    const utilization = utilMatch ? Math.min(1, Math.max(0, Number(utilMatch[1]) / 100)) : null;
    const vramUsedMatch = /"vramUsedBytes"\s*=\s*(\d+)/.exec(perf);
    const vramTotalBytesMatch = /"vramTotalBytes"\s*=\s*(\d+)/.exec(perf);
    const vramTotalMbMatch = /"VRAM,totalMB"\s*=\s*(\d+)/.exec(block);
    const totalBytes = vramTotalBytesMatch ? Number(vramTotalBytesMatch[1])
      : vramTotalMbMatch ? Number(vramTotalMbMatch[1]) * MIB : null;
    const memory = totalBytes !== null && vramUsedMatch
      ? bytesFromUsedTotal(Number(vramUsedMatch[1]), totalBytes)
      : null;
    if (utilization === null && memory === null) continue;
    const modelMatch = /"model"\s*=\s*"([^"]+)"/.exec(block);
    const name = modelMatch?.[1]?.trim() || (/^\+-o AGXAccelerator\b/.test(block) ? 'Apple GPU' : null);
    gpus.push({ name, utilization, memory, temperatureC: null });
  }
  return gpus;
}

/** Read non-NVIDIA Linux GPUs exposing busy% or VRAM via `/sys/class/drm`. */
export function readLinuxDrmGpus(drmDir = '/sys/class/drm'): HostHealthGpu[] {
  let entries: string[];
  try { entries = fs.readdirSync(drmDir); } catch { return []; }
  const cards = entries
    .map(name => ({ name, match: /^card(\d+)$/.exec(name) }))
    .filter((item): item is { name: string; match: RegExpExecArray } => item.match !== null)
    .sort((a, b) => Number(a.match[1]) - Number(b.match[1]));
  const gpus: HostHealthGpu[] = [];
  for (const { name: card } of cards) {
    const devDir = path.join(drmDir, card, 'device');
    const uevent = readTrimmed(path.join(devDir, 'uevent')) || '';
    const driver = /^DRIVER=(.+)$/m.exec(uevent)?.[1]?.trim() || '';
    // NVIDIA GPUs are queried through nvidia-smi; skip them here to avoid duplicates.
    if (driver === 'nvidia' || driver === 'nvidia-drm') continue;
    const busy = parseOptionalNumber(readTrimmed(path.join(devDir, 'gpu_busy_percent')));
    const vramTotal = parseOptionalNumber(readTrimmed(path.join(devDir, 'mem_info_vram_total')));
    const vramUsed = parseOptionalNumber(readTrimmed(path.join(devDir, 'mem_info_vram_used')));
    const utilization = busy !== null ? Math.min(1, Math.max(0, busy / 100)) : null;
    const memory = vramTotal !== null && vramUsed !== null ? bytesFromUsedTotal(vramUsed, vramTotal) : null;
    if (utilization === null && memory === null) continue;
    const product = readTrimmed(path.join(devDir, 'product_name'));
    const vendor = readTrimmed(path.join(devDir, 'vendor'))?.toLowerCase() || '';
    const name = product || DRM_VENDORS[vendor] || (driver ? `${driver} GPU` : 'GPU');
    let temperatureC: number | null = null;
    let powerWatts: number | null = null;
    try {
      const hwmonRoot = path.join(devDir, 'hwmon');
      for (const mon of fs.readdirSync(hwmonRoot)) {
        const monDir = path.join(hwmonRoot, mon);
        if (temperatureC === null) {
          const milliC = parseOptionalNumber(readTrimmed(path.join(monDir, 'temp1_input')));
          if (milliC !== null) temperatureC = Math.round(milliC / 1000);
        }
        if (powerWatts === null) {
          const microW = parseOptionalNumber(readTrimmed(path.join(monDir, 'power1_average')))
            ?? parseOptionalNumber(readTrimmed(path.join(monDir, 'power1_input')));
          if (microW !== null && microW >= 0) powerWatts = Math.round((microW / 1_000_000) * 10) / 10;
        }
      }
    } catch { /* no hwmon sensors */ }
    gpus.push({ name, utilization, memory, temperatureC, ...(powerWatts !== null ? { powerWatts } : {}) });
  }
  return gpus;
}

/** Parse `loginctl show-session` key=value output for a local graphical session. */
export function parseLoginctlSession(text: string | null, nowMs: number): LoginctlSessionInfo | null {
  if (!text) return null;
  const props: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    props[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  if (!Object.keys(props).length) return null;
  const type = (props.Type || '').toLowerCase();
  const cls = (props.Class || '').toLowerCase();
  const graphical = (type === 'wayland' || type === 'x11') && (!cls || cls === 'user');
  const active = props.Active === 'yes';
  const idleHint = props.IdleHint === 'yes';
  const locked = props.LockedHint === 'yes';
  let idleSeconds: number | null = null;
  if (idleHint) {
    const sinceUsec = parseOptionalNumber(props.IdleSinceHint);
    if (sinceUsec !== null && sinceUsec > 0) {
      idleSeconds = Math.max(0, Math.floor((nowMs - sinceUsec / 1000) / 1000));
    }
  }
  return { graphical, active, idleHint, idleSeconds, locked };
}

/** Parse idle milliseconds from `busctl --user call ...` (`t 42000` / `u 42000`) or `xprintidle` (`42000`). */
export function parseIdleMillisToSeconds(text: string | null): number | null {
  if (!text) return null;
  const match = /^(?:[tu]\s+)?(\d+)$/.exec(text.trim());
  if (!match) return null;
  const ms = Number(match[1]);
  return Number.isFinite(ms) && ms >= 0 ? Math.floor(ms / 1000) : null;
}

/** Parse `nvidia-smi -q -d PIDS` output into GPU process entries. */
export function parseNvidiaSmiPids(text: string | null): NvidiaGpuProcess[] {
  if (!text) return [];
  const entries: NvidiaGpuProcess[] = [];
  let current: { type: string; name: string; usedMiB: number | null } | null = null;
  const flush = () => {
    if (current && current.type && current.name) entries.push(current);
    current = null;
  };
  for (const line of text.split('\n')) {
    if (/^\s*Process ID\s*:\s*\d+/.test(line)) {
      flush();
      current = { type: '', name: '', usedMiB: null };
      continue;
    }
    if (!current) continue;
    const typeMatch = /^\s*Type\s*:\s*(\S+)/.exec(line);
    if (typeMatch) { current.type = typeMatch[1]; continue; }
    const nameMatch = /^\s*Name\s*:\s*(.+)$/.exec(line);
    if (nameMatch) { current.name = nameMatch[1].trim(); continue; }
    const memMatch = /^\s*Used GPU Memory\s*:\s*(.+)$/.exec(line);
    if (memMatch) {
      const mib = /^(\d+(?:\.\d+)?)\s*MiB$/i.exec(memMatch[1].trim());
      current.usedMiB = mib ? Number(mib[1]) : null;
    }
  }
  flush();
  return entries;
}

function gpuProcessBasename(rawName: string): string {
  const trimmed = rawName.trim();
  // Windows paths under Wine/Proton can contain spaces before the filename.
  if (/^[A-Za-z]:\\/.test(trimmed) || (trimmed.includes('\\') && !trimmed.startsWith('/'))) {
    const exeMatch = /([^\\]+?\.exe)(?:\s|$)/i.exec(trimmed);
    if (exeMatch) return exeMatch[1].toLowerCase();
    const tail = trimmed.slice(trimmed.lastIndexOf('\\') + 1);
    return tail.split(/\s+/)[0].toLowerCase();
  }
  const firstToken = trimmed.split(/\s+/)[0];
  return firstToken.slice(firstToken.lastIndexOf('/') + 1).toLowerCase();
}

/**
 * Privacy-minimal fullscreen/game heuristic from `ps -eo args=` and
 * `nvidia-smi -q -d PIDS`. Returns only a short category, never titles or cmdlines.
 */
export function detectFullscreenOrGame(
  psOutput: string | null,
  nvidiaPidsOutput: string | null,
): { readonly fullscreenOrGame: boolean; readonly reason?: HostActivityReason; readonly checked: boolean } {
  let foundGamescope = false;
  let foundSteamGame = false;
  if (psOutput !== null) {
    for (const line of psOutput.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const firstArg = trimmed.split(/\s+/, 1)[0] ?? '';
      if (/(?:^|\/)gamescope(?:-wl)?$/i.test(firstArg)) {
        foundGamescope = true;
      }
      if ((/(?:^|\/)reaper$/i.test(firstArg) && /\bSteamLaunch\b/.test(trimmed))
        || (/(?:^|\/)steam-launch-wrapper$/i.test(firstArg) && /\bAppId=\d+/.test(trimmed))) {
        foundSteamGame = true;
      }
    }
  }
  if (foundGamescope) return { fullscreenOrGame: true, reason: 'gamescope', checked: true };
  if (foundSteamGame) return { fullscreenOrGame: true, reason: 'steam-game', checked: true };
  if (nvidiaPidsOutput !== null) {
    for (const proc of parseNvidiaSmiPids(nvidiaPidsOutput)) {
      if (proc.type !== 'G' && proc.type !== 'C+G') continue;
      if (/--type=gpu-process\b/.test(proc.name)) continue;
      const base = gpuProcessBasename(proc.name);
      if (!base || GPU_PROCESS_ALLOWLIST.has(base)) continue;
      if (proc.usedMiB !== null && proc.usedMiB < GPU_PROCESS_MIN_VRAM_MIB) continue;
      return { fullscreenOrGame: true, reason: 'gpu-process', checked: true };
    }
  }
  return { fullscreenOrGame: false, checked: psOutput !== null || nvidiaPidsOutput !== null };
}

/** Derived busy hint: true when fullscreenOrGame; false when locked (and no game); else idleSeconds < 5 min; undefined when unknown. */
export function deriveOwnerBusy(activity: HostHealthActivity): boolean | undefined {
  if (!activity.known) return undefined;
  if (activity.fullscreenOrGame === true) return true;
  if (activity.locked === true) return false;
  if (typeof activity.idleSeconds === 'number') return activity.idleSeconds < OWNER_BUSY_IDLE_SECONDS;
  return undefined;
}

function discoverWaylandSocketPath(): string | null {
  if (process.platform !== 'linux' || os.endianness() !== 'LE') return null;
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const runtimeDir = process.env.XDG_RUNTIME_DIR || (uid !== null ? `/run/user/${uid}` : '');
  if (!runtimeDir) return null;
  const envDisplay = process.env.WAYLAND_DISPLAY;
  if (envDisplay) {
    const candidate = path.isAbsolute(envDisplay) ? envDisplay : path.join(runtimeDir, envDisplay);
    try { if (fs.statSync(candidate).isSocket()) return candidate; } catch { /* fall through */ }
  }
  try {
    const sockets = fs.readdirSync(runtimeDir)
      .filter(name => /^wayland-\d+$/.test(name))
      .sort((a, b) => Number(a.slice(8)) - Number(b.slice(8)));
    for (const name of sockets) {
      const candidate = path.join(runtimeDir, name);
      try { if (fs.statSync(candidate).isSocket()) return candidate; } catch { /* ignore */ }
    }
  } catch { /* no runtime dir */ }
  return null;
}

function waylandMessage(objId: number, opcode: number, payload: Buffer): Buffer {
  const buf = Buffer.allocUnsafe(8 + payload.length);
  buf.writeUInt32LE(objId, 0);
  buf.writeUInt32LE((((8 + payload.length) << 16) | (opcode & 0xffff)) >>> 0, 4);
  payload.copy(buf, 8);
  return buf;
}

function waylandString(value: string): Buffer {
  const bytes = Buffer.from(value + '\0', 'utf8');
  const pad = (4 - (bytes.length % 4)) % 4;
  const buf = Buffer.alloc(4 + bytes.length + pad);
  buf.writeUInt32LE(bytes.length, 0);
  bytes.copy(buf, 4);
  return buf;
}

function waylandUints(...values: number[]): Buffer {
  const buf = Buffer.allocUnsafe(values.length * 4);
  values.forEach((v, i) => buf.writeUInt32LE(v >>> 0, i * 4));
  return buf;
}

function waylandSocketIdentity(sockPath: string): string {
  try {
    const st = fs.statSync(sockPath);
    return `${sockPath}:${st.dev}:${st.ino}`;
  } catch {
    return sockPath;
  }
}

/**
 * Passive Wayland `ext_idle_notifier_v1` client (pure Unix socket, `unref()`'d).
 * Tracks local keyboard/mouse input idle duration on KDE Plasma 6 Wayland and
 * other modern Wayland compositors without polling or spawning subprocesses.
 */
export function createWaylandIdleMonitor(
  resolveSocketPath: () => string | null = discoverWaylandSocketPath,
  now: () => number = () => Date.now(),
  idleTimeoutMs = WAYLAND_IDLE_TIMEOUT_MS,
): WaylandIdleMonitor {
  let socket: net.Socket | null = null;
  let state: 'disconnected' | 'warming' | 'active' | 'idle' = 'disconnected';
  let idleSince: number | null = null;
  let readyAt: number | null = null;
  let probeActive = false;
  let connectedIdentity: string | null = null;
  let unsupportedKey: string | null = null;
  let unsupportedAt = -Infinity;
  let closed = false;
  let lastAttemptAt = -Infinity;
  let rxBuf: Buffer = Buffer.alloc(0);
  let seatGlobal: { name: number; version: number } | null = null;
  let notifierGlobal: { name: number; version: number } | null = null;

  const send = (objId: number, opcode: number, payload: Buffer) => {
    if (!socket || socket.destroyed) return;
    try { socket.write(waylandMessage(objId, opcode, payload)); } catch { disconnect(); }
  };

  const destroyProbe = () => {
    if (!probeActive) return;
    probeActive = false;
    send(7, 0, Buffer.alloc(0)); // ext_idle_notification_v1#7.destroy
  };

  const disconnect = () => {
    const active = socket;
    socket = null;
    state = 'disconnected';
    idleSince = null;
    readyAt = null;
    probeActive = false;
    connectedIdentity = null;
    rxBuf = Buffer.alloc(0);
    seatGlobal = null;
    notifierGlobal = null;
    if (active && !active.destroyed) active.destroy();
  };

  const handleMessage = (objId: number, opcode: number, payload: Buffer) => {
    if (objId === 1 && opcode === 0) { disconnect(); return; } // wl_display.error
    if (objId === 2 && opcode === 0 && payload.length >= 12) {
      // wl_registry.global(name, interface, version)
      const name = payload.readUInt32LE(0);
      const slen = payload.readUInt32LE(4);
      const pad = (4 - (slen % 4)) % 4;
      if (slen > 0 && 8 + slen + pad + 4 <= payload.length) {
        const iface = payload.subarray(8, 8 + slen - 1).toString('utf8');
        const version = payload.readUInt32LE(8 + slen + pad);
        if (iface === 'wl_seat' && !seatGlobal) seatGlobal = { name, version };
        if (iface === 'ext_idle_notifier_v1' && !notifierGlobal) notifierGlobal = { name, version };
      }
      return;
    }
    if (objId === 3 && opcode === 0) {
      // wl_callback.done — all initial globals received.
      if (!seatGlobal || !notifierGlobal) {
        unsupportedKey = connectedIdentity;
        unsupportedAt = now();
        disconnect();
        return;
      }
      send(2, 0, Buffer.concat([waylandUints(seatGlobal.name), waylandString('wl_seat'), waylandUints(1, 4)]));
      const ver = Math.min(notifierGlobal.version, 2);
      send(2, 0, Buffer.concat([waylandUints(notifierGlobal.name), waylandString('ext_idle_notifier_v1'), waylandUints(ver, 5)]));
      // Opcode 2 (v2) tracks pure input ignoring idle inhibitors; opcode 1 (v1) is the fallback.
      const op = ver >= 2 ? 2 : 1;
      send(5, op, waylandUints(6, idleTimeoutMs, 4));
      send(5, op, waylandUints(7, 0, 4)); // one-shot startup activity probe
      readyAt = now();
      probeActive = true;
      state = 'warming';
      return;
    }
    if (objId === 7 && opcode === 1 && probeActive) {
      // One-shot probe saw real user input during warmup.
      destroyProbe();
      if (state === 'warming') { state = 'active'; idleSince = null; }
      return;
    }
    if (objId === 6) {
      if (opcode === 0) { // idled
        destroyProbe();
        state = 'idle';
        idleSince = now() - idleTimeoutMs;
      } else if (opcode === 1) { // resumed
        destroyProbe();
        state = 'active';
        idleSince = null;
      }
    }
  };

  const connect = () => {
    if (closed || socket) return;
    const t = now();
    if (t - lastAttemptAt < WAYLAND_RECONNECT_MS) return;
    const sockPath = resolveSocketPath();
    if (!sockPath) {
      lastAttemptAt = t;
      return;
    }
    const ident = waylandSocketIdentity(sockPath);
    if (unsupportedKey !== null) {
      if (ident === unsupportedKey && t - unsupportedAt < WAYLAND_UNSUPPORTED_RETRY_MS) return;
      unsupportedKey = null;
    }
    lastAttemptAt = t;
    try {
      const conn = net.createConnection(sockPath);
      conn.unref();
      socket = conn;
      connectedIdentity = ident;
      conn.on('connect', () => {
        if (socket !== conn) return;
        send(1, 1, waylandUints(2)); // wl_display.get_registry(2)
        send(1, 0, waylandUints(3)); // wl_display.sync(3)
      });
      conn.on('data', chunk => {
        if (socket !== conn) return;
        rxBuf = rxBuf.length ? Buffer.concat([rxBuf, chunk]) : Buffer.from(chunk);
        while (rxBuf.length >= 8) {
          const objId = rxBuf.readUInt32LE(0);
          const word = rxBuf.readUInt32LE(4);
          const size = word >>> 16;
          const opcode = word & 0xffff;
          if (size < 8) { disconnect(); return; }
          if (rxBuf.length < size) break;
          const payload = rxBuf.subarray(8, size);
          rxBuf = rxBuf.subarray(size);
          handleMessage(objId, opcode, payload);
          if (socket !== conn) return;
        }
        if (rxBuf.length > WAYLAND_MAX_REMAINDER_BYTES) { disconnect(); return; }
      });
      conn.on('error', () => { if (socket === conn) disconnect(); });
      conn.on('close', () => { if (socket === conn) disconnect(); });
    } catch {
      disconnect();
    }
  };

  connect();

  return {
    read(): number | null {
      if (closed) return null;
      if (!socket) connect();
      if (state === 'active') return 0;
      if (state === 'idle' && idleSince !== null) return Math.max(0, Math.floor((now() - idleSince) / 1000));
      if (state === 'warming' && readyAt !== null && now() - readyAt >= idleTimeoutMs + 500) {
        destroyProbe();
        state = 'active';
        idleSince = null;
        return 0;
      }
      return null;
    },
    close() {
      closed = true;
      disconnect();
    },
  };
}

function displayMountPath(mount: string, home: string): string {
  if (home && home !== '/') {
    if (mount === home) return '~';
    if (mount.startsWith(home + '/')) return '~' + mount.slice(home.length);
  }
  return mount;
}

function sortDisks(disks: HostHealthDisk[]): HostHealthDisk[] {
  return disks.sort((a, b) => {
    if (a.path === b.path) return 0;
    if (a.path === '/') return -1;
    if (b.path === '/') return 1;
    if (a.path === '~') return -1;
    if (b.path === '~') return 1;
    return a.path.localeCompare(b.path);
  });
}

export const defaultHostHealthDeps: HostHealthDeps = {
  cpus: () => os.cpus(),
  loadavg: () => os.loadavg(),
  totalmem: () => os.totalmem(),
  freemem: () => os.freemem(),
  uptime: () => os.uptime(),
  readMeminfo: () => { try { return fs.readFileSync('/proc/meminfo', 'utf8'); } catch { return null; } },
  readMounts: () => { try { return fs.readFileSync('/proc/mounts', 'utf8'); } catch { return null; } },
  readDrmGpus: () => readLinuxDrmGpus(),
  execCommand: (file, args, timeoutMs) => new Promise(resolve => {
    let settled = false;
    const finish = (out: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      resolve(out);
    };
    const child = childProcess.execFile(
      file,
      [...args],
      { timeout: timeoutMs, maxBuffer: 4 * MIB, windowsHide: true },
      (error, stdout) => finish(error ? null : String(stdout)),
    );
    // execFile's timeout only sends SIGTERM and waits for close; SIGKILL + settle on a hard
    // deadline so a SIGTERM-ignoring or D-state probe (e.g. nvidia-smi fault) cannot hang reads.
    const hardTimer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* child already gone */ }
      finish(null);
    }, timeoutMs + 500);
    hardTimer.unref();
  }),
  // Always create on LE Linux even if wayland-* does not exist yet (e.g. systemd user service starting
  // before the graphical session); connect() retries every 10 s once the socket appears.
  createWaylandIdleMonitor: () => process.platform === 'linux' && os.endianness() === 'LE' ? createWaylandIdleMonitor() : null,
  hasUserDbus: () => {
    if (process.platform !== 'linux') return false;
    if (process.env.DBUS_SESSION_BUS_ADDRESS) return true;
    const uid = typeof process.getuid === 'function' ? process.getuid() : null;
    const runtimeDir = process.env.XDG_RUNTIME_DIR || (uid !== null ? `/run/user/${uid}` : '');
    return Boolean(runtimeDir && fs.existsSync(path.join(runtimeDir, 'bus')));
  },
  hasX11Display: () => Boolean(process.platform === 'linux' && process.env.DISPLAY),
  statfs: target => {
    try { const s = fs.statfsSync(target); return { bsize: s.bsize, blocks: s.blocks, bavail: s.bavail }; }
    catch { return null; }
  },
  homedir: () => os.homedir(),
  platform: process.platform,
  arch: process.arch,
  now: () => Date.now(),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
};

function cpuTimes(deps: HostHealthDeps): CpuTimes {
  let busy = 0, total = 0;
  for (const cpu of deps.cpus()) {
    const t = cpu.times;
    const sum = t.user + t.nice + t.sys + t.idle + t.irq;
    total += sum; busy += sum - t.idle;
  }
  return { at: deps.now(), busy, total };
}

function utilizationBetween(a: CpuTimes, b: CpuTimes): number | null {
  const total = b.total - a.total;
  if (!(total > 0)) return null;
  return Math.min(1, Math.max(0, (b.busy - a.busy) / total));
}

/** `MemAvailable` in bytes from /proc/meminfo text, or null when absent. */
export function parseMemAvailable(text: string | null): number | null {
  const match = text ? /^MemAvailable:\s+(\d+)\s*kB/m.exec(text) : null;
  return match ? Number(match[1]) * 1024 : null;
}

export function createHostHealth(deps: HostHealthDeps = defaultHostHealthDeps) {
  let previous: CpuTimes | null = null;
  let shared: { settledAt: number | null; value: Promise<HostHealth> } | null = null;
  let waylandIdle: WaylandIdleMonitor | null = null;
  let waylandInitialized = false;
  let closed = false;

  function ensureWaylandIdle(): WaylandIdleMonitor | null {
    if (closed) return null;
    if (!waylandInitialized) {
      waylandInitialized = true;
      try { waylandIdle = deps.createWaylandIdleMonitor?.() ?? null; } catch { waylandIdle = null; }
    }
    return waylandIdle;
  }

  async function safeExec(file: string, args: readonly string[], timeoutMs: number): Promise<string | null> {
    if (!deps.execCommand) return null;
    try { return await deps.execCommand(file, args, timeoutMs); }
    catch { return null; }
  }

  async function measureCpu(): Promise<{ utilization: number | null; windowMs: number | null }> {
    const current = cpuTimes(deps);
    const age = previous ? current.at - previous.at : Infinity;
    if (previous && age >= MIN_WINDOW_MS && age <= MAX_WINDOW_MS) {
      const utilization = utilizationBetween(previous, current);
      previous = current;
      return { utilization, windowMs: age };
    }
    await deps.sleep(FIRST_WINDOW_MS);
    const next = cpuTimes(deps);
    previous = next;
    return { utilization: utilizationBetween(current, next), windowMs: next.at - current.at };
  }

  async function readDisks(home: string, fallback: (HostHealthBytes & { readonly path: string }) | null): Promise<HostHealthDisk[]> {
    let mounts: MountEntry[] = [];
    if (deps.platform === 'linux') {
      mounts = parseProcMounts(deps.readMounts ? deps.readMounts() : null);
    } else if (deps.platform === 'darwin') {
      mounts = parseMacOsDf(await safeExec('df', ['-kPl'], CMD_TIMEOUT_MS));
    }
    const disks: HostHealthDisk[] = [];
    for (const entry of mounts) {
      const stats = deps.statfs(entry.mount);
      if (!stats || !(stats.blocks > 0)) continue;
      disks.push({
        path: displayMountPath(entry.mount, home),
        fsType: entry.fsType,
        totalBytes: stats.bsize * stats.blocks,
        availableBytes: stats.bsize * stats.bavail,
      });
    }
    if (disks.length > 0) return sortDisks(disks);
    return fallback ? [{ path: fallback.path, fsType: null, totalBytes: fallback.totalBytes, availableBytes: fallback.availableBytes }] : [];
  }

  async function readGpus(): Promise<{ gpus: HostHealthGpu[]; hasNvidia: boolean }> {
    if (deps.platform === 'darwin') {
      const out = await safeExec('ioreg', ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator'], CMD_TIMEOUT_MS);
      return { gpus: parseMacOsGpus(out), hasNvidia: false };
    }
    const nvidiaOut = await safeExec('nvidia-smi', NVIDIA_SMI_ARGS, CMD_TIMEOUT_MS);
    const nvidia = parseNvidiaSmi(nvidiaOut);
    let drm: readonly HostHealthGpu[] = [];
    if (deps.platform === 'linux' && deps.readDrmGpus) {
      try { drm = deps.readDrmGpus(); } catch { drm = []; }
    }
    return { gpus: [...nvidia, ...drm], hasNvidia: nvidiaOut !== null };
  }

  async function readLoginctlSession(): Promise<LoginctlSessionInfo | null> {
    if (deps.platform !== 'linux') return null;
    const sid = (await safeExec('loginctl', ['show-seat', 'seat0', '-p', 'ActiveSession', '--value'], PROBE_TIMEOUT_MS))?.trim();
    if (!sid || !/^[A-Za-z0-9_.-]+$/.test(sid)) return null;
    const raw = await safeExec('loginctl', [
      'show-session', sid,
      '-p', 'Active', '-p', 'Type', '-p', 'Class', '-p', 'Seat',
      '-p', 'IdleHint', '-p', 'IdleSinceHint', '-p', 'LockedHint',
    ], PROBE_TIMEOUT_MS);
    const info = parseLoginctlSession(raw, deps.now());
    return info && info.graphical && info.active ? info : null;
  }

  async function readFallbackIdle(): Promise<number | null> {
    if (deps.platform !== 'linux') return null;
    try {
      const wl = ensureWaylandIdle()?.read() ?? null;
      if (wl !== null) return wl;
    } catch { /* fall through */ }
    if (deps.hasUserDbus?.()) {
      const mutter = parseIdleMillisToSeconds(await safeExec('busctl', [
        '--user', 'call', 'org.gnome.Mutter.IdleMonitor',
        '/org/gnome/Mutter/IdleMonitor/Core', 'org.gnome.Mutter.IdleMonitor', 'GetIdletime',
      ], PROBE_TIMEOUT_MS));
      if (mutter !== null) return mutter;
      const saver = parseIdleMillisToSeconds(await safeExec('busctl', [
        '--user', 'call', 'org.freedesktop.ScreenSaver',
        '/ScreenSaver', 'org.freedesktop.ScreenSaver', 'GetSessionIdleTime',
      ], PROBE_TIMEOUT_MS));
      if (saver !== null) return saver;
    }
    if (deps.hasX11Display?.()) {
      const x11 = parseIdleMillisToSeconds(await safeExec('xprintidle', [], PROBE_TIMEOUT_MS));
      if (x11 !== null) return x11;
    }
    return null;
  }

  async function readActivityProbes(): Promise<{ session: LoginctlSessionInfo | null; psOutput: string | null }> {
    if (deps.platform !== 'linux') return { session: null, psOutput: null };
    const [session, psOutput] = await Promise.all([
      readLoginctlSession(),
      safeExec('ps', ['-eo', 'args='], PROBE_TIMEOUT_MS),
    ]);
    return { session, psOutput };
  }

  async function sample(): Promise<HostHealth> {
    if (deps.platform === 'linux') ensureWaylandIdle();
    const cpus = deps.cpus();
    const home = deps.homedir();
    const fsStats = deps.statfs(home);
    const disk = fsStats && fsStats.blocks > 0 ? {
      path: '~',
      totalBytes: fsStats.bsize * fsStats.blocks,
      availableBytes: fsStats.bsize * fsStats.bavail,
    } : null;
    const [{ utilization, windowMs }, disks, gpuResult, activityProbes] = await Promise.all([
      measureCpu(),
      readDisks(home, disk),
      readGpus(),
      readActivityProbes(),
    ]);
    const loginctlIdle = activityProbes.session?.idleSeconds ?? null;
    const locked = activityProbes.session?.locked === true;
    const [nvidiaPids, fallbackIdle] = await Promise.all([
      deps.platform === 'linux' && gpuResult.hasNvidia
        ? safeExec('nvidia-smi', ['-q', '-d', 'PIDS'], PROBE_TIMEOUT_MS)
        : Promise.resolve(null),
      loginctlIdle === null ? readFallbackIdle() : Promise.resolve(null),
    ]);
    const idleSeconds = loginctlIdle ?? fallbackIdle;
    const game = deps.platform === 'linux'
      ? detectFullscreenOrGame(activityProbes.psOutput, nvidiaPids)
      : { fullscreenOrGame: false, checked: false };
    let activity: HostHealthActivity;
    if (game.fullscreenOrGame) {
      activity = {
        known: true,
        ...(idleSeconds !== null ? { idleSeconds } : {}),
        ...(locked ? { locked: true } : {}),
        fullscreenOrGame: true,
        ...(game.reason ? { reason: game.reason } : {}),
      };
    } else if (locked || idleSeconds !== null) {
      activity = {
        known: true,
        ...(idleSeconds !== null ? { idleSeconds } : {}),
        ...(locked ? { locked: true } : {}),
        ...(game.checked ? { fullscreenOrGame: false } : {}),
      };
    } else {
      activity = { known: false };
    }
    const ownerBusy = deriveOwnerBusy(activity);
    const load = deps.loadavg();
    // Windows reports [0, 0, 0]: no load average rather than an idle one.
    const hasLoad = deps.platform !== 'win32' && load.length === 3 && load.every(Number.isFinite);
    const totalmem = deps.totalmem();
    const available = parseMemAvailable(deps.platform === 'linux' ? deps.readMeminfo() : null) ?? deps.freemem();
    return {
      sampledAt: new Date(deps.now()).toISOString(),
      uptimeSec: Math.round(deps.uptime()),
      platform: deps.platform,
      arch: deps.arch,
      cpu: {
        cores: cpus.length,
        model: cpus[0]?.model?.trim() || null,
        utilization, windowMs,
        load: hasLoad ? [load[0], load[1], load[2]] : null,
      },
      memory: { totalBytes: totalmem, availableBytes: Math.min(totalmem, Math.max(0, available)) },
      disk,
      disks,
      gpus: gpuResult.gpus,
      activity,
      ...(ownerBusy !== undefined ? { ownerBusy } : {}),
    };
  }

  /** Concurrent callers share an in-flight sample (bounded by a hard deadline); once settled, cached for SHARE_MS. */
  function read(): Promise<HostHealth> {
    const now = deps.now();
    if (shared && (shared.settledAt === null || now - shared.settledAt < SHARE_MS)) return shared.value;
    const deadlineMs = deps.sampleTimeoutMs ?? SAMPLE_DEADLINE_MS;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let entry: { settledAt: number | null; value: Promise<HostHealth> } | null = null;
    const value = new Promise<HostHealth>((resolve, reject) => {
      timer = setTimeout(() => {
        if (entry && shared === entry) shared = null;
        reject(new Error('host health sample timed out'));
      }, deadlineMs);
      timer.unref();
      sample().then(resolve, reject);
    });
    entry = { settledAt: null, value };
    shared = entry;
    value.then(
      () => {
        if (timer) clearTimeout(timer);
        if (shared === entry) entry.settledAt = deps.now();
      },
      () => {
        if (timer) clearTimeout(timer);
        if (shared === entry) shared = null;
      },
    );
    return value;
  }

  function close() {
    closed = true;
    waylandIdle?.close();
    waylandIdle = null;
  }

  return { read, close };
}
