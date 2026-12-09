// 1:1 移植自上游 src/shared/types.ts（纯类型模块，无运行时导出）。

/**
 * @typedef {'read-only' | 'workspace-write' | 'full-access'} PermissionTier
 */

/**
 * @typedef {'read-only' | 'workspace-write' | 'workspace-exec' | 'full-access'} CliPermissionTier
 */

/**
 * @typedef {'dsh' | 'claude' | 'codex' | 'gemini' | 'generic'} CliNdjsonDialect
 */

/**
 * @typedef {'auto' | 'worktree' | 'none'} IsolationMode
 */

/**
 * @typedef {'acp' | 'cli'} AgentProtocol
 */

/**
 * @typedef {'queued' | 'running' | 'waiting_approval' | 'completed' | 'failed' | 'cancelled'} TaskStatus
 */

/**
 * @typedef {object} CliAdapterOptions
 * @property {'arg' | 'stdin'} promptVia
 * @property {string[]} argsTemplate
 * @property {string[]} [resumeArgsTemplate]
 * @property {'text' | 'ndjson'} outputFormat
 * @property {CliNdjsonDialect} [ndjsonDialect]
 * @property {string} [sessionIdField]
 * @property {Partial<Record<CliPermissionTier, string[]>>} [permissionArgs]
 */

/**
 * @typedef {object} AgentConfig
 * @property {string} id
 * @property {string} name
 * @property {string} [description]
 * @property {AgentProtocol} protocol
 * @property {string} command
 * @property {string[]} [fallbackCommands]
 * @property {string[]} args
 * @property {Record<string, string>} [env]
 * @property {boolean} enabled
 * @property {boolean} [builtin]
 * @property {CliAdapterOptions} [cliOptions]
 */

/**
 * @typedef {object} ModelOption
 * @property {string} value
 * @property {string} name
 * @property {string} [provider]
 * @property {string} [description]
 */

/**
 * @typedef {object} ReasoningOption
 * @property {string} value
 * @property {string} name
 * @property {string} [description]
 */

/**
 * @typedef {object} AgentRuntimeInfo
 * @property {string} id
 * @property {string} name
 * @property {string} [description]
 * @property {AgentProtocol} protocol
 * @property {boolean} enabled
 * @property {boolean} builtin
 * @property {string} command
 * @property {string[]} [fallbackCommands]
 * @property {string[]} args
 * @property {boolean} installed
 * @property {string} [resolvedExecutable]
 * @property {boolean} connected
 * @property {ModelOption[]} models
 * @property {string} [currentModel]
 * @property {ReasoningOption[]} reasoningOptions
 * @property {string} [currentReasoningEffort]
 * @property {number} [lastProbeAt]
 * @property {string} [probeError]
 */

/**
 * @typedef {object} CommanderSettings
 * @property {boolean} commanderEnabled
 * @property {PermissionTier} defaultPermission
 * @property {string} defaultAgentId
 * @property {string} [defaultModel]
 * @property {string} [defaultReasoningEffort]
 * @property {boolean} autoWorktree
 * @property {number} defaultWaitMs
 * @property {AgentConfig[]} agents
 */

/**
 * @typedef {object} ToolActivity
 * @property {string} callId
 * @property {string} title
 * @property {string} [kind]
 * @property {'in_progress' | 'completed' | 'failed' | 'waiting_approval'} status
 * @property {unknown} [rawInput]
 * @property {string} [outputPreview]
 * @property {number} startedAt
 * @property {number} [finishedAt]
 */

/**
 * @typedef {object} PendingApproval
 * @property {string} approvalId
 * @property {string} taskId
 * @property {string} agentId
 * @property {string} toolName
 * @property {string} summary
 * @property {unknown} [rawInput]
 * @property {string} reason
 * @property {'low' | 'medium' | 'high'} riskLevel
 * @property {number} createdAt
 */

/**
 * @typedef {object} WorktreeInfo
 * @property {string} repoRoot
 * @property {string} worktreePath
 * @property {string} branch
 * @property {string} baseSha
 * @property {string} baseBranch
 * @property {boolean} baseDirty
 */

/**
 * @typedef {object} ChangedFileEntry
 * @property {string} path
 * @property {'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'unknown'} status
 */

/**
 * @typedef {object} DiffSummary
 * @property {ChangedFileEntry[]} changedFiles
 * @property {string} statText
 * @property {string} diffPreview
 * @property {boolean} truncated
 */

/**
 * @typedef {object} UsageInfo
 * @property {number} used
 * @property {number} size
 * @property {number} [inputTokens]
 * @property {number} [outputTokens]
 * @property {number} [cachedInputTokens]
 */

/**
 * @typedef {object} TaskRecord
 * @property {string} taskId
 * @property {string} [sessionId]
 * @property {string} agentId
 * @property {string} agentName
 * @property {string} [model]
 * @property {string} [reasoningEffort]
 * @property {PermissionTier} permission
 * @property {string} prompt
 * @property {string} requestedCwd
 * @property {string} effectiveCwd
 * @property {IsolationMode} isolation
 * @property {string} [isolationFallbackReason]
 * @property {WorktreeInfo} [worktree]
 * @property {'active' | 'merged' | 'discarded' | 'conflict'} [worktreeState]
 * @property {TaskStatus} status
 * @property {string} [stopReason]
 * @property {string} outputText
 * @property {string} [thoughtSummary]
 * @property {string} [error]
 * @property {ToolActivity[]} toolActivities
 * @property {PendingApproval[]} pendingApprovals
 * @property {DiffSummary} [diffSummary]
 * @property {UsageInfo} [usage]
 * @property {number} createdAt
 * @property {number} updatedAt
 * @property {number} [completedAt]
 */

/**
 * @typedef {object} DashboardState
 * @property {CommanderSettings} settings
 * @property {AgentRuntimeInfo[]} agents
 * @property {TaskRecord[]} tasks
 * @property {PendingApproval[]} pendingApprovals
 * @property {number} serverTime
 */

export {};
