export { createHostTransport, createSessionApi, setSessionModel, setSessionThinking, renameSession, sendJson, withFetchTimeout, modelCatalogUrl, ApiHttpError } from './api-client';
export { classifyOriginResponse, classifyOriginError, createOriginRequest, probeOriginFailure } from './origin-reachability';
export { decodeModelCatalog } from '../core/session-api';
export { mountModelSelector } from './model-selector';
export { createSessionState } from './session-state';
export { createHostConnections, hostKeyOf, hostConnReduce, HOST_BACKOFF_LADDER, HOST_BACKOFF_RESET_MS } from './host-connections';
export { createHostSessionLoader } from './host-session-loader';
export { mountThinkingSelector } from './thinking-selector';
export { normalizeHostBase, sanitizeHostCatalog, reconcileHostCatalog, mergeHostEntries } from './host-catalog';
export { createHarnessDiscovery } from './harness-discovery';
export { createHostDiscovery, decodeHostDescriptor } from './host-discovery';
export { createHostDirectory } from './host-directory';
export { createHostSettings, hostSettingsHtml } from './host-settings';
export { createHostPresentation, resolveColorToHex } from './host-presentation';
export { HOST_COLOR_SLOTS, sanitizeHostColors, sanitizeHostColorOrder, assignHostColor, rgbStringToHex } from '../core/host-colors';
export { sameDirectoryHost, createDirectoryCatalog, decodeKnownDirectories, decodeDirectoryChildren } from './directory-catalog';
export { createCwdAutocomplete } from './cwd-autocomplete';
export { createDirectoryTree } from './directory-tree';

export { createSpawnTargets, createSpawnTargetPicker, decodeSpawnChoices, spawnTargetKey } from './spawn-targets';

export { createModelCatalog, modelsCacheKey, modelSelectOptionsHtml, modelHiddenNote, catalogModelSelector, createModelPicker } from './model-catalog';
export type { ModelPicker } from './model-catalog';

export { createNewSessionPreferences, createNewSessionConfigPreview, decodeHarnessConfigPreview, NS_THINKING_LABELS } from './new-session-options';

export { createHarnessSettings } from './harness-settings';
export { decodeHarnessConfig, decodeHarnessAgents } from './harness-settings-data';
export { createOmpModels, decodeOmpModelsState, decodeOmpModelsPreview, decodeOmpModelsDryRun, decodeOmpModelsApply, decodeOmpModelsApplyStatus, classifyOmpHostResult } from './omp-models';

export { createSessionSpawns, decodeSpawnId, decodeSpawnStatus, sessionSpawnKey } from './session-spawns';

export { createNewSession, NEW_SESSION_HARNESS_KEY } from './new-session';

export { createRecovery, decodeRecoveryMode, decodeRecoveryReport } from './recovery';

export { createBounce } from './bounce';
export { createFleetView, decodeFleetHealth, formatBytes, formatUptime, meterLevel, fleetSessionsHtml, fleetHealthHtml } from './fleet-view';
export { createCuViewer } from './cu-viewer';
export {
  decodeCuLease, decodeCuStatus, decodeCuTicket, decodeCuTakeover, decodeCuRelease, decodeCuBusyError,
  formatRemainingMs, formatLeaseHolder, formatExpiryRemaining, isOwnHumanLease, cuSeatPresentation,
  cuSessionListCue, cuPanelStorageKey, CU_PANEL_STORAGE_PREFIX,
  formatBusyMessage, cuSpacesViewerUrl, supportsComputerUseTransport,
} from './cu-viewer-data';
export { decodeBouncePreview, decodeBounceOperation, decodeBounceOperations } from './bounce-data';

export { createSessionRelations, decodeSessionLineage } from './session-relations';
export { createSessionSearch, decodeSessionSearch } from './session-search';

export { createSkills } from './skills';
export { decodeSkillDirectory, decodeSkillCoverage } from './skills-data';

export { createSearchView } from './search-view';
export { createSubagentsView } from './subagents-view';
export { decodeSessionTasks, decodeTaskLog, decodeSessionSwarm } from './agy-views-data';
export { decodeSearchPayload, mergeSearchPayloads, queryHosts } from './search-data';

export { createUsageView } from './usage-view';
export { decodeUsageSummary, decodeUsageLimits, decodePlanLimits, estimateSessionPlanLimitsFromRates, formatCostPlanLimits } from './usage-data';
export { decodeCacheLifetimes, cacheLifetimeStatus, cacheLifetimesHtml, formatGap } from './cache-lifetimes';

export { createThemes, decodeThemes, decodeThemeTokens, applyCachedTheme, terminalTheme } from './themes';
export { createPanelResize, clampSidebarWidth, clampTerminalHeight } from './panel-resize';
export { createDisplayPreferences, decodeSavedFilters, responseMode } from './display-preferences';

export { createTerminalController, decodeTerminalOutput } from './terminal';

export { createRoutinesView } from './routines-view';
export { decodeRoutine, decodeRoutineList, decodeRoutineInvocations } from './routines-data';

export { createVaultApprovals } from './vault-approvals';
export {
  decodeVaultOverview, decodeVaultAttachment, canAttach, isAttachableHarness, matchPairedDevice, vaultAllowSessionTarget,
  vaultCardsHtml, vaultPanelHtml, vaultOtherAttachmentsHtml, vaultListenerText, vaultRequestSession,
} from './vault-approvals-data';
export { createVaultPicker, defaultCheckedVaultFields } from './vault-picker';

export { createSessionInfo } from './session-info';
export { decodeSessionStats, decodeSessionShare, decodePublishedPages } from './session-info-data';

export { createTranscriptTree } from './transcript-tree';
export { decodeTranscriptTree, projectTranscriptTree, transcriptTreeDescend, transcriptTreePath } from './transcript-tree-data';

