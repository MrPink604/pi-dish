// Generated from src/core/session-create-handler.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createSessionCreateHandlers = createSessionCreateHandlers;
const http_boundary_1 = require("./http-boundary");
const harnesses_1 = require("./harnesses");
const helper_models_1 = require("./helper-models");
const cu_agent_leases_1 = require("./cu-agent-leases");
const session_api_1 = require("./session-api");
const sessionProvenance = require("./session-provenance");
const session_worktree_1 = require("./session-worktree");
const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'persistent'];
function createSessionCreateHandlers(ports) {
    const create = async (req, res) => {
        const body = (0, http_boundary_1.requestBody)(req);
        const harness = body.harness === undefined ? 'pi' : body.harness;
        const descriptor = (0, harnesses_1.getHarness)(harness);
        if (!descriptor)
            return res.status(400).json({ error: `Unknown harness: ${harness}` });
        const name = typeof body.name === 'string' ? body.name.trim() : body.name;
        const { model, thinking, cwd, target, private: isPrivate } = body;
        let fastMode;
        if (body.fastMode !== undefined) {
            const parsed = (0, session_api_1.parseFastModeValue)(body.fastMode);
            if (!parsed) {
                return res.status(400).json({ error: 'fastMode must be off, fast, ultrafast, or a boolean' });
            }
            fastMode = parsed;
        }
        if (fastMode && fastMode !== 'off' && descriptor.id !== 'omp') {
            return res.status(400).json({ error: `${descriptor.label} does not support fast mode.` });
        }
        if (isPrivate !== undefined && typeof isPrivate !== 'boolean') {
            return res.status(400).json({ error: 'private must be a boolean' });
        }
        if (isPrivate === true && !descriptor.privateRootPath) {
            return res.status(400).json({ error: `${descriptor.label} does not support private sessions.` });
        }
        if (name !== undefined && (typeof name !== 'string' || !name)) {
            return res.status(400).json({ error: 'Name must be a non-empty string' });
        }
        if (model !== undefined && (typeof model !== 'string' || !model.trim())) {
            return res.status(400).json({ error: 'Model must be a non-empty string' });
        }
        if (cwd !== undefined && typeof cwd !== 'string') {
            return res.status(400).json({ error: 'cwd must be a string' });
        }
        if (thinking !== undefined && !THINKING_LEVELS.includes(thinking)) {
            return res.status(400).json({ error: 'Invalid reasoning level' });
        }
        // OMP's 24-hour task mode; its model catalog decides which models offer it.
        if (thinking === 'persistent' && !(0, helper_models_1.thinkingLevelNamesFor)(descriptor.id).includes(thinking)) {
            return res.status(400).json({ error: `${descriptor.label} does not support the persistent reasoning level.` });
        }
        let worktree;
        if (body.worktree !== undefined) {
            try {
                worktree = (0, session_worktree_1.validateWorktreeRequest)(body.worktree);
                (0, session_worktree_1.validateWorktreeCwdInput)(cwd);
            }
            catch (error) {
                return res.status((0, http_boundary_1.errorStatus)(error, 400)).json({ error: (0, http_boundary_1.errorMessage)(error) });
            }
        }
        // requestedBySessionId is the public provenance field; sourceSessionId stays
        // a compatibility alias. The header lets the bundled CLI identify itself.
        const claimedSource = req.get('X-Pi-Dish-Session-Id')
            || body.requestedBySessionId || body.sourceSessionId || null;
        const claimedBasis = req.get('X-Pi-Dish-Session-Source') || body.requestedBySource || null;
        const sourceBasis = sessionProvenance.validLaunchSourceBasis(claimedBasis) ? claimedBasis : null;
        // Callers may name themselves fleet-globally (`<hostId>:<sessionId>`); this
        // host's qualifier is stripped and validated locally. Provenance is
        // advisory and grants nothing, so a foreign id is recorded as-is.
        const sourceSessionId = typeof claimedSource === 'string'
            ? sessionProvenance.localizeCallerId(claimedSource) : null;
        const unknownSource = sourceSessionId && !sessionProvenance.isHostQualified(sourceSessionId)
            && !ports.sessionKnown(sourceSessionId);
        if (unknownSource || (claimedSource !== null && typeof claimedSource !== 'string')) {
            return res.status(400).json({
                error: 'requestedBySessionId must identify an existing session on this host; name a session on another fleet host as <hostId>:<sessionId>',
            });
        }
        const selected = {
            harness,
            name: name,
            model,
            thinking,
            ...(fastMode ? { fastMode } : {}),
            cwd,
            target: target,
            private: isPrivate === true,
            ...(worktree ? { worktree } : {}),
        };
        if (body.async === true) {
            const spawnId = ports.sessionOperations.startSessionSpawn({
                ...selected, sourceSessionId, sourceBasis,
            });
            return res.status(202).json({ success: true, pending: true, spawnId });
        }
        try {
            await ports.sessionLaunch.validateHarnessPilotSelection(descriptor, selected);
        }
        catch (error) {
            return res.status((0, http_boundary_1.errorStatus)(error, 500)).json({ error: (0, http_boundary_1.errorMessage)(error) });
        }
        try {
            const { id, worktree: preparedWorktree, fastMode: appliedFastMode } = await ports.sessionOperations.createSessionWithDetails(selected);
            const operationId = sourceSessionId
                ? ports.sessionOperations.recordSessionLaunch(id, sourceSessionId, undefined, sourceBasis) : null;
            res.json({
                success: true,
                id,
                ...(operationId ? { operationId } : {}),
                ...(preparedWorktree ? { worktree: preparedWorktree } : {}),
                ...(appliedFastMode !== undefined ? { fastMode: appliedFastMode } : {}),
            });
        }
        catch (error) {
            if (error instanceof cu_agent_leases_1.CuSeatBusyError) {
                return res.status(409).json({
                    success: false,
                    code: error.code,
                    state: error.state,
                    epoch: error.epoch,
                    holder: error.holder,
                    error: error.message,
                });
            }
            if (error instanceof cu_agent_leases_1.CuBrokerUnavailableError) {
                return res.status(503).json({
                    success: false,
                    ...(0, cu_agent_leases_1.cuBrokerUnavailableResponseFields)(error),
                    error: error.message,
                });
            }
            console.error('Failed to create session:', error);
            res.status((0, http_boundary_1.errorStatus)(error, 500)).json({ success: false, error: (0, http_boundary_1.errorMessage)(error) });
        }
    };
    const spawnStatus = (req, res) => {
        const operation = ports.sessionOperations.getSessionSpawn(req.params.id);
        if (!operation)
            return res.status(404).json({ error: 'Session spawn not found' });
        res.status(operation.status === 'starting' ? 202 : 200).json(operation);
    };
    return { create, spawnStatus };
}
