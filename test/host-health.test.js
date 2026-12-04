// Generated test/tool from test/host-health.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Unit tests for lib/host-health.js — the on-demand host capacity snapshot
 * behind GET /api/host/health: CPU busy share between snapshots (or a short
 * first sample), Linux MemAvailable over freemem, platform load handling,
 * disk degradation and the brief sharing of concurrent reads.
 *
 * Run with: npm test
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { createHostHealth, parseMemAvailable, parseProcMounts, parseMacOsDf, parseNvidiaSmi, parseMacOsGpus, readLinuxDrmGpus, defaultHostHealthDeps, parseLoginctlSession, parseIdleMillisToSeconds, parseNvidiaSmiPids, detectFullscreenOrGame, deriveOwnerBusy, createWaylandIdleMonitor, } = require('../lib/host-health.js');
const { createSessionBrowseHandlers } = require('../lib/session-browse-handlers.js');
const GB = 1024 ** 3;
const MIB = 1024 ** 2;
const MEMINFO = 'MemTotal:       16384000 kB\nMemFree:         1024000 kB\nMemAvailable:    8192000 kB\nBuffers:          100 kB\n';
/** Two cores whose cumulative busy/idle times the test advances explicitly. */
function fakeDeps(overrides = {}) {
    const clock = { now: 1_000_000 };
    const cpu = { busy: 0, idle: 0 };
    const calls = { sleep: [], cpus: 0, statfs: [] };
    // Work done while a short sample sleeps, so first reads measure something.
    let duringSleep = { busy: 0, idle: 0 };
    const core = () => ({
        model: '  Fixture CPU  ', speed: 1000,
        times: { user: cpu.busy / 2, nice: 0, sys: cpu.busy / 2, idle: cpu.idle, irq: 0 },
    });
    const deps = {
        cpus: () => { calls.cpus++; return [core(), core()]; },
        loadavg: () => [1.5, 1, 0.5],
        totalmem: () => 16 * GB,
        freemem: () => 1 * GB,
        uptime: () => 3600.4,
        readMeminfo: () => MEMINFO,
        statfs: target => { calls.statfs.push(target); return { bsize: 4096, blocks: 1000, bavail: 250 }; },
        homedir: () => '/home/fixture',
        platform: 'linux',
        arch: 'x64',
        now: () => clock.now,
        sleep: async (ms) => {
            calls.sleep.push(ms);
            clock.now += ms;
            cpu.busy += duringSleep.busy;
            cpu.idle += duringSleep.idle;
        },
        ...overrides,
    };
    return {
        deps, clock, cpu, calls,
        work(busy, idle) { cpu.busy += busy; cpu.idle += idle; },
        sampleWork(busy, idle) { duringSleep = { busy, idle }; },
    };
}
test('parseMemAvailable reads kB from /proc/meminfo and tolerates absence', () => {
    assert.equal(parseMemAvailable(MEMINFO), 8192000 * 1024);
    assert.equal(parseMemAvailable('MemTotal: 1 kB\n'), null);
    assert.equal(parseMemAvailable(''), null);
    assert.equal(parseMemAvailable(null), null);
    // Anchored to a line start: a differently named field does not satisfy it.
    assert.equal(parseMemAvailable('XMemAvailable: 5 kB\n'), null);
});
test('a first read takes its own short sample and reports the full snapshot shape', async () => {
    const fake = fakeDeps();
    fake.sampleWork(30, 70);
    const health = await createHostHealth(fake.deps).read();
    assert.deepEqual(fake.calls.sleep, [250]);
    assert.equal(health.cpu.utilization, 0.3);
    assert.equal(health.cpu.windowMs, 250);
    assert.equal(health.cpu.cores, 2);
    assert.equal(health.cpu.model, 'Fixture CPU');
    assert.deepEqual(health.cpu.load, [1.5, 1, 0.5]);
    assert.equal(health.uptimeSec, 3600);
    assert.equal(health.platform, 'linux');
    assert.equal(health.arch, 'x64');
    assert.equal(health.sampledAt, new Date(fake.clock.now).toISOString());
    // MemAvailable wins over freemem, which counts page cache as used.
    assert.deepEqual(health.memory, { totalBytes: 16 * GB, availableBytes: 8192000 * 1024 });
    assert.deepEqual(health.disk, { path: '~', totalBytes: 4096 * 1000, availableBytes: 4096 * 250 });
    assert.deepEqual(health.disks, [{ path: '~', fsType: null, totalBytes: 4096 * 1000, availableBytes: 4096 * 250 }]);
    assert.deepEqual(health.gpus, []);
    assert.deepEqual(health.activity, { known: false });
    assert.equal(health.ownerBusy, undefined);
    assert.deepEqual(fake.calls.statfs, ['/home/fixture']);
});
test('a later read reports the busy share since the previous snapshot without sampling', async () => {
    const fake = fakeDeps();
    const health = createHostHealth(fake.deps);
    await health.read();
    fake.clock.now += 10_000;
    fake.work(80, 20);
    const second = await health.read();
    assert.deepEqual(fake.calls.sleep, [250], 'no second sample');
    assert.equal(second.cpu.utilization, 0.8);
    assert.equal(second.cpu.windowMs, 10_000);
    fake.clock.now += 3_000;
    fake.work(0, 100);
    const third = await health.read();
    assert.equal(third.cpu.utilization, 0, 'the window restarts at each snapshot');
    assert.equal(third.cpu.windowMs, 3_000);
});
test('a window older than five minutes, or no elapsed CPU time, resamples or reports null', async () => {
    const fake = fakeDeps();
    const health = createHostHealth(fake.deps);
    await health.read();
    fake.clock.now += 5 * 60_000 + 1;
    fake.work(1000, 0); // stale busy time outside a meaningful window
    fake.sampleWork(10, 90);
    const stale = await health.read();
    assert.deepEqual(fake.calls.sleep, [250, 250], 'a long quiet period takes a fresh sample');
    assert.equal(stale.cpu.utilization, 0.1);
    assert.equal(stale.cpu.windowMs, 250);
    const idle = fakeDeps();
    idle.sampleWork(0, 0);
    const none = await createHostHealth(idle.deps).read();
    assert.equal(none.cpu.utilization, null, 'no counted CPU time means unknown, not idle');
});
test('concurrent and closely spaced reads share one snapshot for two seconds', async () => {
    const fake = fakeDeps();
    const health = createHostHealth(fake.deps);
    const [a, b] = await Promise.all([health.read(), health.read()]);
    assert.equal(a, b);
    assert.deepEqual(fake.calls.sleep, [250], 'concurrent callers do not each sample');
    fake.clock.now += 1000; // still inside the sharing window measured from the first call
    assert.equal(await health.read(), a);
    fake.clock.now += 1000;
    const fresh = await health.read();
    assert.notEqual(fresh, a, 'the snapshot expires after two seconds');
});
test('a failed snapshot is not shared with later callers', async () => {
    let fail = true;
    const fake = fakeDeps({ loadavg: () => { if (fail)
            throw new Error('loadavg failed'); return [0, 0, 0]; } });
    const health = createHostHealth(fake.deps);
    await assert.rejects(health.read(), /loadavg failed/);
    fail = false;
    const recovered = await health.read();
    assert.deepEqual(recovered.cpu.load, [0, 0, 0]);
});
test('non-Linux hosts use freemem; Windows reports no load average', async () => {
    const mac = await createHostHealth(fakeDeps({ platform: 'darwin' }).deps).read();
    assert.deepEqual(mac.memory, { totalBytes: 16 * GB, availableBytes: 1 * GB }, 'meminfo is Linux-only');
    assert.deepEqual(mac.cpu.load, [1.5, 1, 0.5]);
    const win = await createHostHealth(fakeDeps({ platform: 'win32', loadavg: () => [0, 0, 0] }).deps).read();
    assert.equal(win.cpu.load, null, 'Windows reports [0,0,0]: absent, not idle');
    const noMeminfo = await createHostHealth(fakeDeps({ readMeminfo: () => null }).deps).read();
    assert.equal(noMeminfo.memory.availableBytes, 1 * GB, 'Linux without MemAvailable falls back to freemem');
    const malformedLoad = await createHostHealth(fakeDeps({ loadavg: () => [1, NaN, 2] }).deps).read();
    assert.equal(malformedLoad.cpu.load, null);
    const clamped = await createHostHealth(fakeDeps({ readMeminfo: () => 'MemAvailable: 99999999999 kB\n' }).deps).read();
    assert.equal(clamped.memory.availableBytes, 16 * GB, 'available never exceeds total');
});
test('an unreadable or empty home filesystem reports disk as null', async () => {
    const failed = await createHostHealth(fakeDeps({ statfs: () => null }).deps).read();
    assert.equal(failed.disk, null);
    assert.deepEqual(failed.disks, []);
    const empty = await createHostHealth(fakeDeps({ statfs: () => ({ bsize: 4096, blocks: 0, bavail: 0 }) }).deps).read();
    assert.equal(empty.disk, null);
    assert.deepEqual(empty.disks, []);
    const noCpus = await createHostHealth(fakeDeps({ cpus: () => [] }).deps).read();
    assert.equal(noCpus.cpu.cores, 0);
    assert.equal(noCpus.cpu.model, null);
    assert.equal(noCpus.cpu.utilization, null);
});
test('parseProcMounts filters virtual/snap mounts, unescapes spaces and deduplicates devices', () => {
    const mounts = [
        'tmpfs /run tmpfs rw 0 0',
        'rootfs / rootfs rw 0 0',
        '/dev/nvme0n1p2 / btrfs rw,subvol=/@ 0 0',
        '/dev/nvme0n1p2 /home btrfs rw,subvol=/@home 0 0',
        '/dev/nvme0n1p2 /var/log btrfs rw,subvol=/@log 0 0',
        '/dev/nvme0n1p1 /boot/efi vfat rw 0 0',
        '/dev/sdb1 /mnt/Big\\040Data xfs rw 0 0',
        '/dev/sdc1 /run/media/user/usb exfat rw 0 0',
        '/dev/loop0 /snap/core24/1643 squashfs ro 0 0',
        '/dev/nvme0n1p2 /var/lib/docker/overlay2/abc ext4 rw 0 0',
        'overlay /var/lib/docker/overlay2/abc/merged overlay rw 0 0',
        'tank/models /tank/models zfs rw 0 0',
        'proc /proc proc rw 0 0',
        'efivarfs /sys/firmware/efi/efivars efivarfs rw 0 0',
    ].join('\n');
    assert.deepEqual(parseProcMounts(mounts), [
        { source: '/dev/nvme0n1p2', mount: '/', fsType: 'btrfs' },
        { source: '/dev/nvme0n1p1', mount: '/boot/efi', fsType: 'vfat' },
        { source: '/dev/sdb1', mount: '/mnt/Big Data', fsType: 'xfs' },
        { source: '/dev/sdc1', mount: '/run/media/user/usb', fsType: 'exfat' },
        { source: 'tank/models', mount: '/tank/models', fsType: 'zfs' },
    ]);
    // Container root overlay is kept while nested overlays are ignored.
    assert.deepEqual(parseProcMounts('overlay / overlay rw 0 0\noverlay /sub overlay rw 0 0\n'), [
        { source: 'overlay', mount: '/', fsType: 'overlay' },
    ]);
    assert.deepEqual(parseProcMounts(null), []);
});
test('parseMacOsDf keeps local disk partitions and skips internal APFS system volumes', () => {
    const df = [
        'Filesystem     1024-blocks      Used Available Capacity  Mounted on',
        '/dev/disk3s1s1   971350180  10500000 450000000     3%    /',
        'devfs                  200       200         0   100%    /dev',
        '/dev/disk3s6     971350180   2097152 450000000     1%    /System/Volumes/VM',
        '/dev/disk3s5     971350180 500000000 450000000    53%    /System/Volumes/Data',
        '/dev/disk4s1    1953525164 400000000 1553525164   21%    /Volumes/Scratch Disk',
        'map auto_home            0         0         0   100%    /System/Volumes/Data/home',
    ].join('\n');
    assert.deepEqual(parseMacOsDf(df), [
        { source: '/dev/disk3s1s1', mount: '/', fsType: null },
        { source: '/dev/disk4s1', mount: '/Volumes/Scratch Disk', fsType: null },
    ]);
    assert.deepEqual(parseMacOsDf(null), []);
});
test('parseNvidiaSmi reads single/multi GPUs, unified memory N/A and clamps ranges', () => {
    const smi = [
        '0, NVIDIA GeForce RTX 4090, 35, 12288, 24564, 52',
        '1, NVIDIA GB10, 120, [N/A], [Not Supported], 48',
        '2, Broken Card, [N/A], [N/A], [N/A], [N/A]',
        '3, Card, Rev 2, 10, 1024, 4096, 61.6',
    ].join('\n');
    assert.deepEqual(parseNvidiaSmi(smi), [
        {
            name: 'NVIDIA GeForce RTX 4090',
            utilization: 0.35,
            memory: { totalBytes: 24564 * MIB, availableBytes: (24564 - 12288) * MIB },
            temperatureC: 52,
        },
        { name: 'NVIDIA GB10', utilization: 1, memory: null, temperatureC: 48 },
        {
            name: 'Card, Rev 2',
            utilization: 0.1,
            memory: { totalBytes: 4096 * MIB, availableBytes: 3072 * MIB },
            temperatureC: 62,
        },
    ]);
    assert.deepEqual(parseNvidiaSmi(null), []);
    const smiWithPower = [
        '0, NVIDIA GeForce RTX 5090, 39, 7155, 32607, 44.71, 170.29',
        '1, NVIDIA GB10, 50, [N/A], [Not Supported], 48, [N/A]',
        '2, Card, Rev 2, 10, 1024, 4096, 61.6, 45.24',
    ].join('\n');
    assert.deepEqual(parseNvidiaSmi(smiWithPower), [
        {
            name: 'NVIDIA GeForce RTX 5090',
            utilization: 0.39,
            memory: { totalBytes: 32607 * MIB, availableBytes: (32607 - 7155) * MIB },
            temperatureC: 45,
            powerWatts: 170.3,
        },
        { name: 'NVIDIA GB10', utilization: 0.5, memory: null, temperatureC: 48 },
        {
            name: 'Card, Rev 2',
            utilization: 0.1,
            memory: { totalBytes: 4096 * MIB, availableBytes: 3072 * MIB },
            temperatureC: 62,
            powerWatts: 45.2,
        },
    ]);
});
test('parseMacOsGpus reads Apple Silicon and discrete macOS IOAccelerator entries', () => {
    const ioreg = [
        '+-o AGXAccelerator  <class AGXAcceleratorG14X, id 0x100000412>',
        '    {',
        '      "model" = "Apple M2 Max"',
        '      "PerformanceStatistics" = {"Device Utilization %"=28,"In use system memory"=1073741824}',
        '    }',
        '+-o AMDRadeonX6000  <class AMDRadeonX6000, id 0x100000499>',
        '    {',
        '      "model" = "AMD Radeon Pro 5500M"',
        '      "VRAM,totalMB" = 8192',
        '      "PerformanceStatistics" = {"Device Utilization %"=64,"vramUsedBytes"=2147483648}',
        '    }',
    ].join('\n');
    assert.deepEqual(parseMacOsGpus(ioreg), [
        { name: 'Apple M2 Max', utilization: 0.28, memory: null, temperatureC: null },
        {
            name: 'AMD Radeon Pro 5500M',
            utilization: 0.64,
            memory: { totalBytes: 8192 * MIB, availableBytes: 8192 * MIB - 2 * GB },
            temperatureC: null,
        },
    ]);
    assert.deepEqual(parseMacOsGpus(null), []);
});
test('readLinuxDrmGpus reads AMD sysfs metrics, skips NVIDIA and skips headless BMC VGA', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-drm-'));
    try {
        const write = (rel, value) => {
            const full = path.join(tmp, rel);
            fs.mkdirSync(path.dirname(full), { recursive: true });
            fs.writeFileSync(full, value);
        };
        // card0: NVIDIA (skipped to avoid duplicating nvidia-smi)
        write('card0/device/uevent', 'DRIVER=nvidia\n');
        write('card0/device/gpu_busy_percent', '50\n');
        // card1: AMD GPU with busy%, VRAM, hwmon temperature
        write('card1/device/uevent', 'DRIVER=amdgpu\n');
        write('card1/device/vendor', '0x1002\n');
        write('card1/device/gpu_busy_percent', '42\n');
        write('card1/device/mem_info_vram_total', String(8 * GB));
        write('card1/device/mem_info_vram_used', String(2 * GB));
        write('card1/device/hwmon/hwmon3/temp1_input', '63400\n');
        write('card1/device/hwmon/hwmon3/power1_average', '185400000\n');
        // card2: BMC VGA without busy% or VRAM (skipped)
        write('card2/device/uevent', 'DRIVER=ast\n');
        // card10: AMD discrete GPU with explicit product_name (numeric sort after card1)
        write('card10/device/uevent', 'DRIVER=amdgpu\n');
        write('card10/device/product_name', 'AMD Radeon RX 7900 XTX\n');
        write('card10/device/gpu_busy_percent', '85\n');
        // connector symlink/entry (ignored)
        fs.mkdirSync(path.join(tmp, 'card1-DP-1'), { recursive: true });
        fs.mkdirSync(path.join(tmp, 'renderD128'), { recursive: true });
        assert.deepEqual(readLinuxDrmGpus(tmp), [
            {
                name: 'AMD GPU',
                utilization: 0.42,
                memory: { totalBytes: 8 * GB, availableBytes: 6 * GB },
                temperatureC: 63,
                powerWatts: 185.4,
            },
            { name: 'AMD Radeon RX 7900 XTX', utilization: 0.85, memory: null, temperatureC: null },
        ]);
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
test('Linux host health enumerates all partitions (redacting homedir) and combines NVIDIA + DRM GPUs', async () => {
    const sizes = {
        '/home/fixture': { bsize: 4096, blocks: 1000, bavail: 400 },
        '/': { bsize: 4096, blocks: 2000, bavail: 1000 },
        '/boot/efi': { bsize: 4096, blocks: 100, bavail: 90 },
        '/home/fixture/models': { bsize: 4096, blocks: 5000, bavail: 500 },
        '/mnt/data': { bsize: 4096, blocks: 4000, bavail: 2000 },
    };
    const fake = fakeDeps({
        readMounts: () => [
            '/dev/sda2 / ext4 rw 0 0',
            '/dev/sda1 /boot/efi vfat rw 0 0',
            '/dev/sdb1 /mnt/data xfs rw 0 0',
            '/dev/sdc1 /home/fixture/models ext4 rw 0 0',
            '/dev/sdd1 /unreadable ext4 rw 0 0',
        ].join('\n'),
        statfs: target => sizes[target] ?? null,
        execCommand: async (file) => file === 'nvidia-smi'
            ? '0, NVIDIA RTX 5090, 75, 16384, 32768, 67\n'
            : null,
        readDrmGpus: () => [{ name: 'AMD GPU', utilization: 0.05, memory: null, temperatureC: 45 }],
    });
    const health = await createHostHealth(fake.deps).read();
    assert.deepEqual(health.disks, [
        { path: '/', fsType: 'ext4', totalBytes: 4096 * 2000, availableBytes: 4096 * 1000 },
        { path: '/boot/efi', fsType: 'vfat', totalBytes: 4096 * 100, availableBytes: 4096 * 90 },
        { path: '/mnt/data', fsType: 'xfs', totalBytes: 4096 * 4000, availableBytes: 4096 * 2000 },
        { path: '~/models', fsType: 'ext4', totalBytes: 4096 * 5000, availableBytes: 4096 * 500 },
    ]);
    assert.deepEqual(health.gpus, [
        {
            name: 'NVIDIA RTX 5090',
            utilization: 0.75,
            memory: { totalBytes: 32768 * MIB, availableBytes: 16384 * MIB },
            temperatureC: 67,
        },
        { name: 'AMD GPU', utilization: 0.05, memory: null, temperatureC: 45 },
    ]);
});
test('macOS host health reads partitions from df and GPUs from ioreg', async () => {
    const fake = fakeDeps({
        platform: 'darwin',
        statfs: target => target === '/Volumes/Work'
            ? { bsize: 4096, blocks: 500, bavail: 100 }
            : { bsize: 4096, blocks: 1000, bavail: 500 },
        execCommand: async (file) => {
            if (file === 'df') {
                return [
                    'Filesystem 1024-blocks Used Available Capacity Mounted on',
                    '/dev/disk3s1s1 1000 500 500 50% /',
                    '/dev/disk4s1 500 400 100 80% /Volumes/Work',
                ].join('\n');
            }
            if (file === 'ioreg') {
                return '+-o AGXAccelerator <class AGX>\n"model" = "Apple M3 Pro"\n"PerformanceStatistics" = {"Device Utilization %"=19}\n';
            }
            return null;
        },
    });
    const health = await createHostHealth(fake.deps).read();
    assert.deepEqual(health.disks, [
        { path: '/', fsType: null, totalBytes: 4096 * 1000, availableBytes: 4096 * 500 },
        { path: '/Volumes/Work', fsType: null, totalBytes: 4096 * 500, availableBytes: 4096 * 100 },
    ]);
    assert.deepEqual(health.gpus, [
        { name: 'Apple M3 Pro', utilization: 0.19, memory: null, temperatureC: null },
    ]);
});
test('default dependencies read this machine without throwing', async () => {
    const monitor = createHostHealth(defaultHostHealthDeps);
    try {
        const health = await monitor.read();
        assert.ok(health.cpu.cores > 0);
        assert.ok(health.memory.totalBytes > 0);
        assert.ok(health.memory.availableBytes >= 0 && health.memory.availableBytes <= health.memory.totalBytes);
        assert.equal(health.platform, process.platform);
        assert.ok(health.disk === null || health.disk.totalBytes > 0);
        assert.ok(Array.isArray(health.disks));
        for (const d of health.disks) {
            assert.ok(typeof d.path === 'string' && d.path.length > 0);
            assert.ok(d.totalBytes > 0 && d.availableBytes >= 0 && d.availableBytes <= d.totalBytes);
        }
        assert.ok(Array.isArray(health.gpus));
        for (const g of health.gpus) {
            assert.ok(g.utilization === null || (g.utilization >= 0 && g.utilization <= 1));
            assert.ok(g.memory === null || (g.memory.totalBytes > 0 && g.memory.availableBytes >= 0));
        }
        assert.equal(typeof health.activity?.known, 'boolean');
        if (health.activity?.known)
            assert.equal(typeof health.ownerBusy, 'boolean');
    }
    finally {
        monitor.close();
    }
});
test('parseLoginctlSession and parseIdleMillisToSeconds parse idle hints and tolerate non-graphical or missing output', () => {
    const nowMs = 1_700_000_600_000;
    const idleSinceUsec = (nowMs - 420_500) * 1000;
    const idleSession = [
        'Seat=seat0',
        'Type=wayland',
        'Class=user',
        'Active=yes',
        'IdleHint=yes',
        `IdleSinceHint=${idleSinceUsec}`,
        'LockedHint=no',
    ].join('\n');
    assert.deepEqual(parseLoginctlSession(idleSession, nowMs), {
        graphical: true, active: true, idleHint: true, idleSeconds: 420, locked: false,
    });
    // IdleHint=no does not fabricate idleSeconds=0 (inhibitors on desktop keep IdleHint=no).
    const activeSession = 'Seat=seat0\nType=wayland\nClass=user\nActive=yes\nIdleHint=no\nIdleSinceHint=0\nLockedHint=no\n';
    assert.deepEqual(parseLoginctlSession(activeSession, nowMs), {
        graphical: true, active: true, idleHint: false, idleSeconds: null, locked: false,
    });
    const ttySession = 'Seat=seat0\nType=tty\nClass=user\nActive=yes\nIdleHint=yes\nIdleSinceHint=1000\n';
    assert.equal(parseLoginctlSession(ttySession, nowMs)?.graphical, false);
    assert.equal(parseLoginctlSession('', nowMs), null);
    assert.equal(parseLoginctlSession(null, nowMs), null);
    assert.equal(parseIdleMillisToSeconds('t 125400\n'), 125);
    assert.equal(parseIdleMillisToSeconds('u 5900\n'), 5);
    assert.equal(parseIdleMillisToSeconds('42999\n'), 42);
    assert.equal(parseIdleMillisToSeconds('Call failed: not supported'), null);
    assert.equal(parseIdleMillisToSeconds(null), null);
});
test('parseNvidiaSmiPids and detectFullscreenOrGame classify games without leaking titles or cmdlines', () => {
    const nvidiaPids = [
        '    Processes',
        '        Process ID                        : 5780',
        '            Type                          : C+G',
        '            Name                          : /usr/bin/kwin_wayland',
        '            Used GPU Memory               : 182 MiB',
        '        Process ID                        : 6680',
        '            Type                          : G',
        '            Name                          : /opt/google/chrome/chrome --type=gpu-process --user-data-dir=/secret',
        '            Used GPU Memory               : 502 MiB',
        '        Process ID                        : 9001',
        '            Type                          : C',
        '            Name                          : /usr/bin/python3 train.py --secret-flag',
        '            Used GPU Memory               : 20480 MiB',
        '        Process ID                        : 9002',
        '            Type                          : G',
        '            Name                          : /usr/bin/mpv-or-obs',
        '            Used GPU Memory               : 400 MiB',
        '        Process ID                        : 18571',
        '            Type                          : G',
        '            Name                          : C:\\windows\\system32\\explorer.exe',
        '            Used GPU Memory               : 6 MiB',
    ].join('\n');
    assert.equal(parseNvidiaSmiPids(nvidiaPids).length, 5);
    // Desktop shell, browser GPU helper, pure compute CUDA job, sub-512 MiB graphics app, and Wine explorer do not trigger.
    const quietPs = [
        '[oom_reaper]',
        '/home/u/.local/share/Steam/steamrt64/steam',
        './steamwebhelper',
        '/usr/lib/firefox/firefox -contentproc -parentBuildID 123',
        'rg /usr/bin/gamescope',
        'grep reaper SteamLaunch',
    ].join('\n');
    assert.deepEqual(detectFullscreenOrGame(quietPs, nvidiaPids), { fullscreenOrGame: false, checked: true });
    // Non-allowlisted graphics app >= 512 MiB triggers gpu-process (no process path leaked).
    const gamePids = nvidiaPids + '\n' + [
        '        Process ID                        : 3561214',
        '            Type                          : C+G',
        '            Name                          : C:\\Games\\Secret Title\\Game.exe',
        '            Used GPU Memory               : 3178 MiB',
    ].join('\n');
    const gpuHit = detectFullscreenOrGame(quietPs, gamePids);
    assert.deepEqual(gpuHit, { fullscreenOrGame: true, reason: 'gpu-process', checked: true });
    assert.doesNotMatch(JSON.stringify(gpuHit), /Secret Title|Game\.exe/);
    // Steam reaper SteamLaunch takes precedence as steam-game; gamescope takes precedence over both.
    const steamPs = `${quietPs}\n/home/u/.local/share/Steam/steamrt64/reaper SteamLaunch AppId=12345 -- proton run\n`;
    assert.deepEqual(detectFullscreenOrGame(steamPs, gamePids), { fullscreenOrGame: true, reason: 'steam-game', checked: true });
    assert.deepEqual(detectFullscreenOrGame(`${steamPs}/usr/bin/gamescope -f\n`, gamePids), {
        fullscreenOrGame: true, reason: 'gamescope', checked: true,
    });
    assert.deepEqual(detectFullscreenOrGame(null, null), { fullscreenOrGame: false, checked: false });
});
test('deriveOwnerBusy applies the 5-minute idle, locked, or fullscreenOrGame rule and omits when unknown', () => {
    assert.equal(deriveOwnerBusy({ known: false }), undefined);
    assert.equal(deriveOwnerBusy({ known: true, idleSeconds: 0, fullscreenOrGame: false }), true);
    assert.equal(deriveOwnerBusy({ known: true, idleSeconds: 299, fullscreenOrGame: false }), true);
    assert.equal(deriveOwnerBusy({ known: true, idleSeconds: 300, fullscreenOrGame: false }), false);
    assert.equal(deriveOwnerBusy({ known: true, locked: true, fullscreenOrGame: false }), false);
    assert.equal(deriveOwnerBusy({ known: true, locked: true, idleSeconds: 10, fullscreenOrGame: false }), false);
    assert.equal(deriveOwnerBusy({ known: true, locked: true, fullscreenOrGame: true, reason: 'steam-game' }), true);
    assert.equal(deriveOwnerBusy({ known: true, idleSeconds: 3600, fullscreenOrGame: true, reason: 'steam-game' }), true);
    assert.equal(deriveOwnerBusy({ known: true, fullscreenOrGame: true, reason: 'gamescope' }), true);
});
test('createWaylandIdleMonitor speaks ext_idle_notifier_v1 over a Unix socket and degrades on error', async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-wl-'));
    const sockPath = path.join(tmp, 'wayland-0');
    const wlMsg = (objId, opcode, payload = Buffer.alloc(0)) => {
        const b = Buffer.allocUnsafe(8 + payload.length);
        b.writeUInt32LE(objId, 0);
        b.writeUInt32LE((((8 + payload.length) << 16) | opcode) >>> 0, 4);
        payload.copy(b, 8);
        return b;
    };
    const wlGlobal = (name, iface, ver) => {
        const s = Buffer.from(iface + '\0', 'utf8');
        const pad = (4 - (s.length % 4)) % 4;
        const p = Buffer.alloc(8 + s.length + pad + 4);
        p.writeUInt32LE(name, 0);
        p.writeUInt32LE(s.length, 4);
        s.copy(p, 8);
        p.writeUInt32LE(ver, 8 + s.length + pad);
        return wlMsg(2, 0, p);
    };
    let clientSock = null;
    let destroyedProbe = false;
    let boundReady;
    const ready = new Promise(resolve => { boundReady = resolve; });
    const server = net.createServer(sock => {
        clientSock = sock;
        let buf = Buffer.alloc(0);
        sock.on('data', chunk => {
            buf = Buffer.concat([buf, chunk]);
            while (buf.length >= 8) {
                const objId = buf.readUInt32LE(0);
                const word = buf.readUInt32LE(4);
                const size = word >>> 16;
                const opcode = word & 0xffff;
                if (buf.length < size)
                    break;
                buf = buf.subarray(size);
                if (objId === 1 && opcode === 0) { // sync -> advertise globals + callback.done
                    sock.write(Buffer.concat([
                        wlGlobal(11, 'wl_seat', 7),
                        wlGlobal(21, 'ext_idle_notifier_v1', 2),
                        wlMsg(3, 0, Buffer.alloc(4)),
                    ]));
                }
                else if (objId === 5 && opcode === 2) {
                    boundReady();
                }
                else if (objId === 7 && opcode === 0) {
                    destroyedProbe = true;
                }
            }
        });
    });
    await new Promise(resolve => server.listen(sockPath, resolve));
    let nowMs = 1_000_000;
    const monitor = createWaylandIdleMonitor(() => sockPath, () => nowMs, 2000);
    t.after(async () => {
        monitor.close();
        clientSock?.destroy();
        await new Promise(resolve => server.close(() => resolve()));
        fs.rmSync(tmp, { recursive: true, force: true });
    });
    await ready;
    // Warming up before any event -> unknown (null).
    assert.equal(monitor.read(), null);
    // Startup probe sees resumed -> immediately active (0s) and destroys the 0ms probe.
    clientSock.write(wlMsg(7, 1));
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(monitor.read(), 0);
    assert.equal(destroyedProbe, true);
    // Main notification idles -> idleSeconds advances from 2s with clock.
    nowMs += 10_000;
    clientSock.write(wlMsg(6, 0));
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(monitor.read(), 2);
    nowMs += 305_000;
    assert.equal(monitor.read(), 307);
    // Resumed -> back to 0s.
    clientSock.write(wlMsg(6, 1));
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(monitor.read(), 0);
});
test('createWaylandIdleMonitor enforces wire guards, handles >64 KiB valid bursts, reconnects, and clears unsupported', async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-wl-guards-'));
    const wlMsg = (objId, opcode, payload = Buffer.alloc(0)) => {
        const b = Buffer.allocUnsafe(8 + payload.length);
        b.writeUInt32LE(objId, 0);
        b.writeUInt32LE((((8 + payload.length) << 16) | opcode) >>> 0, 4);
        payload.copy(b, 8);
        return b;
    };
    const wlGlobal = (name, iface, ver) => {
        const s = Buffer.from(iface + '\0', 'utf8');
        const pad = (4 - (s.length % 4)) % 4;
        const p = Buffer.alloc(8 + s.length + pad + 4);
        p.writeUInt32LE(name, 0);
        p.writeUInt32LE(s.length, 4);
        s.copy(p, 8);
        p.writeUInt32LE(ver, 8 + s.length + pad);
        return wlMsg(2, 0, p);
    };
    const waitClose = (sock) => new Promise((resolve, reject) => {
        if (sock.destroyed) {
            resolve();
            return;
        }
        const timer = setTimeout(() => reject(new Error('socket did not close')), 2000);
        sock.once('close', () => { clearTimeout(timer); resolve(); });
    });
    const servers = [];
    const sockets = new Set();
    const startServer = async (sockPath, onSync, onBind) => {
        let connections = 0;
        const server = net.createServer(sock => {
            const idx = ++connections;
            sockets.add(sock);
            sock.on('close', () => sockets.delete(sock));
            let buf = Buffer.alloc(0);
            sock.on('data', chunk => {
                buf = Buffer.concat([buf, chunk]);
                while (buf.length >= 8) {
                    const objId = buf.readUInt32LE(0);
                    const word = buf.readUInt32LE(4);
                    const size = word >>> 16;
                    const opcode = word & 0xffff;
                    if (size < 8 || buf.length < size)
                        break;
                    buf = buf.subarray(size);
                    if (objId === 1 && opcode === 0)
                        onSync(sock, idx);
                    else if (objId === 5 && (opcode === 1 || opcode === 2))
                        onBind?.(sock, idx);
                }
            });
        });
        await new Promise(resolve => server.listen(sockPath, resolve));
        servers.push(server);
        return { connections: () => connections };
    };
    const monitors = [];
    t.after(async () => {
        for (const m of monitors)
            m.close();
        for (const s of sockets)
            s.destroy();
        await Promise.all(servers.map(s => new Promise(resolve => s.close(() => resolve()))));
        fs.rmSync(tmp, { recursive: true, force: true });
    });
    // 1. Valid >64 KiB burst of globals succeeds, then size<8 frame disconnects cleanly without hanging.
    {
        const sockPath = path.join(tmp, 'wl-burst-and-short');
        let activeSock = null;
        let bound;
        const ready = new Promise(resolve => { bound = resolve; });
        await startServer(sockPath, sock => {
            activeSock = sock;
            // >70 KiB burst of valid wl_registry.global messages before callback.done.
            const paddingGlobals = Array.from({ length: 1600 }, (_, i) => wlGlobal(100 + i, `zwp_dummy_protocol_v1_${i}`, 1));
            const burst = Buffer.concat([...paddingGlobals, wlGlobal(11, 'wl_seat', 7), wlGlobal(21, 'ext_idle_notifier_v1', 2), wlMsg(3, 0, Buffer.alloc(4))]);
            assert.ok(burst.length > 64 * 1024);
            sock.write(burst);
        }, () => bound());
        const mon = createWaylandIdleMonitor(() => sockPath, () => 1_000_000, 2000);
        monitors.push(mon);
        await ready;
        activeSock.write(wlMsg(7, 1));
        await new Promise(resolve => setTimeout(resolve, 25));
        assert.equal(mon.read(), 0, '>64 KiB valid global burst parses cleanly');
        // Malformed frame with size=0 (< 8) must disconnect rather than looping forever.
        const bad = Buffer.alloc(8);
        bad.writeUInt32LE(6, 0);
        bad.writeUInt32LE(0, 4);
        const closed = waitClose(activeSock);
        activeSock.write(bad);
        await closed;
        assert.equal(mon.read(), null);
    }
    // 2. Legal large partial frame (65532 B header, 40 KiB sent first) waits rather than disconnecting.
    {
        const sockPath = path.join(tmp, 'wl-large-partial');
        let activeSock = null;
        let bound;
        const ready = new Promise(resolve => { bound = resolve; });
        await startServer(sockPath, sock => {
            activeSock = sock;
            sock.write(Buffer.concat([wlGlobal(11, 'wl_seat', 7), wlGlobal(21, 'ext_idle_notifier_v1', 2), wlMsg(3, 0, Buffer.alloc(4))]));
        }, () => bound());
        const mon = createWaylandIdleMonitor(() => sockPath, () => 1_000_000, 2000);
        monitors.push(mon);
        await ready;
        // Header advertises a legal 65532-byte frame (uint16 max <= 65535); send 40 KiB first.
        const partial = Buffer.alloc(40 * 1024);
        partial.writeUInt32LE(99, 0);
        partial.writeUInt32LE((65532 << 16) >>> 0, 4);
        activeSock.write(partial);
        await new Promise(resolve => setTimeout(resolve, 25));
        assert.equal(activeSock.destroyed, false, '40 KiB of a 65532 B partial frame stays connected waiting for remainder');
        // Finish the remaining bytes followed by probe resumed -> parsed cleanly.
        activeSock.write(Buffer.concat([Buffer.alloc(65532 - partial.length), wlMsg(7, 1)]));
        await new Promise(resolve => setTimeout(resolve, 25));
        assert.equal(mon.read(), 0, 'completed 65532 B frame yields cleanly to following events');
    }
    // 3. wl_display.error disconnects cleanly, and close -> reconnect recovers after 10 s backoff
    //    (also covers deferred socket appearance when resolveSocketPath starts as null).
    {
        const sockPath = path.join(tmp, 'wl-err-reconnect');
        let activePath = null;
        let nowMs = 1_000_000;
        const socks = [];
        let bindCount = 0;
        let waitBind;
        let boundPromise = new Promise(resolve => { waitBind = resolve; });
        const srv = await startServer(sockPath, sock => {
            socks.push(sock);
            sock.write(Buffer.concat([wlGlobal(11, 'wl_seat', 7), wlGlobal(21, 'ext_idle_notifier_v1', 2), wlMsg(3, 0, Buffer.alloc(4))]));
        }, () => { bindCount++; waitBind(); });
        // Start with no socket yet (simulates systemd user service booting before graphical session).
        const mon = createWaylandIdleMonitor(() => activePath, () => nowMs, 2000);
        monitors.push(mon);
        assert.equal(mon.read(), null);
        assert.equal(srv.connections(), 0);
        // Socket appears after 11 s -> monitor connects lazily on read().
        activePath = sockPath;
        nowMs += 11_000;
        assert.equal(mon.read(), null);
        await boundPromise;
        assert.equal(srv.connections(), 1);
        // wl_display.error (object 1, opcode 0) disconnects cleanly.
        const errClosed = waitClose(socks[0]);
        socks[0].write(wlMsg(1, 0, Buffer.alloc(12)));
        await errClosed;
        assert.equal(mon.read(), null);
        // Reconnect after 10 s backoff, then verify server close -> reconnect recovers too.
        boundPromise = new Promise(resolve => { waitBind = resolve; });
        nowMs += 11_000;
        mon.read();
        await boundPromise;
        assert.equal(srv.connections(), 2);
        const dropClosed = waitClose(socks[1]);
        socks[1].destroy();
        await dropClosed;
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(mon.read(), null);
        boundPromise = new Promise(resolve => { waitBind = resolve; });
        nowMs += 11_000;
        mon.read();
        await boundPromise;
        assert.equal(srv.connections(), 3);
        assert.equal(bindCount, 6, 'each of the 3 connections registers both the 2s notification and the 0ms probe');
        socks[2].write(wlMsg(7, 1));
        await new Promise(resolve => setTimeout(resolve, 25));
        assert.equal(mon.read(), 0);
    }
    // 4. Missing globals marks socket unsupported (suppressed for 5 min on same socket,
    //    retried after 5 min, and cleared immediately on a new socket path/inode).
    {
        const sockA = path.join(tmp, 'wl-unsup-a');
        const sockB = path.join(tmp, 'wl-unsup-b');
        let activePath = sockA;
        let nowMs = 1_000_000;
        const closedA = [];
        const srvA = await startServer(sockA, sock => {
            closedA.push(waitClose(sock));
            // Advertise wl_seat only (no ext_idle_notifier_v1).
            sock.write(Buffer.concat([wlGlobal(11, 'wl_seat', 7), wlMsg(3, 0, Buffer.alloc(4))]));
        });
        let boundB;
        const readyB = new Promise(resolve => { boundB = resolve; });
        let sockBConn = null;
        const srvB = await startServer(sockB, sock => {
            sockBConn = sock;
            sock.write(Buffer.concat([wlGlobal(11, 'wl_seat', 7), wlGlobal(21, 'ext_idle_notifier_v1', 2), wlMsg(3, 0, Buffer.alloc(4))]));
        }, () => boundB());
        const mon = createWaylandIdleMonitor(() => activePath, () => nowMs, 2000);
        monitors.push(mon);
        await new Promise(resolve => setTimeout(resolve, 40));
        await closedA[0];
        assert.equal(srvA.connections(), 1);
        // Same socket within 5 min: suppressed even after 10 s reconnect window.
        nowMs += 30_000;
        assert.equal(mon.read(), null);
        await new Promise(resolve => setTimeout(resolve, 25));
        assert.equal(srvA.connections(), 1, 'unsupported socket is not hammered within 5 min');
        // Same socket after 5 min: retries once.
        nowMs += 5 * 60_000;
        assert.equal(mon.read(), null);
        await new Promise(resolve => setTimeout(resolve, 40));
        await closedA[1];
        assert.equal(srvA.connections(), 2, 'unsupported socket retries after 5 min backoff');
        // New socket path/inode clears unsupported immediately (after 10 s connect backoff).
        activePath = sockB;
        nowMs += 11_000;
        mon.read();
        await readyB;
        assert.equal(srvB.connections(), 1);
        sockBConn.write(wlMsg(7, 1));
        await new Promise(resolve => setTimeout(resolve, 25));
        assert.equal(mon.read(), 0);
    }
});
test('in-flight sample is shared past SHARE_MS without overlapping samples, and Wayland monitor is created lazily', async () => {
    let monitorCreations = 0;
    let releaseExec;
    let execCalls = 0;
    const fake = fakeDeps({
        createWaylandIdleMonitor: () => { monitorCreations++; return { read: () => 5, close() { } }; },
        execCommand: async (file) => {
            if (file === 'ps') {
                execCalls++;
                await new Promise(resolve => { releaseExec = resolve; });
                return '/bin/bash\n';
            }
            return null;
        },
    });
    const health = createHostHealth(fake.deps);
    assert.equal(monitorCreations, 0, 'Wayland monitor is not created until first read()');
    const first = health.read();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(monitorCreations, 1, 'first read initializes Wayland monitor lazily');
    // Advance clock well past SHARE_MS (2000 ms) while first sample is still in flight.
    fake.clock.now += 5000;
    const second = health.read();
    assert.equal(second, first, 'in-flight sample is shared even past SHARE_MS');
    assert.equal(execCalls, 1, 'no overlapping sample started');
    releaseExec();
    const res = await first;
    assert.equal(await second, res);
    // Cache window starts from settlement: 1000 ms later is still cached; +1000 ms expires.
    fake.clock.now += 1000;
    assert.equal(await health.read(), res);
    fake.clock.now += 1000;
    const third = health.read();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(execCalls, 2);
    releaseExec();
    assert.notEqual(await third, res);
});
test('a hanging probe settles at sampleTimeoutMs, clears shared, and a later read starts fresh', async () => {
    let hang = true;
    let psCalls = 0;
    const fake = fakeDeps({
        sampleTimeoutMs: 50,
        execCommand: async (file) => {
            if (file === 'ps') {
                psCalls++;
                if (hang)
                    return new Promise(() => { });
                return '/bin/bash\n';
            }
            return null;
        },
    });
    const health = createHostHealth(fake.deps);
    // Keep Node 22's event loop ref'd while awaiting read()'s unref'd deadline against a handle-less fake promise.
    const keepAlive = setTimeout(() => { }, 2000);
    try {
        await assert.rejects(health.read(), /timed out/);
    }
    finally {
        clearTimeout(keepAlive);
    }
    assert.equal(psCalls, 1);
    hang = false;
    const recovered = await health.read();
    assert.equal(psCalls, 2, 'later read after expiry starts a fresh sample');
    assert.equal(recovered.cpu.cores, 2);
    assert.deepEqual(recovered.activity, { known: false });
});
test('defaultHostHealthDeps.execCommand SIGKILLs and settles when a child ignores SIGTERM', async () => {
    const started = Date.now();
    const out = await defaultHostHealthDeps.execCommand(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], 100);
    const elapsed = Date.now() - started;
    assert.equal(out, null);
    assert.ok(elapsed < 3000, `hard deadline settled in ${elapsed}ms`);
});
test('createSessionBrowseHandlers initializes hostHealth lazily and accepts injected hostHealthDeps', async () => {
    let monitorCreations = 0;
    const fake = fakeDeps({
        createWaylandIdleMonitor: () => { monitorCreations++; return { read: () => 45, close() { } }; },
        execCommand: async (file) => file === 'ps' ? '/bin/bash\n' : null,
    });
    const catalog = {
        buildSessionCatalog: () => ({
            active: [], children: [], previous: [], list: [], byPath: new Map(),
            deferred: [], indexing: false, discoveryTruncated: false, discoverySkipped: 0,
        }),
    };
    const handlers = createSessionBrowseHandlers({
        catalog,
        hibernated: () => new Map(),
        privateUnlocked: () => false,
        hostHealthDeps: fake.deps,
    });
    assert.equal(monitorCreations, 0, 'constructing browse handlers does not probe hostHealth or Wayland');
    let body = null;
    const req = {};
    const res = {
        json(payload) { body = payload; return res; },
        status() { return res; },
    };
    await handlers.hostHealth(req, res, () => { });
    assert.equal(monitorCreations, 1, 'first /api/host/health request initializes hostHealth lazily');
    assert.deepEqual(body?.['activity'], { known: true, idleSeconds: 45, fullscreenOrGame: false });
    assert.equal(body?.['ownerBusy'], true);
});
test('activity probes fall back from loginctl to Wayland/D-Bus/xprintidle, honor LockedHint, and degrade on failures', async () => {
    // 1. Desktop with loginctl IdleHint=no, Wayland idle=12s, and Steam game running -> ownerBusy: true.
    const busy = fakeDeps({
        execCommand: async (file, args) => {
            if (file === 'nvidia-smi' && args[0]?.startsWith('--query-gpu')) {
                return '0, NVIDIA GeForce RTX 5090, 42, 8192, 32607, 51, 210.4\n';
            }
            if (file === 'nvidia-smi' && args.includes('PIDS'))
                return 'Processes : None\n';
            if (file === 'loginctl' && args[0] === 'show-seat')
                return '3\n';
            if (file === 'loginctl' && args[0] === 'show-session') {
                return 'Seat=seat0\nType=wayland\nClass=user\nActive=yes\nIdleHint=no\nIdleSinceHint=0\nLockedHint=no\n';
            }
            if (file === 'ps')
                return '/home/u/Steam/reaper SteamLaunch AppId=99 -- proton\n';
            return null;
        },
        createWaylandIdleMonitor: () => ({ read: () => 12, close() { } }),
    });
    const desktopHealth = await createHostHealth(busy.deps).read();
    assert.equal(desktopHealth.gpus[0]?.powerWatts, 210.4);
    assert.deepEqual(desktopHealth.activity, {
        known: true, idleSeconds: 12, fullscreenOrGame: true, reason: 'steam-game',
    });
    assert.equal(desktopHealth.ownerBusy, true);
    // 2. Locked graphical session with no game and unknown idle -> ownerBusy: false.
    const locked = fakeDeps({
        execCommand: async (file, args) => {
            if (file === 'loginctl' && args[0] === 'show-seat')
                return '3\n';
            if (file === 'loginctl' && args[0] === 'show-session') {
                return 'Seat=seat0\nType=wayland\nClass=user\nActive=yes\nIdleHint=no\nIdleSinceHint=0\nLockedHint=yes\n';
            }
            if (file === 'ps')
                return '/bin/bash\n';
            return null;
        },
    });
    const lockedHealth = await createHostHealth(locked.deps).read();
    assert.deepEqual(lockedHealth.activity, { known: true, locked: true, fullscreenOrGame: false });
    assert.equal(lockedHealth.ownerBusy, false);
    // 3. X11 fallback via xprintidle >= 5 min and no game -> ownerBusy: false.
    const x11 = fakeDeps({
        hasX11Display: () => true,
        execCommand: async (file) => file === 'xprintidle' ? '600000\n' : file === 'ps' ? '/bin/bash\n' : null,
    });
    const idleHealth = await createHostHealth(x11.deps).read();
    assert.deepEqual(idleHealth.activity, { known: true, idleSeconds: 600, fullscreenOrGame: false });
    assert.equal(idleHealth.ownerBusy, false);
    // 4. All optional GPU & activity probes throwing/failing degrade to empty/unknown without throwing.
    const failing = fakeDeps({
        hasUserDbus: () => true,
        hasX11Display: () => true,
        readDrmGpus: () => { throw new Error('sysfs unreadable'); },
        createWaylandIdleMonitor: () => { throw new Error('wayland socket refused'); },
        execCommand: async () => { throw new Error('probe timed out'); },
    });
    const degraded = await createHostHealth(failing.deps).read();
    assert.deepEqual(degraded.gpus, []);
    assert.deepEqual(degraded.activity, { known: false });
    assert.equal(degraded.ownerBusy, undefined);
});
