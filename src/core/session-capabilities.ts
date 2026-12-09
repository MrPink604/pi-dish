import type { HarnessId, BridgeCapability, AdvertisedCapabilities, SessionCapabilities, CapabilityContext } from './contracts';
import { getHarness } from './harnesses';

/**
 * What the Prime daemon transport carries for one live root agent. Prime loads
 * no extensions, so this mirrors `PrimeDaemonSession`'s commands, not a bridge
 * claim. Absent: extensionUI, sideChat, fastMode, login, guardedReload,
 * shareSnapshot, and branch (Prime has no `/branch`).
 */
const PRIME_DAEMON_CAPABILITIES: AdvertisedCapabilities = Object.freeze({
  prompt: true, steer: true, followUp: true, abort: true, compact: true,
  models: true, setModel: true, setThinking: true, rename: true, commands: true,
  queueRead: true, queueCancel: true, treeRead: true, treeNavigation: true,
  reload: true,
});

/**
 * What the agy relay advertises in its bridge claim. Fixed: ACP has no pi
 * extension to advertise through, so the relay publishes this exact set.
 * Absent: followUp (a prompt during a turn steers), compact, rename (no ACP
 * method), reload, queue*, tree*, sideChat, fastMode, login, shareSnapshot,
 * guardedReload.
 */
const AGY_ACP_CAPABILITIES: AdvertisedCapabilities = Object.freeze({
  prompt: true, steer: true, abort: true, models: true, setModel: true,
  setThinking: true, commands: true, extensionUI: true, sideChat: true,
});

/**
 * What a bot relay advertises. A bot runs one durable conversation: input
 * starts a run, joins it as a steer, or queues behind it as a follow-up, and
 * Esc aborts it. `images`: it passes attached images on to its model; a relay
 * from before that keeps only the text. `commands`: /retry, which runs the
 * failed or stopped request again. Absent: models and setModel (the model
 * is the bot's registry entry), setThinking, compact (a bot rolls its window
 * over instead), rename (the name is the registry's), reload,
 * queue*, tree*, extensionUI, sideChat, fastMode, shareSnapshot,
 * guardedReload, and login (`botLoginGuidance` says what to do instead).
 * Restart is not a relay's to advertise: pi-dish owns the
 * relay's pane, so a bot restarts like any owned pane, from Bounce agents or
 * when its relay runs another build.
 */
const BOT_CAPABILITIES: AdvertisedCapabilities = Object.freeze({
  prompt: true, steer: true, followUp: true, abort: true, images: true, commands: true,
});

/**
 * How to sign a bot's model in again: a bot holds no sign-in of its own, it
 * uses the credentials of the host its relay runs on. `model` is the bot's
 * `provider/id` selector; `host` names that machine.
 */
function botLoginGuidance(model: unknown, host: string): string {
  const selector = typeof model === 'string' ? model : '';
  const provider = selector.includes('/') ? selector.slice(0, selector.indexOf('/')) : '';
  if (provider === 'claude-code') {
    return `Bots on claude-code use the Claude Code CLI's sign-in on ${host}. Run \`claude\` there and sign in with /login, then /retry.`;
  }
  return `Bots use pi's credentials (~/.pi/agent/auth.json) on ${host}. Run \`pi auth login ${provider || '<provider>'}\` there, then /retry.`;
}

/**
 * Pi permits missing flags; alternative wrappers (known or not) must
 * explicitly opt in. Policy only, not harness-id validation.
 */
function bridgeSupports(harnessId: unknown, capabilities: AdvertisedCapabilities | null | undefined, capability: BridgeCapability): boolean {
  return harnessId === 'pi' ? capabilities?.[capability] !== false : capabilities?.[capability] === true;
}

/** Project UI/API advice. Lifecycle authority is established separately by callers. */
function sessionCapabilities(harnessId: HarnessId, bridgeCapabilities: AdvertisedCapabilities = {}, {
  active = false, conflicted = false, closeAllowed = false, restartAllowed = false,
}: CapabilityContext = {}): SessionCapabilities {
  if (conflicted) return {
    prompt: false, steer: false, followUp: false, abort: false, compact: false,
    models: false, setModel: false, setThinking: false, rename: false, commands: false,
    queueCancel: false, tree: false, export: false, close: false, restart: false, resume: false,
    fastMode: false,
  };
  const pi = harnessId === 'pi';
  const closeMode = getHarness(harnessId)?.closeMode || 'unsupported';
  const advertised = (name: BridgeCapability) => active && bridgeSupports(harnessId, bridgeCapabilities, name);
  return {
    prompt: advertised('prompt'),
    steer: advertised('steer'),
    followUp: advertised('followUp'),
    abort: advertised('abort'),
    compact: advertised('compact'),
    models: active ? advertised('models') : pi,
    setModel: active ? advertised('setModel') : pi,
    setThinking: advertised('setThinking'),
    rename: active ? advertised('rename') : pi,
    // OMP-only host control; the permissive legacy-Pi bridge rule must not
    // advertise it for sessions that can never toggle a service tier.
    fastMode: harnessId === 'omp' && advertised('fastMode'),
    commands: active ? advertised('commands') : pi,
    queueCancel: advertised('queueCancel'),
    // Prime's daemon tree commands cover read and navigation together; OMP
    // advertises them separately; Pi keeps its legacy bridge default.
    tree: pi
      ? (active ? advertised('treeNavigation') : true)
      : harnessId === 'omp' && active
        ? advertised('treeRead') && advertised('treeNavigation')
        : harnessId === 'prime' ? advertised('treeNavigation') : false,
    export: pi || harnessId === 'omp' || harnessId === 'agy',
    // Managed harnesses may only close/detach the exact client pi-dish owns.
    close: active && (closeMode === 'logical'
      || ((closeMode === 'owned-pane' || closeMode === 'owned-agent') && closeAllowed)),
    restart: active && restartAllowed,
    resume: !active,
  };
}

export = { bridgeSupports, sessionCapabilities, botLoginGuidance, PRIME_DAEMON_CAPABILITIES, AGY_ACP_CAPABILITIES, BOT_CAPABILITIES };
