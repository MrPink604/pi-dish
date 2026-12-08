import { record } from '../core/helper-values';
import { ApiHttpError, type ApiRequest } from './api-client';
import { classifyOriginError, type OriginFailure } from './origin-reachability';
import type { EffectiveHost } from './host-catalog';
import type { HostConnectionEvent } from './host-connections';

export interface HostDescriptor {
  readonly hostId: string;
  readonly label: unknown;
  readonly version: unknown;
  readonly capabilities: unknown;
}
/** Source rows remain opaque until the catalog/feature boundary consumes them. */
export interface HostDiscoverySource {
  base?: unknown;
  hostId?: unknown;
  token?: unknown;
  label?: unknown;
}
export interface HostFleet {
  readonly hosts: Record<string, unknown>[];
  readonly selfLabel: unknown;
}
export interface HostDiscoveryOptions {
  request: ApiRequest;
  requestSelf: () => Promise<Response>;
  hosts: () => readonly EffectiveHost[];
  pollableHosts: () => readonly EffectiveHost[];
  sourceFor: (host: Readonly<EffectiveHost>) => HostDiscoverySource | null;
  onSelf: (descriptor: HostDescriptor) => void;
  onSelfFailure?: (failure: OriginFailure | null) => void;
  onFleet: (fleet: HostFleet) => void;
  onIdentified: (host: EffectiveHost, source: HostDiscoverySource, descriptor: HostDescriptor) => void;
  onConnection: (host: Readonly<EffectiveHost>, event: HostConnectionEvent) => void;
  beforeFleetPublish?: () => Promise<void>;
  afterFleet: () => void;
  now?: () => number;
}
const REFRESH_MS = 60000;
export function decodeHostDescriptor(value: unknown): HostDescriptor | null {
  if (!record(value) || typeof value.hostId !== 'string' || !value.hostId) return null;
  return { hostId: value.hostId, label: value.label || null,
    version: value.version || null, capabilities: value.capabilities || null };
}

/** Descriptor requests capture both a routing endpoint and its catalog source. */
export function createHostDiscovery(options: HostDiscoveryOptions) {
  const descriptors = new Map<string, HostDescriptor>();
  const requests = new Map<HostDiscoverySource, { owner: object; done: Promise<void> }>();
  const now = options.now || Date.now;
  let selfSequence = 0;
  let selfFailures = 0, retrySelfAt: number | null = null;
  let fleetSequence = 0;
  let fleetPublication = 0;
  let fleetPending: Promise<void> | null = null;
  let fleetRequestedAt = 0;

  function rememberDescriptor(value: unknown): HostDescriptor | null {
    const descriptor = decodeHostDescriptor(value);
    if (descriptor) descriptors.set(descriptor.hostId, descriptor);
    return descriptor;
  }

  async function loadIdentity(): Promise<void> {
    const sequence = ++selfSequence;
    retrySelfAt = null;
    let descriptor: HostDescriptor | null;
    try {
      // Deliberately separate from routed peer requests: this defines self.
      const response = await options.requestSelf();
      if (!response.ok) throw new ApiHttpError(`HTTP ${response.status}`, response.status);
      descriptor = decodeHostDescriptor(await response.json());
      if (!descriptor) throw new Error('Invalid self host descriptor');
    } catch (error) {
      if (sequence !== selfSequence) return;
      selfFailures++;
      retrySelfAt = now() + Math.min(5000 * 2 ** (selfFailures - 1), REFRESH_MS);
      options.onSelfFailure?.(classifyOriginError(error) ?? 'server');
      return;
    }
    if (sequence !== selfSequence) return;
    selfFailures = 0;
    options.onSelfFailure?.(null);
    options.onSelf(descriptor);
  }

  async function identify(refresh = false): Promise<void> {
    const pending = options.pollableHosts().filter(host => !host.self &&
      (!host.hostId || (host.source === 'user' && (refresh || !descriptors.has(host.hostId)))));
    await Promise.allSettled(pending.map(async host => {
      const captured = Object.freeze({ ...host });
      const source = options.sourceFor(captured);
      if (!source) return;
      const active = requests.get(source);
      if (!refresh && active) { await active.done; return; }
      const sourceFields = { base: source.base, hostId: source.hostId, token: source.token };
      const owner = {};
      let finish!: () => void;
      const done = new Promise<void>(resolve => { finish = resolve; });
      requests.set(source, { owner, done });
      const ownsSource = () => requests.get(source)?.owner === owner && options.sourceFor(captured) === source &&
        source.base === sourceFields.base && source.token === sourceFields.token;
      const owns = () => ownsSource() && source.hostId === sourceFields.hostId && options.hosts().some(current => current.base === captured.base && current.hostId === captured.hostId &&
          current.source === captured.source && current.token === captured.token);
      let applying = false;
      try {
        const response = await options.request(captured, '/api/host', { timeoutMs: 8000 });
        if (!owns()) return;
        if (response.status === 401) { options.onConnection(captured, 'blocked'); return; }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const descriptor = decodeHostDescriptor(await response.json());
        if (!owns() || !descriptor) return;
        descriptors.set(descriptor.hostId, descriptor);
        applying = true;
        options.onIdentified(host, source, descriptor);
        options.onConnection(host, 'success');
      } catch (error) {
        // Publication may have learned a new id before persistence fails. Its own
        // identity update must not hide that failure, while replacement still retires it.
        if (applying ? ownsSource() : owns()) options.onConnection(captured, { type: 'failure', error });
      } finally {
        if (requests.get(source)?.owner === owner) requests.delete(source);
        finish();
      }
    }));
  }

  async function performFleet(sequence: number): Promise<void> {
    try {
      const response = await options.request(null, '/api/hosts', { timeoutMs: 10000 });
      if (!response.ok) return;
      const data: unknown = await response.json();
      if (sequence !== fleetSequence || !record(data) || !Array.isArray(data.hosts)) return;
      await options.beforeFleetPublish?.();
      if (sequence !== fleetSequence) return;
      const rows: unknown[] = data.hosts;
      const hosts = rows.filter(record);
      fleetPublication = sequence;
      options.onFleet({ hosts: hosts.filter(host => !host.self), selfLabel: hosts.find(host => host.self)?.label });
      await identify(fleetPublication > 1);
      // A later failed refresh does not replace this published list, so it must
      // not suppress the UI notification owed by this successful publication.
      if (sequence === fleetPublication) options.afterFleet();
    } catch {} // Missing fleet support and failed refreshes retain the old list.
  }

  async function loadFleet(): Promise<void> {
    fleetRequestedAt = now();
    let work = performFleet(++fleetSequence);
    fleetPending = work;
    try {
      await work;
      // Startup's readiness gate awaits this method. Follow replacements until
      // the current attempt settles; supersession must not open that gate early.
      while (fleetPending && fleetPending !== work) {
        work = fleetPending;
        await work;
      }
    } finally {
      if (fleetPending === work) fleetPending = null;
    }
  }

  function refreshSoon(): void {
    const at = now();
    if (retrySelfAt !== null && at >= retrySelfAt) void loadIdentity();
    if (at - fleetRequestedAt < REFRESH_MS) return;
    void loadFleet();
  }

  return { loadIdentity, loadFleet, identify, refreshSoon, rememberDescriptor,
    descriptor: (hostId: string): HostDescriptor | undefined => descriptors.get(hostId) };
}