export { createBrowserAssets } from './browser-assets';
export { createRichText } from './rich-text';
export { createVideoControls, renderVideoPlayerHtml, pauseAndUnloadVideos } from './video-player';
export { createDiagrams } from './diagrams';
export { copyTextToClipboard } from './clipboard';

export { createExtensionUI } from './extension-ui';
export { decodeExtensionRequest } from './extension-ui-data';
export { createReviewDecks } from './review-deck';
export { createReviewDraftStore, reviewSessionPrivacy } from './review-drafts';
export { viewHistory } from './view-history';
export { parseReviewRoute, reviewRouteUrl } from './review-view';
export { decodeClientReview, decodeReviewList, initialDraft, hydrateDraft, buildSubmitAnswers, reviewReceiptSummary, parseReviewResponseMessage } from './review-deck-data';

export { createFileViews } from './file-views';
export { decodeFilePreview, decodeDiffView, decodeDiffPatch } from './file-view-data';
export { renderDiffViewHtml } from './file-view-render';
export { createModelViewer } from './model-view';
export {
  MODEL_VENDOR_API_VERSION, MODEL_LARGE_FILE_BYTES, MODEL_MAX_DECODED_BYTES, MODEL_VENDOR_META_NAME, DEFAULT_MODEL_VENDOR_URL, MODEL_VIEWS,
  modelViewById, resolvePosixPath, resolveModelResourcePath, modelContentApiPath, modelVendorUrl,
  shouldGateModelLoad, shouldGateDecodedKtx2, extractGltfExternalUris, parseKtx2DecodedBytes, parseResponseByteLength,
  formatModelBounds, formatModelStats, modelSnapshotFilename, parseCssColorToHex,
} from './model-view-data';

export { createAnchoredComments } from './anchored-comments';
export { decodeAnchoredComments, decodeCommentTarget, decodeCommentIndex } from './anchored-comment-data';
export { selectionTextAnchor, findQuoteOffset, markCommentQuote } from './comment-anchors';

export { createSessionControls } from './session-controls';

export { createComposerNotes } from './composer-notes';
export { createComposerSpeech } from './composer-speech';

export { createComposerImages, decodeComposerImages, attachmentRefToken } from './composer-images';
export {
  FILE_REF_NAME_MAX, sanitizeAttachmentRefName, formatAttachmentToken, formatAttachmentBadge,
  insertTokensAtSelection, findTokenRanges, atomicDeleteRange, removeTokensFromText,
  rewriteTokensInText, resolveAttachmentsForSend, appendFileManifest, formatPromptForHistory,
  isCanonicalAttachmentToken, decodeDraftRefs,
} from './composer-refs';
export { createComposerDrafts, mergeComposerText } from './composer-drafts';

export { createSessionReferences } from './session-references';
export {
  createAgentRefResolver, parseAgentRef, shortAgentDisplayId, isPlausibleShortSessionId,
  mayContainHostAgentRef, matchCodeAgentRef, findInlineAgentRefs, parseSpawnWorkerResult, deriveAgentState,
  renderAgentRefChip, renderAgentRefCard,
} from './agent-ref';
export { createComposerAutocomplete } from './composer-autocomplete';
export { decodeSlashCommands, decodeFileCompletions } from './composer-autocomplete';

export { renderSidebar, harnessBadgeInnerHtml, renderHarnessBadge } from './sidebar-render';

export { createSidebarControls } from './sidebar-controls';

export { createSidebarActivity } from './sidebar-activity';
export { createSidebarLists } from './sidebar-lists';
export { createSidebarQuery } from './sidebar-query';
export { createDrawerSwipe, isDrawerOpenBlocked } from './drawer-swipe';
export {
  createEdgeHandle,
  decodeEdgeHandleSettings,
  readEdgeHandleSettings,
  writeEdgeHandleSettings,
  computeEdgeHandleZone,
  isDefaultEdgeHandleSettings,
  DEFAULT_EDGE_HANDLE_SETTINGS,
  EDGE_HANDLE_LIMITS,
  EDGE_HANDLE_STORAGE_KEY,
} from './edge-handle';

export { decodeRenderMessage, decodeMessageContent, decodeMessageUsage } from './message-data';
export { createMessageRenderer } from './message-render';
export { shortDisplayRef, parseUserSourceEntries, parseInjectedBotMessage, parseCodemodeResult, formatCodemodeOutput, formatJsonToolOutput, formatBotChangeLineHtml, botToolCallBodyHtml } from './bot-display';
export { decodeToolDetails, decodeTaskSubagents, toolCallBodyHtml, codemodeResultChipsHtml, renderTaskSubagentLinkHtml, taskHeaderLinkHtml, taskSubagentBarHtml, taskSubagentCountLabel } from './tool-format';
export { createResponseDetails } from './response-details';
export { groupToolActivity, updateToolGroupSummary } from './message-groups';

export { createLiveTools } from './live-tools';
export { createStreamingRenderer } from './streaming-render';
export { createMood } from './mood';

export { createTranscript } from './transcript';
export { createTranscriptCache } from './transcript-cache';
export { decodeTranscriptPage } from './transcript';

export { createSessionActivity } from './session-activity';
export { createSideChat } from './side-chat';

export { createPromptDelivery, decodeQueueData } from './prompt-delivery';
export { createComposerSubmit } from './composer-submit';

export { createMessageStream } from './message-stream';

export { createSessionView } from './session-view';
export { createSessionResume } from './session-resume';
export { createSessionHeader } from './session-header';

export { createHostView } from './host-view';

export { createAppChrome } from './app-chrome';

export { createAppBindings, APP_ACTION_NAMES } from './app-bindings';
