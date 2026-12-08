// Generated from src/core/session-source.ts; edit that source and run npm run build:core.
"use strict";
const fs = require("fs");
const path = require("path");
const harnesses_1 = require("./harnesses");
const session_key_1 = require("./session-key");
const session_discovery_1 = require("./session-discovery");
const agy_brain_1 = require("./agy-brain");
const dish_store_1 = require("./dish-store");
const private_sessions_1 = require("./private-sessions");
function sourceWithDescriptor(descriptor, nativeSessionId, file) {
    const sessionKey = (0, session_key_1.encodeSessionKey)(descriptor.id, nativeSessionId);
    if (descriptor.brainSubagents && (0, agy_brain_1.isAgyBrainTranscriptPath)(file)) {
        const convId = (0, agy_brain_1.conversationIdFromBrainTranscript)(file) || nativeSessionId;
        const parentDesc = (0, agy_brain_1.findAgySubagentParent)(convId);
        const parentMirror = parentDesc ? path.join((0, dish_store_1.dishDir)(), 'agy', 'sessions', `${parentDesc.parentId}.jsonl`) : null;
        const parentTranscript = parentDesc
            ? path.join(path.dirname(path.dirname(path.dirname(path.dirname(file)))), parentDesc.parentId, '.system_generated', 'logs', 'transcript.jsonl')
            : null;
        const parentSession = parentMirror && fs.existsSync(parentMirror)
            ? parentMirror
            : parentTranscript && fs.existsSync(parentTranscript) ? parentTranscript : null;
        return {
            file, harnessId: descriptor.id, nativeSessionId, sessionKey,
            routeId: (0, session_key_1.canonicalSessionId)(sessionKey),
            profileId: agy_brain_1.AGY_BRAIN_PROFILE_ID, profileVersion: descriptor.profileVersion,
            parentSession,
        };
    }
    const parent = descriptor.nestedSubsessions ? `${path.dirname(file)}.jsonl` : null;
    return {
        file, harnessId: descriptor.id, nativeSessionId, sessionKey,
        routeId: (0, session_key_1.canonicalSessionId)(sessionKey),
        profileId: descriptor.profileId, profileVersion: descriptor.profileVersion,
        parentSession: parent && fs.existsSync(parent) ? parent : null,
    };
}
/** A read descriptor for an explicit observed identity, including a claimed
 * file that does not exist yet. This grants no lifecycle rights. */
function sourceForIdentity(harnessId, nativeSessionId, file) {
    const descriptor = (0, harnesses_1.getHarness)(harnessId);
    if (!descriptor)
        throw new TypeError('Unknown harness descriptor');
    return sourceWithDescriptor(descriptor, nativeSessionId, file);
}
/** Own historical route aliases and header-cache invalidation. Live inputs are
 * captured by the caller on each read; neither files nor sources prove ownership. */
function createSessionSourceResolver(options = {}) {
    const descriptors = new Map((options.descriptors ?? (0, harnesses_1.listHarnesses)()).map(descriptor => [descriptor.id, descriptor]));
    const routes = new Map();
    const rootsFor = (descriptor) => (0, private_sessions_1.sessionRootsFor)(descriptor, options);
    const findInRoots = (descriptor, sessionId, find = {}) => {
        for (const sessionRoot of rootsFor(descriptor)) {
            const found = (0, session_discovery_1.findSessionCandidate)(sessionRoot.root, sessionId, {
                descriptor, ...find, singleWorkspace: sessionRoot.singleWorkspace, private: sessionRoot.private,
            }).candidate;
            if (found)
                return found;
        }
        return null;
    };
    const invalidate = (file) => {
        for (const [key, candidate] of routes)
            if (candidate.file === file)
                routes.delete(key);
        (0, session_discovery_1.invalidateSessionHeader)(file);
    };
    return {
        resolve(input) {
            let identity;
            try {
                identity = (0, session_key_1.resolveSessionRoute)(input.route);
            }
            catch {
                return null;
            }
            const descriptor = descriptors.get(identity.harnessId);
            if (!descriptor)
                return null;
            // The adapter supplies only an unambiguous registered claim. Order the
            // observations here, independent of their order in the caller's snapshot.
            for (const kind of ['prime-daemon', 'registered', 'rpc']) {
                if (kind === 'rpc' && identity.harnessId !== 'pi')
                    continue;
                const live = input.live.find(observation => observation.kind === kind
                    && observation.harnessId === identity.harnessId
                    && observation.nativeSessionId === identity.nativeSessionId);
                if (!live?.file || !fs.existsSync(live.file))
                    continue;
                for (const candidate of routes.values()) {
                    if (candidate.harnessId === identity.harnessId
                        && candidate.nativeSessionId === identity.nativeSessionId
                        && candidate.file !== live.file)
                        invalidate(candidate.file);
                }
                return sourceWithDescriptor(descriptor, identity.nativeSessionId, live.file);
            }
            if (input.discover === false)
                return null;
            // Keep the original bytes: an encoded Pi alias is exact even though its
            // canonical route is raw, and must not borrow a cached partial result.
            const exact = input.exact === true || (typeof input.route === 'string' && input.route.startsWith(session_key_1.VERSION));
            const key = `${exact ? 'exact' : 'partial'}:${input.route}`;
            const cached = routes.get(key);
            if (cached && fs.existsSync(cached.file)) {
                if (cached.identitySource === 'basename')
                    return cached;
                // Every header-derived candidate needs corpus collision revalidation,
                // including OMP's named nested files, not just generic session.jsonl.
                const current = findInRoots(descriptor, cached.nativeSessionId, {
                    allowPartial: false,
                    profileId: cached.profileId, profileVersion: cached.profileVersion,
                });
                for (const [alias, candidate] of routes)
                    if (candidate.file === cached.file)
                        routes.delete(alias);
                if (current) {
                    routes.set(key, current);
                    return current;
                }
                // The stale alias says nothing about the requested route: a miss here
                // must not differ from the fresh lookup the next caller would make
                // (the private gate trusts a partial miss to mean "no file", pd-wq2a).
            }
            if (cached)
                invalidate(cached.file);
            const candidate = findInRoots(descriptor, identity.nativeSessionId, {
                allowPartial: !exact,
            });
            if (!candidate)
                return null; // Never cache misses: a file may appear later.
            if (routes.size >= 500)
                routes.clear();
            routes.set(key, candidate);
            return candidate;
        },
        refresh(discovery) {
            // A bounded/truncated enumeration still replaces the route snapshot.
            routes.clear();
            for (const candidate of discovery.candidates) {
                for (const route of [candidate.routeId, candidate.sessionKey]) {
                    routes.set(`exact:${route}`, candidate);
                    routes.set(`partial:${route}`, candidate);
                }
            }
        },
        invalidate,
        invalidateRoute(route) {
            let canonical;
            try {
                canonical = (0, session_key_1.canonicalSessionId)(route);
            }
            catch {
                return;
            }
            // A bridge identity switch changes route observations, not file contents:
            // drop aliases by resolved identity, keeping headers and unrelated routes.
            for (const [key, candidate] of routes)
                if (candidate.routeId === canonical)
                    routes.delete(key);
        },
        clear() { routes.clear(); (0, session_discovery_1.clearSessionHeaders)(); },
    };
}
module.exports = { createSessionSourceResolver, sourceForIdentity };
