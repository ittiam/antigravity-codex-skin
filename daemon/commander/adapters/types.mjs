// @ts-check
/**
 * Adapter 层共享类型（与上游 server/adapters/types.ts 1:1，仅类型无运行时逻辑）。
 */

/**
 * @typedef {Object} AdapterPermissionOption
 * @property {string} optionId
 * @property {string} name
 * @property {string} kind
 */

/**
 * @typedef {Object} AdapterPermissionRequest
 * @property {string} sessionId
 * @property {string} toolCallId
 * @property {string} toolName
 * @property {string} [kind]
 * @property {unknown} [rawInput]
 * @property {AdapterPermissionOption[]} options
 */

/**
 * @typedef {Object} AdapterTurnCallbacks
 * @property {(sessionId: string) => void} [onSessionCreated]
 * @property {(chunk: string) => void} [onText]
 * @property {(chunk: string) => void} [onThought]
 * @property {(activity: import('../types.mjs').ToolActivity) => void} [onToolCall]
 * @property {(callId: string, status: string, preview?: string) => void} [onToolResult]
 * @property {(usage: import('../types.mjs').UsageInfo) => void} [onUsage]
 * @property {(models: import('../types.mjs').ModelOption[], currentModel?: string, reasoningOptions: import('../types.mjs').ReasoningOption[], currentReasoningEffort?: string) => void} [onConfigOptions]
 * @property {(request: AdapterPermissionRequest, signal: AbortSignal) => Promise<'allow'|'deny'|'cancelled'>} onPermissionRequest
 */

/**
 * @typedef {Object} AdapterTurnRequest
 * @property {string} cwd
 * @property {string} prompt
 * @property {string} [sessionId]
 * @property {string} [model]
 * @property {string} [reasoningEffort]
 */

/**
 * @typedef {Object} AdapterTurnResult
 * @property {string} sessionId
 * @property {string} [stopReason]
 * @property {string} [outputText]
 * @property {string} [thoughtSummary]
 * @property {import('../types.mjs').UsageInfo} [usage]
 * @property {import('../types.mjs').ModelOption[]} [models]
 * @property {string} [currentModel]
 * @property {import('../types.mjs').ReasoningOption[]} [reasoningOptions]
 * @property {string} [currentReasoningEffort]
 */

/**
 * @typedef {Object} AdapterProbeResult
 * @property {boolean} installed
 * @property {string} [resolvedExecutable]
 * @property {boolean} connected
 * @property {import('../types.mjs').ModelOption[]} models
 * @property {import('../types.mjs').ReasoningOption[]} reasoningOptions
 * @property {string} [currentModel]
 * @property {string} [currentReasoningEffort]
 * @property {number} probedAt
 * @property {string} [error]
 */

/**
 * @typedef {Object} ExternalAgentAdapter
 * @property {import('../types.mjs').AgentConfig} config
 * @property {() => boolean} isConnected
 * @property {(cwd?: string, force?: boolean, preferredModel?: string) => Promise<AdapterProbeResult>} probe
 * @property {(request: AdapterTurnRequest, callbacks: AdapterTurnCallbacks) => Promise<AdapterTurnResult>} runTurn
 * @property {(sessionId: string) => Promise<void>} cancel
 * @property {(sessionId: string) => Promise<void>} closeSession
 * @property {() => Promise<void>} dispose
 */

export {};
