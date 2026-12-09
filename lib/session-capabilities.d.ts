// Generated from src/core/session-capabilities.ts; edit that source and run npm run build:core.
import type { HarnessId, BridgeCapability, AdvertisedCapabilities, SessionCapabilities, CapabilityContext } from './contracts';
/**
 * How to sign a bot's model in again: a bot holds no sign-in of its own, it
 * uses the credentials of the host its relay runs on. `model` is the bot's
 * `provider/id` selector; `host` names that machine.
 */
declare function botLoginGuidance(model: unknown, host: string): string;
/**
 * Pi permits missing flags; alternative wrappers (known or not) must
 * explicitly opt in. Policy only, not harness-id validation.
 */
declare function bridgeSupports(harnessId: unknown, capabilities: AdvertisedCapabilities | null | undefined, capability: BridgeCapability): boolean;
/** Project UI/API advice. Lifecycle authority is established separately by callers. */
declare function sessionCapabilities(harnessId: HarnessId, bridgeCapabilities?: AdvertisedCapabilities, { active, conflicted, closeAllowed, restartAllowed, }?: CapabilityContext): SessionCapabilities;
declare const _default: {
    bridgeSupports: typeof bridgeSupports;
    sessionCapabilities: typeof sessionCapabilities;
    botLoginGuidance: typeof botLoginGuidance;
    PRIME_DAEMON_CAPABILITIES: Partial<Record<BridgeCapability, unknown>>;
    AGY_ACP_CAPABILITIES: Partial<Record<BridgeCapability, unknown>>;
    BOT_CAPABILITIES: Partial<Record<BridgeCapability, unknown>>;
};
export = _default;
