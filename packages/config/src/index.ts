import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  AIAPI_NETWORK_API_MODELS,
  ATLARA_API_MODELS,
  ATLASCLOUD_API_MODELS,
  BF16_API_MODELS,
  CODEBASE_MEMORY_COMMAND,
  CODEBASE_MEMORY_ENV,
  DEEPSEEK_API_MODELS,
  DEFAULT_AIAPI_NETWORK_BASE_URL,
  DEFAULT_ATLARA_BASE_URL,
  DEFAULT_ATLASCLOUD_BASE_URL,
  DEFAULT_BF16_BASE_URL,
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_INFER_BASE_URL,
  DEFAULT_MINIMAX_BASE_URL,
  DEFAULT_REQUESTY_BASE_URL,
  DEFAULT_SCROKROAD_BASE_URL,
  DEFAULT_STRAITLY_BASE_URL,
  DEFAULT_TRUSTEDROUTER_BASE_URL,
  DEFAULT_UBERLLM_BASE_URL,
  INFER_API_MODELS,
  type Language,
  MINIMAX_API_MODELS,
  type PermissionMode,
  REQUESTY_API_MODELS,
  SCROKROAD_API_MODELS,
  STRAITLY_API_MODELS,
  TRUSTEDROUTER_API_MODELS,
  UBERLLM_API_MODELS,
  canonicalPathForCompare,
  formatDiagnosticError,
  isDeepSeekApiModel,
  isRawPermissionMode,
  normalizeDeepSeekModelName,
  normalizePathSeparators,
  normalizePermissionMode,
} from "@linghun/shared";

export type EndpointProfile = "chat_completions" | "responses" | "anthropic_messages";
export type ProviderCompatibilityProfile =
  | "deepseek"
  | "strict_openai_compatible"
  | "permissive_openai_compatible"
  | "anthropic_messages"
  | "gemini"
  | "grok";

export type ReasoningLevel = "Low" | "Medium" | "High" | "XHigh" | "Max";

class ReasoningLevelUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReasoningLevelUnsupportedError";
  }
}

export type ProviderConfig = {
  type: "openai-compatible" | "deepseek" | "gemini" | "grok";
  baseUrl?: string;
  apiKey?: string;
  model: string;
  maxOutputTokens?: number;
  supportsTools?: boolean;
  endpointProfile?: EndpointProfile;
  compatibilityProfile?: ProviderCompatibilityProfile;
  reasoningLevel?: ReasoningLevel;
  includeUsage?: boolean;
  // D.13H：Anthropic Context Editing / cache_edits 收口（hard-disabled）。
  // 默认未配置；只读字段，model-doctor / providers 运行时透传给
  // resolveAnthropicContextEditingDiagnostic。具体语义见 packages/providers ProviderConfig。
  contextEditingEnabled?: boolean;
  anthropicBetaHeaders?: string[];
};

export type ModelRole =
  | "planner"
  | "executor"
  | "reviewer"
  | "verifier"
  | "summarizer"
  | "vision"
  | "image";

export type ModelCapability = "text" | "tools" | "vision" | "image" | "thinking" | "promptCache";

export type RoleModelRoute = {
  role: ModelRole;
  provider: string;
  primaryModel: string;
  fallbackModels: string[];
  requiredCapabilities: ModelCapability[];
  maxInputTokens?: number;
  maxOutputTokens?: number;
  maxCostCny?: number;
  allowTools: boolean;
  allowWrite: boolean;
  allowBash: boolean;
  requireApprovalBeforeRun: boolean;
};

export type ModelRouteConfig = {
  defaultModel: string;
  routes: RoleModelRoute[];
};

export type ModelPricing = {
  inputPer1K: number;
  outputPer1K: number;
  currency: "CNY";
  source: "packaged_estimate";
};

export const MODEL_PRICING: Record<string, ModelPricing> = {
  "deepseek-chat": {
    inputPer1K: 0.002,
    outputPer1K: 0.008,
    currency: "CNY",
    source: "packaged_estimate",
  },
  "deepseek-reasoner": {
    inputPer1K: 0.004,
    outputPer1K: 0.016,
    currency: "CNY",
    source: "packaged_estimate",
  },
  "gpt-4.1": {
    inputPer1K: 0.0146,
    outputPer1K: 0.0584,
    currency: "CNY",
    source: "packaged_estimate",
  },
  "gpt-4.1-mini": {
    inputPer1K: 0.0029,
    outputPer1K: 0.0117,
    currency: "CNY",
    source: "packaged_estimate",
  },
  "gpt-4o": {
    inputPer1K: 0.0183,
    outputPer1K: 0.073,
    currency: "CNY",
    source: "packaged_estimate",
  },
  "gpt-4o-mini": {
    inputPer1K: 0.0011,
    outputPer1K: 0.0044,
    currency: "CNY",
    source: "packaged_estimate",
  },
  "gpt-5.5": {
    inputPer1K: 0.0091,
    outputPer1K: 0.073,
    currency: "CNY",
    source: "packaged_estimate",
  },
  "gpt-5.4": {
    inputPer1K: 0.0091,
    outputPer1K: 0.073,
    currency: "CNY",
    source: "packaged_estimate",
  },
  "gpt-5.4-mini": {
    inputPer1K: 0.0018,
    outputPer1K: 0.0146,
    currency: "CNY",
    source: "packaged_estimate",
  },
};

export function findModelPricing(modelName: string | undefined): ModelPricing | undefined {
  const normalized = normalizePricingModelName(modelName);
  if (!normalized) return undefined;
  return MODEL_PRICING[normalized];
}

export function calculateEstimatedCny(
  modelName: string | undefined,
  inputTokens: number,
  outputTokens: number,
): number {
  const pricing = findModelPricing(modelName);
  if (!pricing) return Number.NaN;
  const safeInput = Number.isFinite(inputTokens) ? Math.max(0, inputTokens) : 0;
  const safeOutput = Number.isFinite(outputTokens) ? Math.max(0, outputTokens) : 0;
  return (safeInput / 1000) * pricing.inputPer1K + (safeOutput / 1000) * pricing.outputPer1K;
}

function normalizePricingModelName(modelName: string | undefined): string {
  const trimmed = (modelName ?? "").trim().toLowerCase();
  if (!trimmed) return "";
  const withoutProvider = trimmed.includes("/") ? (trimmed.split("/").at(-1) ?? trimmed) : trimmed;
  const withoutSnapshot = withoutProvider.replace(/-\d{4}-\d{2}-\d{2}$/u, "");
  if (withoutSnapshot.startsWith("gpt-4.1-mini")) return "gpt-4.1-mini";
  if (withoutSnapshot.startsWith("gpt-4.1")) return "gpt-4.1";
  if (withoutSnapshot.startsWith("gpt-4o-mini")) return "gpt-4o-mini";
  if (withoutSnapshot.startsWith("gpt-4o")) return "gpt-4o";
  if (withoutSnapshot.startsWith("gpt-5.5")) return "gpt-5.5";
  if (withoutSnapshot.startsWith("gpt-5.4-mini")) return "gpt-5.4-mini";
  if (withoutSnapshot.startsWith("gpt-5.4")) return "gpt-5.4";
  if (withoutSnapshot.startsWith("deepseek-chat")) return "deepseek-chat";
  if (withoutSnapshot.startsWith("deepseek-reasoner")) return "deepseek-reasoner";
  return withoutSnapshot;
}

export type McpServerConfig = {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  transport?: "stdio" | "sse";
  disabled?: boolean;
  sourceUrl?: string;
  localPath?: string;
  ref?: string;
  commit?: string;
  scope?: "project" | "user";
  installedAt?: string;
  trustLevel?: "trusted" | "untrusted" | "disabled";
  permissionSummary?: string;
};

export type StorageScope = "project" | "user" | "custom";

export type StorageLocation = {
  scope: StorageScope;
  path?: string;
};

export type StorageConfig = {
  projectData: StorageLocation;
  userData: StorageLocation;
  sessions: StorageLocation;
  memory: {
    project: StorageLocation;
    user: StorageLocation;
    session: StorageLocation;
  };
  index: StorageLocation;
  logs: StorageLocation;
  jobs: StorageLocation;
  cache: StorageLocation;
};

export type TrustSource = "local" | "official" | "third-party";

export type SkillConfig = {
  enabled: boolean;
  projectDir: string;
  userDir: string;
  disabledIds: string[];
  trustedIds: string[];
};

export type WorkflowConfig = {
  enabled: boolean;
  disabledIds: string[];
};

export type HookEvent =
  | "PreToolUse"
  | "PostToolUse"
  | "Stop"
  | "Notification"
  | "Workflow"
  | "Plugin";

export type HookConfig = {
  enabled: boolean;
  timeoutMs: number;
  outputLimitBytes: number;
  projectTrusted: boolean;
  disabledIds: string[];
  trustedIds: string[];
};

export type PluginConfig = {
  enabled: boolean;
  projectDir: string;
  userDir: string;
  disabledIds: string[];
  trustedIds: string[];
};

export type RemoteChannelType = "wecom" | "enterprise-wechat" | "feishu" | "lark" | "dingtalk";
export type RemoteTransport = "official_cli" | "webhook_mock" | "webhook";
export type RemoteInboundMode = "none" | "poll" | "callback";
export type RemoteEventType =
  | "approval_request"
  | "job_status"
  | "job_report"
  | "verification_result"
  | "failure_summary"
  | "stable_point_result"
  | "index_result";

export type RemoteChannelConfig = {
  enabled: boolean;
  type: RemoteChannelType;
  transport: RemoteTransport;
  endpoint?: string;
  cliPath?: string;
  appIdRef?: string;
  appSecretRef?: string;
  bindingUserId?: string;
  bindingDeviceId?: string;
  signingSecretRef?: string;
  encryptKeyRef?: string;
  verificationTokenRef?: string;
  tokenRef?: string;
  redactionPolicy: "summary_only";
  allowedEventTypes: RemoteEventType[];
  trustedSources: string[];
  // D.14E — 入站能力分级：none=notification-only（默认）；poll=官方 CLI 拉取消息；
  // callback=已部署回调端点接收手机回传。webhook/webhook_mock 通道恒为 none。
  inboundMode?: RemoteInboundMode;
  // callback 模式下用户已部署的回调端点引用（脱敏，仅 doctor 内部判断 ready）。
  callbackEndpoint?: string;
  localBridgePort?: number;
};

export type RemoteConfig = {
  enabled: boolean;
  channels: Record<string, RemoteChannelConfig>;
};

export type NativeRunnerSource =
  | "disabled"
  | "bundled"
  | "optional-package"
  | "project-local"
  | "custom";

export type NativeRunnerConfig = {
  enabled: boolean;
  path?: string;
  expectedProtocol: string;
  source: NativeRunnerSource;
  timeoutMs: number;
};

export type WorkspaceTrustLevel = "trusted" | "restricted" | "untrusted";

export type WorkspaceTrustConfig = {
  level: WorkspaceTrustLevel;
  recorded: boolean;
  trustedAt?: string;
  updatedAt?: string;
};

export type ConfigRecoveryWarning = {
  path: string;
  reason: string;
  recoveredAt: string;
};

export type ProviderEnvWarning = {
  path: string;
  reason: string;
};

export type ProviderSetupType = "openai-compatible" | "gemini" | "grok";

export type ProviderEnvSetup = {
  providerType?: ProviderSetupType;
  baseUrl: string;
  apiKey: string;
  model: string;
  reasoningLevel?: ReasoningLevel;
  endpointProfile?: EndpointProfile;
  includeUsage?: boolean;
  auxModel?: string;
};

export let lastConfigRecoveryWarning: ConfigRecoveryWarning | undefined;
export let lastProviderEnvWarning: ProviderEnvWarning | undefined;

// D.13J Block 1：占位 / 未成熟模型名集合。
// 这些名字会出现在默认配置里（例如 deepseek-v4-flash / deepseek-v4-pro），
// 但 DeepSeek 官方目前没有 v4 系列；如果用户没有用 LINGHUN_DEEPSEEK_MODEL 覆盖，
// 第一次发请求就会 404。doctor 必须能把这种"占位状态"标出来，让用户在 smoke 之前
// 显式替换为现役模型名（例如 deepseek-chat / deepseek-reasoner）。
export const defaultPlaceholderModelNames: ReadonlySet<string> = new Set([
  "deepseek-v4-flash",
  "deepseek-v4-pro",
  "openai-compatible-model",
]);

export function isDefaultPlaceholderModel(model: string | undefined): boolean {
  if (!model) return false;
  return defaultPlaceholderModelNames.has(model);
}

export type ResolvedModelSelection = {
  inputModel: string;
  model: string;
  provider: string;
  legacyAlias: boolean;
};

export function resolveModelSelection(
  model: string,
  providers: Record<string, ProviderConfig>,
): ResolvedModelSelection {
  const inputModel = model.trim();
  if (!inputModel) {
    throw new Error("模型名不能为空。");
  }
  const separator = inputModel.indexOf(":");
  if (separator > 0 && providers[inputModel.slice(0, separator)]) {
    const qualifiedProvider = inputModel.slice(0, separator);
    const qualifiedModel = inputModel.slice(separator + 1);
    const normalized = normalizeDeepSeekModelName(qualifiedModel);
    if (!normalized || providers[qualifiedProvider].model !== normalized) {
      throw new Error(`provider ${qualifiedProvider} 未配置模型：${qualifiedModel}。`);
    }
    return {
      inputModel,
      model: normalized,
      provider: qualifiedProvider,
      legacyAlias: normalized !== qualifiedModel,
    };
  }
  const normalized = normalizeDeepSeekModelName(inputModel);
  const matches = Object.entries(providers).filter(([, provider]) => provider.model === normalized);
  if (matches.length > 1) {
    throw new Error(
      `模型 ${normalized} 同时存在于多个 provider：${matches.map(([providerId]) => providerId).join("、")}。请使用 provider:model 明确选择。`,
    );
  }
  if (matches.length === 1) {
    return {
      inputModel,
      model: normalized,
      provider: matches[0][0],
      legacyAlias: normalized !== inputModel,
    };
  }
  if (isDeepSeekApiModel(normalized) && providers.deepseek) {
    return {
      inputModel,
      model: normalized,
      provider: "deepseek",
      legacyAlias: normalized !== inputModel,
    };
  }
  throw new Error(
    `未知模型：${inputModel}。DeepSeek 可用真实模型：${DEEPSEEK_API_MODELS.join("、")}。`,
  );
}

// D.13J Block 1：上一次 mergeProviderEnvConfig 的合并摘要。
// doctor 能据此明确告诉用户："你 ~/.linghun/provider.env 覆盖了 modelRoutes / providers / defaultModel"。
// 仅记录字段是否覆盖、provider id 列表，**绝不**记录 apiKey、baseUrl、modelRoutes 内容等敏感数据。
export type ProviderEnvMergeSummary = {
  // provider.env 是否参与了合并（即 readProviderEnvConfig 返回非空）。
  applied: boolean;
  // provider.env 是否覆盖了项目级 modelRoutes。
  overrodeModelRoutes: boolean;
  // provider.env 是否覆盖了项目级 defaultModel。
  overrodeDefaultModel: boolean;
  // provider.env 引入的 provider id 列表（不含 apiKey、baseUrl、model 值）。
  providerIds: string[];
};

export let lastProviderEnvMerge: ProviderEnvMergeSummary | undefined;

export type LinghunConfig = {
  language: Language;
  defaultModel: string;
  providers: Record<string, ProviderConfig>;
  modelRoutes: ModelRouteConfig;
  permission: {
    defaultMode: PermissionMode;
  };
  mcp: {
    enabledServers: string[];
    servers: Record<string, McpServerConfig>;
  };
  storage: StorageConfig;
  index: {
    enabled: boolean;
    mode: "fast" | "moderate" | "full";
    ignoreFile: ".linghunignore" | ".cbmignore";
  };
  // D.13F：prompt cache 总开关与 Anthropic system block 的 ttl 选择。
  // enabled=false 时，provider 不会输出 cache_control 字段；systemTtl="1h" 仅在用户显式选择时
  // 写入 cache_control.ttl: "1h"，默认 "5m" 表示不传 ttl 字面量（Anthropic 默认 5m）。
  promptCache: {
    enabled: boolean;
    systemTtl: "5m" | "1h";
  };
  skills: SkillConfig;
  workflows: WorkflowConfig;
  hooks: HookConfig;
  plugins: PluginConfig;
  remote: RemoteConfig;
  nativeRunner: NativeRunnerConfig;
  workspaceTrust: WorkspaceTrustConfig;
};

// D.13P-hotfix：默认 DeepSeek 运行时模型不再使用 placeholder `deepseek-v4-flash`。
// 现役默认改为 `deepseek-chat`；当用户设置 LINGHUN_DEEPSEEK_MODEL 时跟随该值。
// `defaultPlaceholderModelNames` 仍保留 deepseek-v4-flash / deepseek-v4-pro / openai-compatible-model
// 用于 doctor warning 与测试 fixture，识别能力不变。
const defaultDeepSeekModel = normalizeDeepSeekModelName(
  process.env.LINGHUN_DEEPSEEK_MODEL ?? "deepseek-chat",
);
const defaultLinghunModel = normalizeDeepSeekModelName(
  process.env.LINGHUN_DEFAULT_MODEL ?? defaultDeepSeekModel,
);
const openAiCompatibleModelPlaceholder = "openai-compatible-model";
const defaultOpenAiEndpointProfile = normalizeEndpointProfile(
  process.env.LINGHUN_OPENAI_ENDPOINT_PROFILE,
);
// Built-in providers that need only a key: `LINGHUN_<PREFIX>_API_KEY`, with optional
// `_BASE_URL` and `_MODEL`.
const presetProviderEnvPrefixes = {
  minimax: "MINIMAX",
  uberllm: "UBERLLM",
  requesty: "REQUESTY",
  atlascloud: "ATLASCLOUD",
  atlara: "ATLARA",
  infer: "INFER",
  bf16: "BF16",
  straitly: "STRAITLY",
  trustedrouter: "TRUSTEDROUTER",
  scrokroad: "SCROKROAD",
} as const;
const providerEnvFileName = "provider.env";
const providerEnvKeys = new Set([
  "LINGHUN_OPENAI_BASE_URL",
  "LINGHUN_OPENAI_API_KEY",
  "LINGHUN_OPENAI_MODEL",
  "LINGHUN_OPENAI_ENDPOINT_PROFILE",
  "LINGHUN_OPENAI_INCLUDE_USAGE",
  "LINGHUN_DEEPSEEK_BASE_URL",
  "LINGHUN_DEEPSEEK_API_KEY",
  "LINGHUN_DEEPSEEK_MODEL",
  "LINGHUN_DEEPSEEK_ENDPOINT_PROFILE",
  "LINGHUN_MINIMAX_BASE_URL",
  "LINGHUN_MINIMAX_API_KEY",
  "LINGHUN_MINIMAX_MODEL",
  "LINGHUN_UBERLLM_BASE_URL",
  "LINGHUN_UBERLLM_API_KEY",
  "LINGHUN_UBERLLM_MODEL",
  "LINGHUN_REQUESTY_BASE_URL",
  "LINGHUN_REQUESTY_API_KEY",
  "LINGHUN_REQUESTY_MODEL",
  "LINGHUN_ATLASCLOUD_BASE_URL",
  "LINGHUN_ATLASCLOUD_API_KEY",
  "LINGHUN_ATLASCLOUD_MODEL",
  "LINGHUN_CHEAPER_INFERENCE_API_KEY",
  "LINGHUN_CHEAPER_INFERENCE_MODEL",
  "LINGHUN_AIAPI_NETWORK_API_KEY",
  "LINGHUN_AIAPI_NETWORK_MODEL",
  "LINGHUN_ATLARA_BASE_URL",
  "LINGHUN_ATLARA_API_KEY",
  "LINGHUN_ATLARA_MODEL",
  "LINGHUN_INFER_BASE_URL",
  "LINGHUN_INFER_API_KEY",
  "LINGHUN_INFER_MODEL",
  "LINGHUN_BF16_BASE_URL",
  "LINGHUN_BF16_API_KEY",
  "LINGHUN_BF16_MODEL",
  "LINGHUN_STRAITLY_BASE_URL",
  "LINGHUN_STRAITLY_API_KEY",
  "LINGHUN_STRAITLY_MODEL",
  "LINGHUN_TRUSTEDROUTER_BASE_URL",
  "LINGHUN_TRUSTEDROUTER_API_KEY",
  "LINGHUN_TRUSTEDROUTER_MODEL",
  "LINGHUN_SCROKROAD_BASE_URL",
  "LINGHUN_SCROKROAD_API_KEY",
  "LINGHUN_SCROKROAD_MODEL",
  "LINGHUN_GEMINI_BASE_URL",
  "LINGHUN_GEMINI_API_KEY",
  "LINGHUN_GEMINI_MODEL",
  "LINGHUN_GROK_BASE_URL",
  "LINGHUN_GROK_API_KEY",
  "LINGHUN_GROK_MODEL",
  "LINGHUN_INFERENCE_LEVEL",
  "LINGHUN_AUX_MODEL",
]);

export const providerEnvTemplate = `# Linghun private provider config. Do not commit this file.
# Shell env variables with the same names have higher priority.
# Standard OpenAI-compatible / Responses setup.
# Use the root API base URL; do not append /v1/chat/completions or /responses.
# Example:
#   LINGHUN_OPENAI_BASE_URL=https://api.example.com/v1
#   LINGHUN_OPENAI_MODEL=gpt-5.5
LINGHUN_OPENAI_BASE_URL=
LINGHUN_OPENAI_API_KEY=
LINGHUN_OPENAI_MODEL=
# Supported: chat_completions, responses, anthropic_messages.
LINGHUN_OPENAI_ENDPOINT_PROFILE=responses
# Set true only when your gateway returns usage in stream chunks.
LINGHUN_OPENAI_INCLUDE_USAGE=false

# Optional DeepSeek official provider fallback.
# Uncomment and fill these if you want deepseek as the active provider instead.
# LINGHUN_DEEPSEEK_BASE_URL=https://api.deepseek.com/v1
# LINGHUN_DEEPSEEK_API_KEY=
# LINGHUN_DEEPSEEK_MODEL=deepseek-chat
# Optional: use anthropic_messages for DeepSeek Anthropic-compatible search.
# LINGHUN_DEEPSEEK_ENDPOINT_PROFILE=anthropic_messages

# Optional MiniMax provider (OpenAI-compatible; Anthropic-compatible also available).
# Global hosts: https://api.minimax.io/v1 (OpenAI) / https://api.minimax.io/anthropic (Anthropic).
# Mainland China hosts: https://api.minimaxi.com/v1 / https://api.minimaxi.com/anthropic.
# LINGHUN_MINIMAX_BASE_URL=https://api.minimax.io/v1
# LINGHUN_MINIMAX_API_KEY=
# LINGHUN_MINIMAX_MODEL=MiniMax-M3.1-Flash

# Optional MartLLM provider (one key for DeepSeek, MiniMax, GLM, Kimi, Qwen, Claude and more).
# The same base URL also serves Anthropic-compatible /v1/messages. Models: https://martllm.com/models
# LINGHUN_UBERLLM_BASE_URL=https://api.martllm.com/v1
# LINGHUN_UBERLLM_API_KEY=
# LINGHUN_UBERLLM_MODEL=deepseek/deepseek-v4.1-flash

# Optional Requesty provider (one key routed to OpenAI, Anthropic, Google and more).
# EU endpoint: https://router.eu.requesty.ai/v1. Keys: https://app.requesty.ai/api-keys
# LINGHUN_REQUESTY_BASE_URL=https://router.requesty.ai/v1
# LINGHUN_REQUESTY_API_KEY=
# LINGHUN_REQUESTY_MODEL=openai/gpt-5.4-mini

# Optional Atlas Cloud provider (one key routed to DeepSeek, Qwen, Kimi, GLM, MiniMax and more).
# Keys: https://console.atlascloud.ai/api-keys?utm_source=github&utm_medium=link&utm_campaign=Linghun
# LINGHUN_ATLASCLOUD_BASE_URL=https://api.atlascloud.ai/v1
# LINGHUN_ATLASCLOUD_API_KEY=
# LINGHUN_ATLASCLOUD_MODEL=zai-org/glm-5.2

# Optional Cheaper Inference provider. Model IDs: https://api.cheaperinference.com/public/models
# Use cheaper-inference:gpt-5.4-mini to select it explicitly. Adding a key keeps existing routes.
# LINGHUN_CHEAPER_INFERENCE_API_KEY=
# LINGHUN_CHEAPER_INFERENCE_MODEL=gpt-5.4-mini

# Optional AI API (aiapi.network) provider. Keys: https://aiapi.network/keys Models: https://aiapi.network/models
# Use aiapi-network:deepseek-v4.1-flash to select it explicitly. Adding a key keeps existing routes.
# LINGHUN_AIAPI_NETWORK_API_KEY=
# LINGHUN_AIAPI_NETWORK_MODEL=deepseek-v4.1-flash

# Optional Atlara provider (local-first, OpenAI-compatible: open models plus Claude, GPT and Gemini).
# Keys: https://cloud.atlara.ai
# LINGHUN_ATLARA_BASE_URL=https://api.atlara.ai/v1
# LINGHUN_ATLARA_API_KEY=
# LINGHUN_ATLARA_MODEL=DeepSeek-V4.1-Flash

# Optional Infer by Flow7 provider (OpenAI-compatible; ids are infer/<model>:<route>).
# Keys: https://infer.flow7.org/app#/keys Models and routes: https://infer.flow7.org/models
# LINGHUN_INFER_BASE_URL=https://infer.flow7.org/v1
# LINGHUN_INFER_API_KEY=
# LINGHUN_INFER_MODEL=infer/gpt-6.3-astra:low-cost

# Optional BF16 provider (OpenAI-compatible API for open-weights models).
# Keys: https://bf16.ai/dashboard/keys Models: https://bf16.ai/models
# LINGHUN_BF16_BASE_URL=https://api.bf16.ai/v1
# LINGHUN_BF16_API_KEY=
# LINGHUN_BF16_MODEL=deepseek/deepseek-v4.1-flash-uncensored

# Optional Straitly provider (OpenAI-compatible AI gateway).
# Keys: https://straitly.ai/app/keys Docs: https://straitly.ai/docs/quickstart
# LINGHUN_STRAITLY_BASE_URL=https://api.straitly.ai/v1
# LINGHUN_STRAITLY_API_KEY=
# LINGHUN_STRAITLY_MODEL=deepseek/deepseek-v4-1-flash-1017

# Optional TrustedRouter provider (OpenAI-compatible gateway, vendor/model ids).
# Keys: https://trustedrouter.com/console/api-keys?utm_source=linghun Docs: https://trustedrouter.com/docs?utm_source=linghun
# LINGHUN_TRUSTEDROUTER_MODEL accepts any chat model id from https://api.trustedrouter.com/v1/models
# LINGHUN_TRUSTEDROUTER_BASE_URL=https://api.trustedrouter.com/v1
# LINGHUN_TRUSTEDROUTER_API_KEY=
# LINGHUN_TRUSTEDROUTER_MODEL=deepseek/deepseek-v4.1-flash-1214

# Optional Scrokroad provider (OpenAI-compatible, open-weight models).
# Keys: https://scrokroad.com/dashboard/keys Docs: https://scrokroad.com/docs
# LINGHUN_SCROKROAD_BASE_URL=https://api.scrokroad.com/v1
# LINGHUN_SCROKROAD_API_KEY=
# LINGHUN_SCROKROAD_MODEL=deepseek-v4.1-flash-uncensored

# Optional Gemini native provider (chat-completions SSE + native web search).
# LINGHUN_GEMINI_BASE_URL=https://api.example.com/v1
# LINGHUN_GEMINI_API_KEY=
# LINGHUN_GEMINI_MODEL=gemini-3.5-flash

# Optional Grok native provider (Responses SSE + native web search).
# LINGHUN_GROK_BASE_URL=https://api.example.com/v1
# LINGHUN_GROK_API_KEY=
# LINGHUN_GROK_MODEL=grok-4.20-reasoning

# OpenAI-compatible Responses: Low, Medium, High, XHigh, Max.
# Anthropic Messages and Gemini: Low, Medium, High only; XHigh/Max are unsupported.
# DeepSeek and Grok reasoning is model-controlled; this setting is not sent.
LINGHUN_INFERENCE_LEVEL=High
# Optional: leave empty to let helper roles follow the main model.
LINGHUN_AUX_MODEL=
`;

export const defaultModelRoutes: ModelRouteConfig = {
  defaultModel: defaultLinghunModel,
  // These DeepSeek routes are only packaged defaults; env/project settings can override them.
  routes: [
    {
      role: "planner",
      provider: "deepseek",
      primaryModel: defaultDeepSeekModel,
      fallbackModels: [],
      requiredCapabilities: ["text"],
      maxCostCny: 0,
      allowTools: false,
      allowWrite: false,
      allowBash: false,
      requireApprovalBeforeRun: true,
    },
    {
      role: "executor",
      provider: "deepseek",
      primaryModel: defaultDeepSeekModel,
      fallbackModels: [],
      requiredCapabilities: ["text"],
      allowTools: true,
      allowWrite: true,
      allowBash: true,
      requireApprovalBeforeRun: true,
    },
    {
      role: "reviewer",
      provider: "deepseek",
      primaryModel: defaultDeepSeekModel,
      fallbackModels: [],
      requiredCapabilities: ["text"],
      allowTools: true,
      allowWrite: false,
      allowBash: false,
      requireApprovalBeforeRun: false,
    },
    {
      role: "verifier",
      provider: "deepseek",
      primaryModel: defaultDeepSeekModel,
      fallbackModels: [],
      requiredCapabilities: ["text"],
      allowTools: true,
      allowWrite: false,
      allowBash: true,
      requireApprovalBeforeRun: false,
    },
    {
      role: "summarizer",
      provider: "deepseek",
      primaryModel: defaultDeepSeekModel,
      fallbackModels: [],
      requiredCapabilities: ["text"],
      maxCostCny: 0,
      allowTools: false,
      allowWrite: false,
      allowBash: false,
      requireApprovalBeforeRun: false,
    },
    {
      role: "vision",
      provider: "",
      primaryModel: "",
      fallbackModels: [],
      requiredCapabilities: ["vision"],
      allowTools: false,
      allowWrite: false,
      allowBash: false,
      requireApprovalBeforeRun: true,
    },
    {
      role: "image",
      provider: "",
      primaryModel: "",
      fallbackModels: [],
      requiredCapabilities: ["image"],
      allowTools: false,
      allowWrite: false,
      allowBash: false,
      requireApprovalBeforeRun: true,
    },
  ],
};

export const defaultConfig: LinghunConfig = {
  language: "zh-CN",
  defaultModel: defaultLinghunModel,
  providers: {
    deepseek: {
      type: "deepseek",
      baseUrl: process.env.LINGHUN_DEEPSEEK_BASE_URL ?? DEFAULT_DEEPSEEK_BASE_URL,
      apiKey: process.env.LINGHUN_DEEPSEEK_API_KEY,
      model: defaultDeepSeekModel,
    },
    minimax: {
      type: "openai-compatible",
      baseUrl: process.env.LINGHUN_MINIMAX_BASE_URL ?? DEFAULT_MINIMAX_BASE_URL,
      apiKey: process.env.LINGHUN_MINIMAX_API_KEY,
      model: process.env.LINGHUN_MINIMAX_MODEL ?? MINIMAX_API_MODELS[0],
      endpointProfile: "chat_completions",
      compatibilityProfile: "strict_openai_compatible",
    },
    uberllm: {
      type: "openai-compatible",
      baseUrl: process.env.LINGHUN_UBERLLM_BASE_URL ?? DEFAULT_UBERLLM_BASE_URL,
      apiKey: process.env.LINGHUN_UBERLLM_API_KEY,
      model: process.env.LINGHUN_UBERLLM_MODEL ?? UBERLLM_API_MODELS[0],
      endpointProfile: "chat_completions",
      compatibilityProfile: "strict_openai_compatible",
    },
    requesty: {
      type: "openai-compatible",
      baseUrl: process.env.LINGHUN_REQUESTY_BASE_URL ?? DEFAULT_REQUESTY_BASE_URL,
      apiKey: process.env.LINGHUN_REQUESTY_API_KEY,
      model: process.env.LINGHUN_REQUESTY_MODEL ?? REQUESTY_API_MODELS[0],
      endpointProfile: "chat_completions",
      compatibilityProfile: "strict_openai_compatible",
    },
    atlascloud: {
      type: "openai-compatible",
      baseUrl: process.env.LINGHUN_ATLASCLOUD_BASE_URL ?? DEFAULT_ATLASCLOUD_BASE_URL,
      apiKey: process.env.LINGHUN_ATLASCLOUD_API_KEY,
      model: process.env.LINGHUN_ATLASCLOUD_MODEL ?? ATLASCLOUD_API_MODELS[0],
      endpointProfile: "chat_completions",
      compatibilityProfile: "strict_openai_compatible",
    },
    atlara: {
      type: "openai-compatible",
      baseUrl: process.env.LINGHUN_ATLARA_BASE_URL ?? DEFAULT_ATLARA_BASE_URL,
      apiKey: process.env.LINGHUN_ATLARA_API_KEY,
      model: process.env.LINGHUN_ATLARA_MODEL ?? ATLARA_API_MODELS[0],
      endpointProfile: "chat_completions",
      compatibilityProfile: "strict_openai_compatible",
    },
    infer: {
      type: "openai-compatible",
      baseUrl: process.env.LINGHUN_INFER_BASE_URL ?? DEFAULT_INFER_BASE_URL,
      apiKey: process.env.LINGHUN_INFER_API_KEY,
      model: process.env.LINGHUN_INFER_MODEL ?? INFER_API_MODELS[0],
      endpointProfile: "chat_completions",
      compatibilityProfile: "strict_openai_compatible",
    },
    bf16: {
      type: "openai-compatible",
      baseUrl: process.env.LINGHUN_BF16_BASE_URL ?? DEFAULT_BF16_BASE_URL,
      apiKey: process.env.LINGHUN_BF16_API_KEY,
      model: process.env.LINGHUN_BF16_MODEL ?? BF16_API_MODELS[0],
      endpointProfile: "chat_completions",
      compatibilityProfile: "strict_openai_compatible",
    },
    straitly: {
      type: "openai-compatible",
      baseUrl: process.env.LINGHUN_STRAITLY_BASE_URL ?? DEFAULT_STRAITLY_BASE_URL,
      apiKey: process.env.LINGHUN_STRAITLY_API_KEY,
      model: process.env.LINGHUN_STRAITLY_MODEL ?? STRAITLY_API_MODELS[0],
      endpointProfile: "chat_completions",
      compatibilityProfile: "strict_openai_compatible",
    },
    trustedrouter: {
      type: "openai-compatible",
      baseUrl: process.env.LINGHUN_TRUSTEDROUTER_BASE_URL ?? DEFAULT_TRUSTEDROUTER_BASE_URL,
      apiKey: process.env.LINGHUN_TRUSTEDROUTER_API_KEY,
      model: process.env.LINGHUN_TRUSTEDROUTER_MODEL ?? TRUSTEDROUTER_API_MODELS[0],
      endpointProfile: "chat_completions",
      compatibilityProfile: "strict_openai_compatible",
    },
    scrokroad: {
      type: "openai-compatible",
      baseUrl: process.env.LINGHUN_SCROKROAD_BASE_URL ?? DEFAULT_SCROKROAD_BASE_URL,
      apiKey: process.env.LINGHUN_SCROKROAD_API_KEY,
      model: process.env.LINGHUN_SCROKROAD_MODEL ?? SCROKROAD_API_MODELS[0],
      endpointProfile: "chat_completions",
      compatibilityProfile: "strict_openai_compatible",
    },
    "openai-compatible": {
      type: "openai-compatible",
      baseUrl: process.env.LINGHUN_OPENAI_BASE_URL,
      apiKey: process.env.LINGHUN_OPENAI_API_KEY,
      model: process.env.LINGHUN_OPENAI_MODEL ?? openAiCompatibleModelPlaceholder,
      endpointProfile: defaultOpenAiEndpointProfile,
      compatibilityProfile: "strict_openai_compatible",
      includeUsage: parseEnvBoolean(process.env.LINGHUN_OPENAI_INCLUDE_USAGE),
    },
    gemini: {
      type: "gemini",
      baseUrl: process.env.LINGHUN_GEMINI_BASE_URL,
      apiKey: process.env.LINGHUN_GEMINI_API_KEY,
      model: process.env.LINGHUN_GEMINI_MODEL ?? "gemini-3.5-flash",
      endpointProfile: "chat_completions",
      compatibilityProfile: "gemini",
    },
    grok: {
      type: "grok",
      baseUrl: process.env.LINGHUN_GROK_BASE_URL,
      apiKey: process.env.LINGHUN_GROK_API_KEY,
      model: process.env.LINGHUN_GROK_MODEL ?? "grok-4.20-reasoning",
      endpointProfile: "responses",
      compatibilityProfile: "grok",
    },
  },
  modelRoutes: defaultModelRoutes,
  permission: {
    defaultMode: "default",
  },
  mcp: {
    enabledServers: ["codebase-memory"],
    servers: {
      "codebase-memory": {
        command: process.env[CODEBASE_MEMORY_ENV] ?? CODEBASE_MEMORY_COMMAND,
        args: [],
      },
    },
  },
  storage: {
    projectData: { scope: "project" },
    userData: { scope: "user" },
    sessions: { scope: "user" },
    memory: {
      project: { scope: "project" },
      user: { scope: "user" },
      session: { scope: "project" },
    },
    index: { scope: "project" },
    logs: { scope: "user" },
    jobs: { scope: "user" },
    cache: { scope: "user" },
  },
  index: {
    enabled: true,
    mode: "fast",
    ignoreFile: ".cbmignore",
  },
  promptCache: {
    enabled: true,
    systemTtl: "5m",
  },
  skills: {
    enabled: true,
    projectDir: ".linghun/skills",
    userDir: "~/.linghun/skills",
    disabledIds: [],
    trustedIds: [],
  },
  workflows: {
    enabled: true,
    disabledIds: [],
  },
  hooks: {
    enabled: false,
    timeoutMs: 5_000,
    outputLimitBytes: 4_096,
    projectTrusted: false,
    disabledIds: [],
    trustedIds: [],
  },
  plugins: {
    enabled: true,
    projectDir: ".linghun/plugins",
    userDir: "~/.linghun/plugins",
    disabledIds: [],
    trustedIds: [],
  },
  remote: {
    enabled: false,
    channels: {
      feishu: {
        enabled: false,
        type: "feishu",
        transport: "official_cli",
        cliPath: process.env.LINGHUN_FEISHU_CLI ?? "feishu-cli",
        redactionPolicy: "summary_only",
        allowedEventTypes: [
          "approval_request",
          "job_status",
          "job_report",
          "verification_result",
          "failure_summary",
          "stable_point_result",
          "index_result",
        ],
        trustedSources: [],
        inboundMode: "none",
      },
      wecom: {
        enabled: false,
        type: "wecom",
        transport: "official_cli",
        cliPath: "wecom-cli",
        redactionPolicy: "summary_only",
        allowedEventTypes: [
          "approval_request",
          "job_status",
          "job_report",
          "verification_result",
          "failure_summary",
          "stable_point_result",
          "index_result",
        ],
        trustedSources: [],
        inboundMode: "none",
      },
      dingtalk: {
        enabled: false,
        type: "dingtalk",
        transport: "official_cli",
        cliPath: "dws",
        redactionPolicy: "summary_only",
        allowedEventTypes: [
          "approval_request",
          "job_status",
          "job_report",
          "verification_result",
          "failure_summary",
          "stable_point_result",
          "index_result",
        ],
        trustedSources: [],
        inboundMode: "none",
      },
    },
  },
  nativeRunner: {
    enabled: false,
    expectedProtocol: "linghun-native-runner-prototype.v1",
    source: "disabled",
    timeoutMs: 60_000,
  },
  workspaceTrust: {
    level: "trusted",
    recorded: false,
  },
};

export function getUserConfigDir(home = homedir()): string {
  return process.env.LINGHUN_CONFIG_DIR || join(home, ".linghun");
}

export function getProjectConfigDir(projectPath = process.cwd()): string {
  return join(projectPath, ".linghun");
}

export function getUserDataDir(home = homedir()): string {
  return process.env.LINGHUN_DATA_DIR || join(home, ".linghun", "data");
}

export function getSessionRootDir(home = homedir()): string {
  return join(getUserDataDir(home), "sessions");
}

export type ResolvedStoragePaths = {
  projectData: string;
  userData: string;
  sessions: string;
  memoryProject: string;
  memoryUser: string;
  memorySession: string;
  index: string;
  logs: string;
  jobs: string;
  cache: string;
  agentRuns: string;
  failures: string;
};

export function resolveStoragePaths(
  config: LinghunConfig = defaultConfig,
  projectPath = process.cwd(),
  home = homedir(),
): ResolvedStoragePaths {
  const userData = resolveStorageLocation(config.storage.userData, projectPath, home, "");
  const projectData = resolveStorageLocation(config.storage.projectData, projectPath, home, "");
  const projectMemoryPath = resolveGitCommonProjectRoot(projectPath);
  return {
    projectData,
    userData,
    sessions: resolveStorageLocation(config.storage.sessions, projectPath, home, "sessions"),
    memoryProject: resolveStorageLocation(
      config.storage.memory.project,
      projectMemoryPath,
      home,
      "memory",
    ),
    memoryUser: resolveStorageLocation(config.storage.memory.user, projectPath, home, "memory"),
    memorySession: resolveStorageLocation(
      config.storage.memory.session,
      projectPath,
      home,
      join("memory", "session"),
    ),
    index: resolveStorageLocation(config.storage.index, projectPath, home, "index"),
    logs: resolveStorageLocation(config.storage.logs, projectPath, home, "logs"),
    jobs: resolveStorageLocation(config.storage.jobs, projectPath, home, "jobs"),
    cache: resolveStorageLocation(
      process.env.LINGHUN_DATA_DIR && config.storage.cache.scope === "user"
        ? { scope: "project" }
        : config.storage.cache,
      projectPath,
      home,
      "cache",
    ),
    agentRuns: resolveStorageLocation({ scope: "project" }, projectPath, home, "agent-runs"),
    failures: resolveStorageLocation({ scope: "project" }, projectPath, home, "failures"),
  };
}

function resolveGitCommonProjectRoot(projectPath: string): string {
  const resolvedProjectPath = resolve(projectPath);
  let candidate = resolvedProjectPath;
  try {
    while (true) {
      const dotGitPath = join(candidate, ".git");
      if (existsSync(dotGitPath)) {
        const gitRoot = realpathSync(candidate);
        if (statSync(dotGitPath).isDirectory()) return gitRoot;
        const gitDirMatch = readFileSync(dotGitPath, "utf8").match(/^gitdir:\s*(.+)\s*$/imu);
        if (!gitDirMatch?.[1]) return gitRoot;
        const gitDir = realpathSync(resolve(gitRoot, gitDirMatch[1]));
        const commonDirPath = join(gitDir, "commondir");
        if (!existsSync(commonDirPath)) return gitRoot;
        const commonDir = realpathSync(resolve(gitDir, readFileSync(commonDirPath, "utf8").trim()));
        if (!sameCanonicalPath(dirname(gitDir), join(commonDir, "worktrees"))) return gitRoot;
        const backlink = realpathSync(readFileSync(join(gitDir, "gitdir"), "utf8").trim());
        if (!sameCanonicalPath(backlink, join(gitRoot, ".git"))) return gitRoot;
        return basename(commonDir) === ".git" ? dirname(commonDir) : commonDir;
      }
      const parent = dirname(candidate);
      if (parent === candidate) return resolvedProjectPath;
      candidate = parent;
    }
  } catch {
    return resolvedProjectPath;
  }
}

function sameCanonicalPath(left: string, right: string): boolean {
  const caseInsensitive = process.platform === "win32";
  return (
    canonicalPathForCompare(normalizePathSeparators(resolve(left)), caseInsensitive) ===
    canonicalPathForCompare(normalizePathSeparators(resolve(right)), caseInsensitive)
  );
}

function resolveStorageLocation(
  location: StorageLocation,
  projectPath: string,
  home: string,
  defaultSubdir: string,
): string {
  if (location.scope === "custom" && location.path) {
    return location.path;
  }

  // When LINGHUN_DATA_DIR is set and scope is "project", use a project-namespaced
  // subdirectory under the isolated data dir instead of writing to .linghun in the
  // project source directory. This ensures full runtime data isolation for testing,
  // multi-window, and development scenarios.
  const dataRoot = process.env.LINGHUN_DATA_DIR;
  if (location.scope === "project" && dataRoot) {
    const projectNamespace = join("projects", createProjectDataNamespace(projectPath));
    return defaultSubdir
      ? join(dataRoot, projectNamespace, defaultSubdir)
      : join(dataRoot, projectNamespace);
  }

  const root =
    location.scope === "project" ? getProjectConfigDir(projectPath) : getUserDataDir(home);
  return defaultSubdir ? join(root, defaultSubdir) : root;
}

export function createProjectDataNamespace(projectPath: string): string {
  const canonical = canonicalPathForCompare(normalizePathSeparators(resolve(projectPath)), true);
  const hash = createHash("sha256").update(canonical).digest("hex").slice(0, 16);
  const readable = sanitizeProjectNamespaceSegment(basename(resolve(projectPath)) || "project");
  return `${readable}-${hash}`;
}

function sanitizeProjectNamespaceSegment(value: string): string {
  const safe = value
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48);
  return safe || "project";
}

export function getProjectSettingsPath(projectPath = process.cwd()): string {
  return join(getProjectConfigDir(projectPath), "settings.json");
}

export function getUserSettingsPath(home = homedir()): string {
  return join(getUserConfigDir(home), "settings.json");
}

export function getProviderEnvPath(home = homedir()): string {
  return join(getUserConfigDir(home), providerEnvFileName);
}

export async function providerEnvExists(home = homedir()): Promise<boolean> {
  try {
    await stat(getProviderEnvPath(home));
    return true;
  } catch {
    return false;
  }
}

export async function ensureProviderEnvTemplate(home = homedir()): Promise<string> {
  const path = getProviderEnvPath(home);
  if (await providerEnvExists(home)) {
    return path;
  }
  await mkdir(dirname(path), { recursive: true });
  const tempPath = createAtomicTempPath(path);
  await writeFile(tempPath, providerEnvTemplate, "utf8");
  try {
    await rename(tempPath, path);
  } catch (error) {
    if (isAtomicReplaceConflict(error) && (await providerEnvExists(home))) {
      await rm(tempPath, { force: true });
      return path;
    }
    await rm(tempPath, { force: true });
    throw error;
  }
  return path;
}

export async function saveProviderEnvSetup(
  setup: ProviderEnvSetup,
  home = homedir(),
): Promise<string> {
  const validated = validateProviderEnvSetup(setup);
  const path = getProviderEnvPath(home);
  await mkdir(dirname(path), { recursive: true });
  const tempPath = createAtomicTempPath(path);
  await writeFile(tempPath, formatProviderEnv(validated), "utf8");
  await replaceProviderEnvFile(tempPath, path);
  return path;
}

function createAtomicTempPath(path: string): string {
  return `${path}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`;
}

async function replaceProviderEnvFile(tempPath: string, path: string): Promise<void> {
  try {
    await rename(tempPath, path);
    return;
  } catch (error) {
    if (!isAtomicReplaceConflict(error)) {
      await rm(tempPath, { force: true });
      throw error;
    }
  }
  const backupPath = `${path}.${process.pid}.${Date.now()}.${randomUUID()}.bak`;
  try {
    await copyFile(path, backupPath);
    await copyFile(tempPath, path);
  } catch (error) {
    try {
      await copyFile(backupPath, path);
    } catch (restoreError) {
      lastConfigRecoveryWarning = {
        path,
        reason: `provider.env backup restore failed after replace error: ${formatDiagnosticError(restoreError)}`,
        recoveredAt: new Date().toISOString(),
      };
    }
    await rm(tempPath, { force: true });
    await rm(backupPath, { force: true });
    throw error;
  }
  await rm(tempPath, { force: true });
  await rm(backupPath, { force: true });
}

function isAtomicReplaceConflict(error: unknown): boolean {
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  return code === "EEXIST" || code === "EPERM";
}

export async function readProviderEnvValues(home = homedir()): Promise<Record<string, string>> {
  const path = getProviderEnvPath(home);
  const raw = await readFile(path, "utf8");
  return parseProviderEnv(raw, path);
}

export function validateProviderEnvSetup(setup: ProviderEnvSetup): ProviderEnvSetup {
  const baseUrl = setup.baseUrl.trim();
  const apiKey = setup.apiKey;
  const model = setup.model.trim();
  const providerType = setup.providerType ?? "openai-compatible";
  const endpointProfile = setup.endpointProfile ?? "chat_completions";
  const reasoningLevel =
    providerType === "grok"
      ? undefined
      : normalizeReasoningLevel(setup.reasoningLevel ?? "Medium");
  if (reasoningLevel) {
    assertProviderReasoningLevel(providerType, endpointProfile, reasoningLevel);
  }
  validateProviderBaseUrl(baseUrl);
  validateProviderApiKey(apiKey);
  validateProviderModel(model);
  return {
    ...setup,
    baseUrl,
    apiKey,
    model,
    reasoningLevel,
    endpointProfile,
    includeUsage: setup.includeUsage ?? false,
    auxModel: setup.auxModel?.trim(),
  };
}

function validateProviderBaseUrl(value: string): void {
  if (!value) {
    throw new Error("API 地址不能为空。");
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("这个地址看起来不对，请填写 root API 地址，例如 https://example.com/v1。");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      "这个地址看起来不对，请填写 http/https root API 地址，例如 https://example.com/v1。",
    );
  }
  if (parsed.search || parsed.hash) {
    throw new Error(
      "API 地址不要包含 query、fragment 或 token 参数，请填写 root API 地址，例如 https://example.com/v1。",
    );
  }
  if (/\/(chat\/completions|responses)\/?$/u.test(parsed.pathname)) {
    throw new Error(
      "API 地址应为 root baseUrl，例如 https://example.com/v1，不要包含 /chat/completions 或 /responses。",
    );
  }
}

function validateProviderApiKey(value: string): void {
  if (!value) {
    throw new Error("API key 不能为空。");
  }
  if (!value.trim()) {
    throw new Error("API key 不能为空。");
  }
  if (value !== value.trim()) {
    throw new Error("API key 首尾不要包含空格，请重新粘贴单行 key。");
  }
  if (/\r|\n/u.test(value)) {
    throw new Error("API key 不能包含换行，请重新粘贴单行 key。");
  }
  if (
    value.startsWith("'") ||
    value.startsWith('"') ||
    value.endsWith("'") ||
    value.endsWith('"')
  ) {
    throw new Error("API key 不需要包裹引号，请去掉首尾引号。");
  }
}

function validateProviderModel(value: string): void {
  if (!value) {
    throw new Error("模型名称不能为空。");
  }
}

function normalizeReasoningLevel(value: string): ReasoningLevel {
  const normalized = value.trim().toLowerCase();
  if (!normalized) return "Medium";
  if (normalized === "low") return "Low";
  if (normalized === "medium") return "Medium";
  if (normalized === "high") return "High";
  if (normalized === "xhigh") return "XHigh";
  if (normalized === "max") return "Max";
  throw new ReasoningLevelUnsupportedError(
    "推理等级可选 Low / Medium / High / XHigh / Max，默认 Medium。",
  );
}

function assertProviderReasoningLevel(
  providerType: ProviderConfig["type"],
  endpointProfile: EndpointProfile | undefined,
  reasoningLevel: ReasoningLevel,
): void {
  if (providerType === "deepseek" || providerType === "grok") return;
  const isStandardLevel =
    reasoningLevel === "Low" || reasoningLevel === "Medium" || reasoningLevel === "High";
  if (
    (providerType === "gemini" ||
      (providerType === "openai-compatible" && endpointProfile === "anthropic_messages")) &&
    !isStandardLevel
  ) {
    const providerName = providerType === "gemini" ? "Gemini" : "Anthropic Messages";
    throw new ReasoningLevelUnsupportedError(
      `${providerName} 不支持推理等级 ${reasoningLevel}；当前仅支持 Low / Medium / High。`,
    );
  }
  if (
    providerType === "openai-compatible" &&
    endpointProfile !== "responses" &&
    (reasoningLevel === "XHigh" || reasoningLevel === "Max")
  ) {
    throw new ReasoningLevelUnsupportedError(
      `OpenAI-compatible ${endpointProfile ?? "chat_completions"} 不支持推理等级 ${reasoningLevel}；XHigh / Max 仅支持 Responses。`,
    );
  }
}

function normalizeProviderConfigReasoning(provider: ProviderConfig): ProviderConfig {
  if (provider.reasoningLevel === undefined || typeof provider.reasoningLevel !== "string") {
    return provider;
  }
  return {
    ...provider,
    reasoningLevel: normalizeReasoningLevel(provider.reasoningLevel),
  };
}

function formatProviderEnv(setup: ProviderEnvSetup): string {
  const providerType = setup.providerType ?? "openai-compatible";
  const prefix =
    providerType === "gemini"
      ? "LINGHUN_GEMINI"
      : providerType === "grok"
        ? "LINGHUN_GROK"
        : "LINGHUN_OPENAI";
  const lines = [
    "# Linghun private provider config. Do not commit this file.",
    "# Shell env variables with the same names have higher priority.",
    `${prefix}_BASE_URL=${setup.baseUrl}`,
    `${prefix}_API_KEY=${setup.apiKey}`,
    `${prefix}_MODEL=${setup.model}`,
  ];
  if (providerType === "openai-compatible") {
    lines.push(
      `LINGHUN_OPENAI_ENDPOINT_PROFILE=${setup.endpointProfile ?? "chat_completions"}`,
      `LINGHUN_OPENAI_INCLUDE_USAGE=${setup.includeUsage === true ? "true" : "false"}`,
    );
  }
  if (providerType !== "grok") {
    lines.push(`LINGHUN_INFERENCE_LEVEL=${setup.reasoningLevel ?? "Medium"}`);
  }
  lines.push(
    `LINGHUN_AUX_MODEL=${setup.auxModel ?? ""}`,
    "",
  );
  return lines.join("\n");
}

function parseProviderEnv(raw: string, path: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [index, line] of raw.split(/\r?\n/u).entries()) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const equalsIndex = trimmed.indexOf("=");
    if (equalsIndex <= 0) {
      throw new Error(`${path}:${index + 1} 不是有效的 KEY=VALUE 行。`);
    }
    const key = trimmed.slice(0, equalsIndex).trim();
    if (!providerEnvKeys.has(key)) {
      continue;
    }
    const rawValue = trimmed.slice(equalsIndex + 1).trim();
    values[key] = unquoteProviderEnvValue(rawValue, path, index + 1);
  }
  return values;
}

function unquoteProviderEnvValue(value: string, path: string, line: number): string {
  if (!value) return "";
  const quote = value[0];
  if (quote !== "'" && quote !== '"') {
    return value;
  }
  if (!value.endsWith(quote) || value.length === 1) {
    throw new Error(`${path}:${line} 引号不完整，请检查 provider.env。`);
  }
  return value.slice(1, -1);
}

/**
 * Settings of the preset providers from the shell or provider.env. Saved project settings
 * never hold the key, so it has to be read again on every load.
 */
function presetProviderOverrides(
  values: Record<string, string>,
): Record<string, Partial<ProviderConfig>> {
  const overrides: Record<string, Partial<ProviderConfig>> = {};
  for (const [providerId, prefix] of Object.entries(presetProviderEnvPrefixes)) {
    const read = (name: string) =>
      process.env[`LINGHUN_${prefix}_${name}`] || values[`LINGHUN_${prefix}_${name}`];
    const baseUrl = read("BASE_URL");
    const apiKey = read("API_KEY");
    const model = read("MODEL");
    if (baseUrl || apiKey || model) {
      overrides[providerId] = {
        ...(baseUrl ? { baseUrl } : {}),
        ...(apiKey ? { apiKey } : {}),
        ...(model ? { model } : {}),
      };
    }
  }
  return overrides;
}

type ProviderEnvConfig = Partial<LinghunConfig> & {
  presetProviders: Record<string, Partial<ProviderConfig>>;
};

function providerEnvToConfig(values: Record<string, string>): Partial<LinghunConfig> {
  const hasCompleteShellOpenAiProvider = Boolean(
    process.env.LINGHUN_OPENAI_BASE_URL &&
      process.env.LINGHUN_OPENAI_API_KEY &&
      process.env.LINGHUN_OPENAI_MODEL,
  );
  const hasCompleteShellDeepSeekProvider = Boolean(
    process.env.LINGHUN_DEEPSEEK_BASE_URL &&
      process.env.LINGHUN_DEEPSEEK_API_KEY &&
      process.env.LINGHUN_DEEPSEEK_MODEL,
  );
  const hasCompleteShellGeminiProvider = Boolean(
    process.env.LINGHUN_GEMINI_BASE_URL &&
      process.env.LINGHUN_GEMINI_API_KEY &&
      process.env.LINGHUN_GEMINI_MODEL,
  );
  const hasCompleteShellGrokProvider = Boolean(
    process.env.LINGHUN_GROK_BASE_URL &&
      process.env.LINGHUN_GROK_API_KEY &&
      process.env.LINGHUN_GROK_MODEL,
  );
  const hasMainProviderValue = Boolean(
    hasCompleteShellOpenAiProvider ||
      values.LINGHUN_OPENAI_BASE_URL ||
      values.LINGHUN_OPENAI_API_KEY ||
      values.LINGHUN_OPENAI_MODEL,
  );
  const hasDeepSeekProviderValue = Boolean(
    hasCompleteShellDeepSeekProvider ||
      values.LINGHUN_DEEPSEEK_BASE_URL ||
      values.LINGHUN_DEEPSEEK_API_KEY ||
      values.LINGHUN_DEEPSEEK_MODEL ||
      values.LINGHUN_DEEPSEEK_ENDPOINT_PROFILE ||
      process.env.LINGHUN_DEEPSEEK_ENDPOINT_PROFILE,
  );
  const hasGeminiProviderValue = Boolean(
    hasCompleteShellGeminiProvider ||
      values.LINGHUN_GEMINI_BASE_URL ||
      values.LINGHUN_GEMINI_API_KEY ||
      values.LINGHUN_GEMINI_MODEL,
  );
  const hasGrokProviderValue = Boolean(
    hasCompleteShellGrokProvider ||
      values.LINGHUN_GROK_BASE_URL ||
      values.LINGHUN_GROK_API_KEY ||
      values.LINGHUN_GROK_MODEL,
  );
  const providerConfig: Record<string, ProviderConfig> = {};
  const cheaperInferenceKey = (
    process.env.LINGHUN_CHEAPER_INFERENCE_API_KEY ?? values.LINGHUN_CHEAPER_INFERENCE_API_KEY
  )?.trim();
  if (cheaperInferenceKey) {
    validateProviderApiKey(cheaperInferenceKey);
    providerConfig["cheaper-inference"] = {
      type: "openai-compatible",
      baseUrl: "https://api.cheaperinference.com/v1",
      apiKey: cheaperInferenceKey,
      model:
        (process.env.LINGHUN_CHEAPER_INFERENCE_MODEL ?? values.LINGHUN_CHEAPER_INFERENCE_MODEL)?.trim() ||
        "gpt-5.4-mini",
      endpointProfile: "chat_completions",
      compatibilityProfile: "strict_openai_compatible",
    };
  }
  const aiApiNetworkKey = (
    process.env.LINGHUN_AIAPI_NETWORK_API_KEY ?? values.LINGHUN_AIAPI_NETWORK_API_KEY
  )?.trim();
  if (aiApiNetworkKey) {
    validateProviderApiKey(aiApiNetworkKey);
    providerConfig["aiapi-network"] = {
      type: "openai-compatible",
      baseUrl: DEFAULT_AIAPI_NETWORK_BASE_URL,
      apiKey: aiApiNetworkKey,
      model:
        (process.env.LINGHUN_AIAPI_NETWORK_MODEL ?? values.LINGHUN_AIAPI_NETWORK_MODEL)?.trim() ||
        AIAPI_NETWORK_API_MODELS[0],
      endpointProfile: "chat_completions",
      compatibilityProfile: "strict_openai_compatible",
    };
  }
  if (
    !hasMainProviderValue &&
    !hasDeepSeekProviderValue &&
    !hasGeminiProviderValue &&
    !hasGrokProviderValue
  ) {
    // A secondary provider must not replace the user's primary model or routes.
    return Object.keys(providerConfig).length > 0 ? { providers: providerConfig } : {};
  }
  const openAiProvider: Partial<ProviderConfig> = {};
  if (hasMainProviderValue) {
    const endpointProfile = normalizeEndpointProfile(
      process.env.LINGHUN_OPENAI_ENDPOINT_PROFILE ?? values.LINGHUN_OPENAI_ENDPOINT_PROFILE,
    );
    const reasoningLevel = normalizeReasoningLevel(
      process.env.LINGHUN_INFERENCE_LEVEL || values.LINGHUN_INFERENCE_LEVEL || "Medium",
    );
    validateProviderEnvSetup({
      baseUrl: process.env.LINGHUN_OPENAI_BASE_URL ?? values.LINGHUN_OPENAI_BASE_URL ?? "",
      apiKey: process.env.LINGHUN_OPENAI_API_KEY ?? values.LINGHUN_OPENAI_API_KEY ?? "",
      model: process.env.LINGHUN_OPENAI_MODEL ?? values.LINGHUN_OPENAI_MODEL ?? "",
      endpointProfile,
      reasoningLevel,
    });
    if (values.LINGHUN_OPENAI_BASE_URL) openAiProvider.baseUrl = values.LINGHUN_OPENAI_BASE_URL;
    if (values.LINGHUN_OPENAI_API_KEY) openAiProvider.apiKey = values.LINGHUN_OPENAI_API_KEY;
    if (values.LINGHUN_OPENAI_MODEL) openAiProvider.model = values.LINGHUN_OPENAI_MODEL;
    openAiProvider.endpointProfile = endpointProfile;
    if (values.LINGHUN_OPENAI_INCLUDE_USAGE) {
      openAiProvider.includeUsage = parseEnvBoolean(values.LINGHUN_OPENAI_INCLUDE_USAGE);
    }
    openAiProvider.reasoningLevel = reasoningLevel;
    providerConfig["openai-compatible"] = {
      type: "openai-compatible",
      model:
        process.env.LINGHUN_OPENAI_MODEL ??
        openAiProvider.model ??
        openAiCompatibleModelPlaceholder,
      ...openAiProvider,
    };
  }
  const deepSeekProvider: Partial<ProviderConfig> = {};
  if (hasDeepSeekProviderValue) {
    if (values.LINGHUN_DEEPSEEK_BASE_URL)
      deepSeekProvider.baseUrl = values.LINGHUN_DEEPSEEK_BASE_URL;
    if (values.LINGHUN_DEEPSEEK_API_KEY) deepSeekProvider.apiKey = values.LINGHUN_DEEPSEEK_API_KEY;
    if (values.LINGHUN_DEEPSEEK_MODEL) deepSeekProvider.model = values.LINGHUN_DEEPSEEK_MODEL;
    const deepSeekEndpointProfile =
      process.env.LINGHUN_DEEPSEEK_ENDPOINT_PROFILE ?? values.LINGHUN_DEEPSEEK_ENDPOINT_PROFILE;
    if (deepSeekEndpointProfile) {
      deepSeekProvider.endpointProfile = normalizeEndpointProfile(
        deepSeekEndpointProfile,
      );
    }
    providerConfig.deepseek = {
      type: "deepseek",
      model: process.env.LINGHUN_DEEPSEEK_MODEL ?? deepSeekProvider.model ?? defaultDeepSeekModel,
      ...deepSeekProvider,
    };
  }
  if (hasGeminiProviderValue) {
    const baseUrl = process.env.LINGHUN_GEMINI_BASE_URL ?? values.LINGHUN_GEMINI_BASE_URL ?? "";
    const apiKey = process.env.LINGHUN_GEMINI_API_KEY ?? values.LINGHUN_GEMINI_API_KEY ?? "";
    const model = process.env.LINGHUN_GEMINI_MODEL ?? values.LINGHUN_GEMINI_MODEL ?? "";
    const reasoningLevel = normalizeReasoningLevel(
      process.env.LINGHUN_INFERENCE_LEVEL || values.LINGHUN_INFERENCE_LEVEL || "Medium",
    );
    validateProviderEnvSetup({
      providerType: "gemini",
      baseUrl,
      apiKey,
      model,
      reasoningLevel,
    });
    providerConfig.gemini = {
      type: "gemini",
      baseUrl,
      apiKey,
      model,
      endpointProfile: "chat_completions",
      compatibilityProfile: "gemini",
      reasoningLevel,
    };
  }
  if (hasGrokProviderValue) {
    const baseUrl = process.env.LINGHUN_GROK_BASE_URL ?? values.LINGHUN_GROK_BASE_URL ?? "";
    const apiKey = process.env.LINGHUN_GROK_API_KEY ?? values.LINGHUN_GROK_API_KEY ?? "";
    const model = process.env.LINGHUN_GROK_MODEL ?? values.LINGHUN_GROK_MODEL ?? "";
    validateProviderEnvSetup({ providerType: "grok", baseUrl, apiKey, model });
    providerConfig.grok = {
      type: "grok",
      baseUrl,
      apiKey,
      model,
      endpointProfile: "responses",
      compatibilityProfile: "grok",
    };
  }
  const routeProvider = hasCompleteShellOpenAiProvider
    ? "openai-compatible"
    : hasCompleteShellDeepSeekProvider
      ? "deepseek"
      : hasCompleteShellGeminiProvider
        ? "gemini"
        : hasCompleteShellGrokProvider
          ? "grok"
          : hasMainProviderValue
            ? "openai-compatible"
            : hasDeepSeekProviderValue
              ? "deepseek"
              : hasGeminiProviderValue
                ? "gemini"
                : "grok";
  const model = providerConfig[routeProvider]?.model;
  return {
    ...(model ? { defaultModel: model } : {}),
    providers: providerConfig,
    modelRoutes: model
      ? {
          defaultModel: model,
          routes: defaultConfig.modelRoutes.routes.map((route) =>
            route.requiredCapabilities.includes("text")
              ? {
                  ...route,
                  provider: routeProvider,
                  primaryModel: model,
                  fallbackModels: [],
                }
              : route,
          ),
        }
      : undefined,
  };
}

async function readProviderEnvConfig(home = homedir()): Promise<ProviderEnvConfig> {
  const toConfig = (values: Record<string, string>): ProviderEnvConfig => ({
    ...providerEnvToConfig(values),
    presetProviders: presetProviderOverrides(values),
  });
  try {
    const values = await readProviderEnvValues(home);
    lastProviderEnvWarning = undefined;
    return toConfig(values);
  } catch (error) {
    if (error instanceof ReasoningLevelUnsupportedError) throw error;
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      lastProviderEnvWarning = undefined;
      return toConfig({});
    }
    lastProviderEnvWarning = {
      path: getProviderEnvPath(home),
      reason: error instanceof Error ? error.message : String(error),
    };
    return toConfig({});
  }
}

function mergeProviderEnvConfig(
  projectSettings: Partial<LinghunConfig>,
  { presetProviders, ...providerEnv }: ProviderEnvConfig,
): Partial<LinghunConfig> {
  // D.13J Block 1：记录 provider.env 在本次合并中真正覆盖了哪些字段。
  // doctor 据此对用户说明"~/.linghun/provider.env 已合并/覆盖了 modelRoutes/defaultModel/providers"。
  // 仅记录 provider id 列表，不记录任何 apiKey/baseUrl/model 值。
  const providerEnvProviderIds = [
    ...Object.keys(providerEnv.providers ?? {}),
    ...Object.keys(presetProviders),
  ];
  const applied =
    Boolean(providerEnv.defaultModel) ||
    Boolean(providerEnv.modelRoutes) ||
    providerEnvProviderIds.length > 0;
  if (applied) {
    lastProviderEnvMerge = {
      applied: true,
      overrodeModelRoutes: Boolean(providerEnv.modelRoutes && projectSettings.modelRoutes),
      overrodeDefaultModel:
        Boolean(providerEnv.defaultModel) && Boolean(projectSettings.defaultModel),
      providerIds: providerEnvProviderIds,
    };
  } else {
    lastProviderEnvMerge = {
      applied: false,
      overrodeModelRoutes: false,
      overrodeDefaultModel: false,
      providerIds: [],
    };
  }
  return {
    ...projectSettings,
    ...providerEnv,
    providers: {
      ...projectSettings.providers,
      ...providerEnv.providers,
      ...Object.fromEntries(
        Object.entries(presetProviders).map(([providerId, override]) => [
          providerId,
          {
            ...defaultConfig.providers[providerId],
            ...projectSettings.providers?.[providerId],
            ...override,
          } as ProviderConfig,
        ]),
      ),
    },
    modelRoutes:
      providerEnv.modelRoutes ??
      projectSettings.modelRoutes,
  };
}

async function readUserSettings(home = homedir()): Promise<Partial<LinghunConfig>> {
  try {
    const raw = await readFile(getUserSettingsPath(home), "utf8");
    return JSON.parse(raw) as Partial<LinghunConfig>;
  } catch {
    return {};
  }
}

async function loadUserLanguage(home = homedir()): Promise<Language | undefined> {
  const settings = await readUserSettings(home);
  return isLanguage(settings.language) ? settings.language : undefined;
}

function applyUserLanguage(
  projectSettings: Partial<LinghunConfig>,
  userLanguage: Language | undefined,
): Partial<LinghunConfig> {
  if (!userLanguage || isLanguage(projectSettings.language)) {
    return projectSettings;
  }
  return { ...projectSettings, language: userLanguage };
}

function isLanguage(value: unknown): value is Language {
  return value === "zh-CN" || value === "en-US";
}

export async function loadConfig(projectPath = process.cwd()): Promise<LinghunConfig> {
  const settingsPath = getProjectSettingsPath(projectPath);
  const userLanguage = await loadUserLanguage();
  const providerEnv = await readProviderEnvConfig();
  try {
    const raw = await readFile(settingsPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<LinghunConfig>;
    return validateConfig(
      mergeConfig(mergeProviderEnvConfig(applyUserLanguage(parsed, userLanguage), providerEnv)),
    );
  } catch (error) {
    if (error instanceof ReasoningLevelUnsupportedError) throw error;
    const baseInput = userLanguage ? { language: userLanguage } : {};
    const base = mergeConfig(mergeProviderEnvConfig(baseInput, providerEnv));
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      lastConfigRecoveryWarning = undefined;
      return base;
    }
    lastConfigRecoveryWarning = {
      path: settingsPath,
      reason: error instanceof Error ? error.message : String(error),
      recoveredAt: new Date().toISOString(),
    };
    return base;
  }
}

export async function saveDefaultModel(
  model: string,
  projectPath = process.cwd(),
): Promise<LinghunConfig> {
  const current = await loadConfig(projectPath);
  const resolved = resolveModelSelection(model, current.providers);
  const providerConfig = current.providers[resolved.provider];
  const next: LinghunConfig = {
    ...current,
    defaultModel: resolved.model,
    providers: {
      ...current.providers,
      [resolved.provider]: {
        ...providerConfig,
        model: resolved.model,
      },
    },
  };
  await writeConfig(projectPath, next);
  return next;
}

export async function saveModelRoute(
  role: ModelRole,
  model: string,
  projectPath = process.cwd(),
): Promise<LinghunConfig> {
  const current = await loadConfig(projectPath);
  const resolved = resolveModelSelection(model, current.providers);
  const next: LinghunConfig = {
    ...current,
    modelRoutes: {
      ...current.modelRoutes,
      routes: current.modelRoutes.routes.map((route) =>
        route.role === role
          ? { ...route, provider: resolved.provider, primaryModel: resolved.model }
          : route,
      ),
    },
  };
  await writeConfig(projectPath, next);
  return next;
}

// 桌面端权限设置写入：持久化默认权限模式（default / auto-review / plan / full-access）。
// 复用既有 load → mutate → writeConfig 链路，保持 secret 剥离与原子写一致。
export async function savePermissionMode(
  mode: PermissionMode,
  projectPath = process.cwd(),
): Promise<LinghunConfig> {
  const current = await loadConfig(projectPath);
  const next: LinghunConfig = {
    ...current,
    permission: {
      ...current.permission,
      defaultMode: mode,
    },
  };
  await writeConfig(projectPath, next);
  return next;
}

export async function saveExtensionEnablement(
  kind: "skills" | "plugins",
  id: string,
  enabled: boolean,
  projectPath = process.cwd(),
): Promise<LinghunConfig> {
  const current = await loadConfig(projectPath);
  const section = current[kind];
  const disabledIds = enabled
    ? section.disabledIds.filter((item) => item !== id)
    : stableUnique([...section.disabledIds, id]);
  const trustedIds = enabled ? stableUnique([...section.trustedIds, id]) : section.trustedIds;
  const next: LinghunConfig = {
    ...current,
    [kind]: {
      ...section,
      disabledIds,
      trustedIds,
    },
  };
  await writeConfig(projectPath, next);
  return next;
}

export async function resetExtensionTrustForInstall(
  kind: "skills" | "plugins",
  id: string,
  projectPath = process.cwd(),
): Promise<LinghunConfig> {
  const current = await loadConfig(projectPath);
  const section = current[kind];
  const next: LinghunConfig = {
    ...current,
    [kind]: {
      ...section,
      disabledIds: stableUnique([...section.disabledIds, id]),
      trustedIds: section.trustedIds.filter((item) => item !== id),
    },
  };
  await writeConfig(projectPath, next);
  return next;
}

export async function saveMcpServerConfig(
  id: string,
  server: McpServerConfig,
  enabled: boolean,
  projectPath = process.cwd(),
): Promise<LinghunConfig> {
  const current = await loadConfig(projectPath);
  const signature = mcpServerSignature(server);
  const duplicate = Object.entries(current.mcp.servers).find(
    ([existingId, existing]) => existingId !== id && mcpServerSignature(existing) === signature,
  );
  if (duplicate) {
    throw new Error(
      `MCP server duplicate: ${id} has the same transport signature as ${duplicate[0]}. Use the existing MCP server id or change command/url before adding a second entry.`,
    );
  }
  const enabledServers = enabled
    ? stableUnique([...current.mcp.enabledServers, id])
    : current.mcp.enabledServers.filter((item) => item !== id);
  const next: LinghunConfig = {
    ...current,
    mcp: {
      ...current.mcp,
      enabledServers,
      servers: {
        ...current.mcp.servers,
        [id]: server,
      },
    },
  };
  await writeConfig(projectPath, next);
  return next;
}

export function mcpServerSignature(server: McpServerConfig): string {
  if (server.transport === "sse" || server.url) {
    return `url:${(server.url ?? "").trim().replace(/\/+$/u, "")}`;
  }
  return `stdio:${server.command.trim()} ${(server.args ?? []).join(" ")}`.trim();
}

export async function removeMcpServerConfig(
  id: string,
  projectPath = process.cwd(),
): Promise<LinghunConfig> {
  const current = await loadConfig(projectPath);
  const { [id]: _removed, ...servers } = current.mcp.servers;
  const next: LinghunConfig = {
    ...current,
    mcp: {
      ...current.mcp,
      enabledServers: current.mcp.enabledServers.filter((item) => item !== id),
      servers,
    },
  };
  await writeConfig(projectPath, next);
  return next;
}

export async function saveWorkspaceTrust(
  level: WorkspaceTrustLevel,
  projectPath = process.cwd(),
): Promise<LinghunConfig> {
  const current = await loadConfig(projectPath);
  const now = new Date().toISOString();
  const next: LinghunConfig = {
    ...current,
    workspaceTrust: {
      level,
      recorded: true,
      trustedAt: level === "trusted" ? (current.workspaceTrust.trustedAt ?? now) : undefined,
      updatedAt: now,
    },
  };
  await writeConfig(projectPath, next);
  return next;
}

// 桌面端索引设置写入：持久化 index.enabled / mode / ignoreFile（真实底座字段）。
// 复用既有 load → mutate → writeConfig 链路，secret 剥离与原子写一致；不改索引运行时。
export async function saveIndexConfig(
  index: Pick<LinghunConfig["index"], "enabled" | "mode" | "ignoreFile">,
  projectPath = process.cwd(),
): Promise<LinghunConfig> {
  const current = await loadConfig(projectPath);
  const next: LinghunConfig = {
    ...current,
    index: {
      ...current.index,
      enabled: index.enabled,
      mode: index.mode,
      ignoreFile: index.ignoreFile,
    },
  };
  await writeConfig(projectPath, next);
  return next;
}

// 桌面端扩展项总开关写入：持久化 <kind>.enabled（skills/workflows/hooks/plugins）。
// 仅切换 enabled 字段，不动 disabledIds/trustedIds/目录；不加载或执行扩展运行时。
export async function saveExtensionSectionEnabled(
  kind: "skills" | "workflows" | "hooks" | "plugins",
  enabled: boolean,
  projectPath = process.cwd(),
): Promise<LinghunConfig> {
  const current = await loadConfig(projectPath);
  const next: LinghunConfig = {
    ...current,
    [kind]: {
      ...current[kind],
      enabled,
    },
  };
  await writeConfig(projectPath, next);
  return next;
}

export async function hasRecordedUserLanguage(home = homedir()): Promise<boolean> {
  return (await loadUserLanguage(home)) !== undefined;
}

export async function hasRecordedProjectLanguage(projectPath = process.cwd()): Promise<boolean> {
  try {
    const raw = await readFile(getProjectSettingsPath(projectPath), "utf8");
    const parsed = JSON.parse(raw) as Partial<LinghunConfig>;
    return isLanguage(parsed.language);
  } catch {
    return false;
  }
}

export async function saveUserLanguage(language: Language, home = homedir()): Promise<void> {
  const settingsPath = getUserSettingsPath(home);
  const current = await readUserSettings(home);
  await mkdir(dirname(settingsPath), { recursive: true });
  const tempPath = `${settingsPath}.${process.pid}.${Date.now()}.tmp`;
  const safe = removeSensitiveProjectSettings(current, { includeLanguage: false });
  await writeFile(tempPath, `${JSON.stringify({ ...safe, language }, null, 2)}\n`, "utf8");
  await rename(tempPath, settingsPath);
}

export async function saveProjectLanguage(
  language: Language,
  projectPath = process.cwd(),
): Promise<LinghunConfig> {
  const current = await loadConfig(projectPath);
  const next: LinghunConfig = { ...current, language };
  await writeConfig(projectPath, next, { includeLanguage: true });
  return next;
}

export async function saveLanguage(
  language: Language,
  projectPath = process.cwd(),
): Promise<LinghunConfig> {
  return saveProjectLanguage(language, projectPath);
}

function stableUnique(values: string[]): string[] {
  return Array.from(new Set(values)).sort((a, b) => a.localeCompare(b));
}

function normalizeEndpointProfile(value: string | undefined): EndpointProfile {
  const normalized = value?.trim().toLowerCase().replace(/-/g, "_");
  if (!normalized) return "chat_completions";
  if (normalized === "chat_completions") return "chat_completions";
  if (normalized === "responses") return "responses";
  if (normalized === "anthropic_messages") return "anthropic_messages";
  throw new Error("endpointProfile 可选 chat_completions / responses / anthropic_messages。");
}

function parseEnvBoolean(value: string | undefined): boolean {
  return value?.trim().toLowerCase() === "true";
}

async function writeConfig(
  projectPath: string,
  config: LinghunConfig,
  options: { includeLanguage?: boolean } = {},
): Promise<void> {
  const settingsPath = getProjectSettingsPath(projectPath);
  const hasProjectLanguage = await hasRecordedProjectLanguage(projectPath);
  await mkdir(dirname(settingsPath), { recursive: true });
  const tempPath = `${settingsPath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(
    tempPath,
    `${JSON.stringify(
      removeSensitiveProjectSettings(validateConfig(config), {
        includeLanguage: options.includeLanguage === true || hasProjectLanguage,
      }),
      null,
      2,
    )}\n`,
    "utf8",
  );
  await rename(tempPath, settingsPath);
}

function removeSensitiveProjectSettings(
  config: Partial<LinghunConfig>,
  options: { includeLanguage?: boolean } = {},
): Partial<LinghunConfig> {
  const safeConfig: Partial<LinghunConfig> = {
    ...config,
    providers: config.providers
      ? Object.fromEntries(
          Object.entries(config.providers).map(([providerId, provider]) => {
            const { apiKey: _apiKey, ...safeProvider } = provider;
            return [providerId, safeProvider];
          }),
        )
      : config.providers,
  };
  if (options.includeLanguage) {
    return safeConfig;
  }
  const { language: _language, ...projectSettings } = safeConfig;
  return projectSettings;
}

function validateConfig(config: LinghunConfig): LinghunConfig {
  assertRecord(config, "settings");
  if (config.language !== "zh-CN" && config.language !== "en-US") {
    throw new Error("settings.language must be zh-CN or en-US");
  }
  assertNonEmptyString(config.defaultModel, "settings.defaultModel");
  validateProviders(config.providers);
  validateModelRoutes(config.modelRoutes);
  validatePermission(config.permission);
  validateMcp(config.mcp);
  validateStorage(config.storage);
  validateIndex(config.index);
  validatePromptCache(config.promptCache);
  validateExtensions(config.skills, "settings.skills", true);
  validateExtensions(config.plugins, "settings.plugins", true);
  validateExtensions(config.workflows, "settings.workflows", false);
  validateHooks(config.hooks);
  validateRemote(config.remote);
  validateNativeRunner(config.nativeRunner);
  validateWorkspaceTrust(config.workspaceTrust);
  return config;
}

function validateProviders(providers: Record<string, ProviderConfig>): void {
  assertRecord(providers, "settings.providers");
  for (const [providerId, provider] of Object.entries(providers)) {
    assertRecord(provider, `settings.providers.${providerId}`);
    if (
      provider.type !== "deepseek" &&
      provider.type !== "openai-compatible" &&
      provider.type !== "gemini" &&
      provider.type !== "grok"
    ) {
      throw new Error(`settings.providers.${providerId}.type is invalid`);
    }
    assertNonEmptyString(provider.model, `settings.providers.${providerId}.model`);
    assertOptionalString(provider.baseUrl, `settings.providers.${providerId}.baseUrl`);
    assertOptionalString(provider.apiKey, `settings.providers.${providerId}.apiKey`);
    assertOptionalPositiveNumber(
      provider.maxOutputTokens,
      `settings.providers.${providerId}.maxOutputTokens`,
    );
    assertOptionalBoolean(provider.supportsTools, `settings.providers.${providerId}.supportsTools`);
    if (
      provider.endpointProfile !== undefined &&
      provider.endpointProfile !== "chat_completions" &&
      provider.endpointProfile !== "responses" &&
      provider.endpointProfile !== "anthropic_messages"
    ) {
      throw new Error(`settings.providers.${providerId}.endpointProfile is invalid`);
    }
    if (
      provider.compatibilityProfile !== undefined &&
      provider.compatibilityProfile !== "deepseek" &&
      provider.compatibilityProfile !== "strict_openai_compatible" &&
      provider.compatibilityProfile !== "permissive_openai_compatible" &&
      provider.compatibilityProfile !== "anthropic_messages" &&
      provider.compatibilityProfile !== "gemini" &&
      provider.compatibilityProfile !== "grok"
    ) {
      throw new Error(`settings.providers.${providerId}.compatibilityProfile is invalid`);
    }
    if (provider.reasoningLevel !== undefined) {
      assertOptionalString(
        provider.reasoningLevel,
        `settings.providers.${providerId}.reasoningLevel`,
      );
      assertProviderReasoningLevel(
        provider.type,
        provider.endpointProfile,
        provider.reasoningLevel,
      );
    }
    assertOptionalBoolean(provider.includeUsage, `settings.providers.${providerId}.includeUsage`);
    // D.13H：Anthropic Context Editing / cache_edits 字段校验。
    // contextEditingEnabled 必须是布尔；anthropicBetaHeaders 若存在必须是 string[]，
    // 允许空字符串（CCB filter(Boolean) 语义保留），由 providers 运行时自行过滤。
    assertOptionalBoolean(
      provider.contextEditingEnabled,
      `settings.providers.${providerId}.contextEditingEnabled`,
    );
    if (provider.anthropicBetaHeaders !== undefined) {
      const headersPath = `settings.providers.${providerId}.anthropicBetaHeaders`;
      if (!Array.isArray(provider.anthropicBetaHeaders)) {
        throw new Error(`${headersPath} must be an array of strings`);
      }
      for (const [headerIndex, headerValue] of provider.anthropicBetaHeaders.entries()) {
        if (typeof headerValue !== "string") {
          throw new Error(`${headersPath}.${headerIndex} must be a string`);
        }
      }
    }
  }
}

function validateModelRoutes(modelRoutes: ModelRouteConfig): void {
  assertRecord(modelRoutes, "settings.modelRoutes");
  assertNonEmptyString(modelRoutes.defaultModel, "settings.modelRoutes.defaultModel");
  if (!Array.isArray(modelRoutes.routes)) {
    throw new Error("settings.modelRoutes.routes must be an array");
  }
  for (const [index, route] of modelRoutes.routes.entries()) {
    const path = `settings.modelRoutes.routes.${index}`;
    assertRecord(route, path);
    assertModelRole(route.role, `${path}.role`);
    assertString(route.provider, `${path}.provider`);
    assertString(route.primaryModel, `${path}.primaryModel`);
    assertStringArray(route.fallbackModels, `${path}.fallbackModels`);
    if (!Array.isArray(route.requiredCapabilities)) {
      throw new Error(`${path}.requiredCapabilities must be an array`);
    }
    for (const [capabilityIndex, capability] of route.requiredCapabilities.entries()) {
      assertCapability(capability, `${path}.requiredCapabilities.${capabilityIndex}`);
    }
    assertOptionalPositiveNumber(route.maxInputTokens, `${path}.maxInputTokens`);
    assertOptionalPositiveNumber(route.maxOutputTokens, `${path}.maxOutputTokens`);
    assertOptionalNonNegativeNumber(route.maxCostCny, `${path}.maxCostCny`);
    assertBoolean(route.allowTools, `${path}.allowTools`);
    assertBoolean(route.allowWrite, `${path}.allowWrite`);
    assertBoolean(route.allowBash, `${path}.allowBash`);
    assertBoolean(route.requireApprovalBeforeRun, `${path}.requireApprovalBeforeRun`);
  }
}

function validatePermission(permission: LinghunConfig["permission"]): void {
  assertRecord(permission, "settings.permission");
  if (
    permission.defaultMode !== "default" &&
    permission.defaultMode !== "auto-review" &&
    permission.defaultMode !== "plan" &&
    permission.defaultMode !== "full-access"
  ) {
    throw new Error("settings.permission.defaultMode is invalid");
  }
}

function validateMcp(mcp: LinghunConfig["mcp"]): void {
  assertRecord(mcp, "settings.mcp");
  assertStringArray(mcp.enabledServers, "settings.mcp.enabledServers");
  assertRecord(mcp.servers, "settings.mcp.servers");
  for (const [serverId, server] of Object.entries(mcp.servers)) {
    const path = `settings.mcp.servers.${serverId}`;
    assertRecord(server, path);
    if (server.transport === "sse" || server.url !== undefined) {
      assertOptionalString(server.command, `${path}.command`);
      assertNonEmptyString(server.url, `${path}.url`);
      if (server.transport !== undefined && server.transport !== "sse") {
        throw new Error(`${path}.transport is invalid`);
      }
    } else {
      assertNonEmptyString(server.command, `${path}.command`);
      if (server.transport !== undefined && server.transport !== "stdio") {
        throw new Error(`${path}.transport is invalid`);
      }
    }
    if (server.args !== undefined) {
      assertStringArray(server.args, `${path}.args`);
    }
    if (server.env !== undefined) {
      assertStringRecord(server.env, `${path}.env`);
    }
    assertOptionalBoolean(server.disabled, `${path}.disabled`);
    assertOptionalString(server.url, `${path}.url`);
    assertOptionalString(server.sourceUrl, `${path}.sourceUrl`);
    assertOptionalString(server.localPath, `${path}.localPath`);
    assertOptionalString(server.ref, `${path}.ref`);
    assertOptionalString(server.commit, `${path}.commit`);
    if (server.scope !== undefined && server.scope !== "project" && server.scope !== "user") {
      throw new Error(`${path}.scope is invalid`);
    }
    assertOptionalString(server.installedAt, `${path}.installedAt`);
    if (
      server.trustLevel !== undefined &&
      server.trustLevel !== "trusted" &&
      server.trustLevel !== "untrusted" &&
      server.trustLevel !== "disabled"
    ) {
      throw new Error(`${path}.trustLevel is invalid`);
    }
    assertOptionalString(server.permissionSummary, `${path}.permissionSummary`);
  }
}

function validateStorage(storage: StorageConfig): void {
  assertRecord(storage, "settings.storage");
  validateStorageLocation(storage.projectData, "settings.storage.projectData");
  validateStorageLocation(storage.userData, "settings.storage.userData");
  validateStorageLocation(storage.sessions, "settings.storage.sessions");
  assertRecord(storage.memory, "settings.storage.memory");
  validateStorageLocation(storage.memory.project, "settings.storage.memory.project");
  validateStorageLocation(storage.memory.user, "settings.storage.memory.user");
  validateStorageLocation(storage.memory.session, "settings.storage.memory.session");
  validateStorageLocation(storage.index, "settings.storage.index");
  validateStorageLocation(storage.logs, "settings.storage.logs");
  validateStorageLocation(storage.jobs, "settings.storage.jobs");
  validateStorageLocation(storage.cache, "settings.storage.cache");
}

function validateStorageLocation(location: StorageLocation, path: string): void {
  assertRecord(location, path);
  if (location.scope !== "project" && location.scope !== "user" && location.scope !== "custom") {
    throw new Error(`${path}.scope is invalid`);
  }
  if (location.scope === "custom") {
    assertNonEmptyString(location.path, `${path}.path`);
    return;
  }
  assertOptionalString(location.path, `${path}.path`);
}

function validateIndex(index: LinghunConfig["index"]): void {
  assertRecord(index, "settings.index");
  assertBoolean(index.enabled, "settings.index.enabled");
  if (index.mode !== "fast" && index.mode !== "moderate" && index.mode !== "full") {
    throw new Error("settings.index.mode is invalid");
  }
  if (index.ignoreFile !== ".linghunignore" && index.ignoreFile !== ".cbmignore") {
    throw new Error("settings.index.ignoreFile is invalid");
  }
}

function validatePromptCache(promptCache: LinghunConfig["promptCache"]): void {
  assertRecord(promptCache, "settings.promptCache");
  assertBoolean(promptCache.enabled, "settings.promptCache.enabled");
  if (promptCache.systemTtl !== "5m" && promptCache.systemTtl !== "1h") {
    throw new Error("settings.promptCache.systemTtl must be '5m' or '1h'");
  }
}

function validateExtensions(
  section: SkillConfig | WorkflowConfig | PluginConfig,
  path: string,
  hasDirs: boolean,
): void {
  assertRecord(section, path);
  assertBoolean(section.enabled, `${path}.enabled`);
  if (hasDirs) {
    const withDirs = section as SkillConfig | PluginConfig;
    assertNonEmptyString(withDirs.projectDir, `${path}.projectDir`);
    assertNonEmptyString(withDirs.userDir, `${path}.userDir`);
    assertStringArray(withDirs.trustedIds, `${path}.trustedIds`);
  }
  assertStringArray(section.disabledIds, `${path}.disabledIds`);
}

function validateHooks(hooks: HookConfig): void {
  assertRecord(hooks, "settings.hooks");
  assertBoolean(hooks.enabled, "settings.hooks.enabled");
  assertPositiveNumber(hooks.timeoutMs, "settings.hooks.timeoutMs");
  assertPositiveNumber(hooks.outputLimitBytes, "settings.hooks.outputLimitBytes");
  assertBoolean(hooks.projectTrusted, "settings.hooks.projectTrusted");
  assertStringArray(hooks.disabledIds, "settings.hooks.disabledIds");
  assertStringArray(hooks.trustedIds, "settings.hooks.trustedIds");
}

function validateRemote(remote: RemoteConfig): void {
  assertRecord(remote, "settings.remote");
  assertBoolean(remote.enabled, "settings.remote.enabled");
  assertRecord(remote.channels, "settings.remote.channels");
  for (const [channelId, channel] of Object.entries(remote.channels)) {
    const path = `settings.remote.channels.${channelId}`;
    assertRecord(channel, path);
    assertBoolean(channel.enabled, `${path}.enabled`);
    if (!["wecom", "enterprise-wechat", "feishu", "lark", "dingtalk"].includes(channel.type)) {
      throw new Error(`${path}.type is invalid`);
    }
    if (!["official_cli", "webhook_mock", "webhook"].includes(channel.transport)) {
      throw new Error(`${path}.transport is invalid`);
    }
    assertOptionalString(channel.endpoint, `${path}.endpoint`);
    assertOptionalString(channel.cliPath, `${path}.cliPath`);
    assertOptionalString(channel.appIdRef, `${path}.appIdRef`);
    assertOptionalString(channel.appSecretRef, `${path}.appSecretRef`);
    assertOptionalString(channel.bindingUserId, `${path}.bindingUserId`);
    assertOptionalString(channel.bindingDeviceId, `${path}.bindingDeviceId`);
    assertOptionalString(channel.signingSecretRef, `${path}.signingSecretRef`);
    assertOptionalString(channel.encryptKeyRef, `${path}.encryptKeyRef`);
    assertOptionalString(channel.verificationTokenRef, `${path}.verificationTokenRef`);
    assertOptionalString(channel.tokenRef, `${path}.tokenRef`);
    if (channel.redactionPolicy !== "summary_only") {
      throw new Error(`${path}.redactionPolicy must be summary_only`);
    }
    assertStringArray(channel.allowedEventTypes, `${path}.allowedEventTypes`);
    for (const [index, eventType] of channel.allowedEventTypes.entries()) {
      if (
        ![
          "approval_request",
          "job_status",
          "job_report",
          "verification_result",
          "failure_summary",
          "stable_point_result",
          "index_result",
        ].includes(eventType)
      ) {
        throw new Error(`${path}.allowedEventTypes.${index} is invalid`);
      }
    }
    assertStringArray(channel.trustedSources, `${path}.trustedSources`);
    if (channel.inboundMode !== undefined) {
      if (!["none", "poll", "callback"].includes(channel.inboundMode)) {
        throw new Error(`${path}.inboundMode is invalid`);
      }
    }
    assertOptionalString(channel.callbackEndpoint, `${path}.callbackEndpoint`);
    assertOptionalPositiveNumber(channel.localBridgePort, `${path}.localBridgePort`);
  }
}

function validateNativeRunner(nativeRunner: NativeRunnerConfig): void {
  assertRecord(nativeRunner, "settings.nativeRunner");
  assertBoolean(nativeRunner.enabled, "settings.nativeRunner.enabled");
  assertOptionalString(nativeRunner.path, "settings.nativeRunner.path");
  assertNonEmptyString(nativeRunner.expectedProtocol, "settings.nativeRunner.expectedProtocol");
  if (
    nativeRunner.source !== "disabled" &&
    nativeRunner.source !== "bundled" &&
    nativeRunner.source !== "optional-package" &&
    nativeRunner.source !== "project-local" &&
    nativeRunner.source !== "custom"
  ) {
    throw new Error("settings.nativeRunner.source is invalid");
  }
  assertPositiveNumber(nativeRunner.timeoutMs, "settings.nativeRunner.timeoutMs");
}

function validateWorkspaceTrust(workspaceTrust: WorkspaceTrustConfig): void {
  assertRecord(workspaceTrust, "settings.workspaceTrust");
  if (
    workspaceTrust.level !== "trusted" &&
    workspaceTrust.level !== "restricted" &&
    workspaceTrust.level !== "untrusted"
  ) {
    throw new Error("settings.workspaceTrust.level is invalid");
  }
  assertBoolean(workspaceTrust.recorded, "settings.workspaceTrust.recorded");
  assertOptionalString(workspaceTrust.trustedAt, "settings.workspaceTrust.trustedAt");
  assertOptionalString(workspaceTrust.updatedAt, "settings.workspaceTrust.updatedAt");
}

function assertRecord(value: unknown, path: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
}

function assertString(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string") {
    throw new Error(`${path} must be a string`);
  }
}

function assertNonEmptyString(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${path} must be a non-empty string`);
  }
}

function assertOptionalString(value: unknown, path: string): void {
  if (value !== undefined && typeof value !== "string") {
    throw new Error(`${path} must be a string`);
  }
}

function assertBoolean(value: unknown, path: string): asserts value is boolean {
  if (typeof value !== "boolean") {
    throw new Error(`${path} must be a boolean`);
  }
}

function assertOptionalBoolean(value: unknown, path: string): void {
  if (value !== undefined && typeof value !== "boolean") {
    throw new Error(`${path} must be a boolean`);
  }
}

function assertPositiveNumber(value: unknown, path: string): asserts value is number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${path} must be a positive number`);
  }
}

function assertOptionalPositiveNumber(value: unknown, path: string): void {
  if (value !== undefined) {
    assertPositiveNumber(value, path);
  }
}

function assertOptionalNonNegativeNumber(value: unknown, path: string): void {
  if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value < 0)) {
    throw new Error(`${path} must be a non-negative number`);
  }
}

function assertStringArray(value: unknown, path: string): asserts value is string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${path} must be a string array`);
  }
}

function assertStringRecord(value: unknown, path: string): asserts value is Record<string, string> {
  assertRecord(value, path);
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "string") {
      throw new Error(`${path}.${key} must be a string`);
    }
  }
}

function assertModelRole(value: unknown, path: string): asserts value is ModelRole {
  if (
    value !== "planner" &&
    value !== "executor" &&
    value !== "reviewer" &&
    value !== "verifier" &&
    value !== "summarizer" &&
    value !== "vision" &&
    value !== "image"
  ) {
    throw new Error(`${path} is invalid`);
  }
}

function assertCapability(value: unknown, path: string): asserts value is ModelCapability {
  if (
    value !== "text" &&
    value !== "tools" &&
    value !== "vision" &&
    value !== "image" &&
    value !== "thinking" &&
    value !== "promptCache"
  ) {
    throw new Error(`${path} is invalid`);
  }
}

export async function ensureConfigDirs(projectPath = process.cwd()): Promise<string[]> {
  const dirs = [getUserConfigDir(), getProjectConfigDir(projectPath)];
  await Promise.all(dirs.map((dir) => mkdir(dir, { recursive: true })));
  return dirs;
}

function mergeModelRoutes(inputRoutes: RoleModelRoute[] | undefined): RoleModelRoute[] {
  if (!inputRoutes) {
    return defaultConfig.modelRoutes.routes;
  }
  return defaultConfig.modelRoutes.routes.map((route) => {
    const override = inputRoutes.find((item) => item.role === route.role);
    return override ? { ...route, ...override } : route;
  });
}

function cleanProviderOverride(
  provider: ProviderConfig | undefined,
  placeholderModel?: string,
): ProviderConfig | undefined {
  if (!provider) {
    return provider;
  }
  return Object.fromEntries(
    Object.entries(provider).filter(([key, value]) => {
      if ((key === "baseUrl" || key === "apiKey") && (value === undefined || value === "")) {
        return false;
      }
      if (key === "model" && value === placeholderModel) {
        return false;
      }
      return true;
    }),
  ) as ProviderConfig;
}

function normalizePermissionConfig(
  permission: Partial<LinghunConfig["permission"]> | undefined,
): LinghunConfig["permission"] {
  const defaultMode = permission?.defaultMode;
  if (defaultMode === undefined) return defaultConfig.permission;
  if (!isRawPermissionMode(defaultMode)) {
    return { ...defaultConfig.permission, defaultMode: defaultMode as PermissionMode };
  }
  return {
    ...defaultConfig.permission,
    ...permission,
    defaultMode: normalizePermissionMode(defaultMode),
  };
}

function mergeRemoteChannels(
  channels: Partial<Record<string, Partial<RemoteChannelConfig>>> | undefined,
): Record<string, RemoteChannelConfig> {
  const merged: Record<string, RemoteChannelConfig> = { ...defaultConfig.remote.channels };
  for (const [channelId, channel] of Object.entries(channels ?? {})) {
    const defaultChannel = defaultConfig.remote.channels[channelId];
    merged[channelId] = defaultChannel
      ? ({ ...defaultChannel, ...channel } as RemoteChannelConfig)
      : (channel as RemoteChannelConfig);
  }
  return merged;
}

function mergeRemoteConfig(remote: Partial<RemoteConfig> | undefined): RemoteConfig {
  return {
    ...defaultConfig.remote,
    ...remote,
    channels: mergeRemoteChannels(remote?.channels),
  };
}

function mergeNativeRunnerConfig(
  nativeRunner: Partial<NativeRunnerConfig> | undefined,
): NativeRunnerConfig {
  return {
    ...defaultConfig.nativeRunner,
    ...nativeRunner,
  };
}

function mergeWorkspaceTrustConfig(
  workspaceTrust: Partial<WorkspaceTrustConfig> | undefined,
): WorkspaceTrustConfig {
  if (!workspaceTrust) {
    return defaultConfig.workspaceTrust;
  }
  return {
    ...defaultConfig.workspaceTrust,
    ...workspaceTrust,
    recorded: workspaceTrust.recorded ?? true,
  };
}

function mergeConfig(input: Partial<LinghunConfig>): LinghunConfig {
  const normalizedProviders = input.providers
    ? Object.fromEntries(
        Object.entries(input.providers).map(([providerId, provider]) => [
          providerId,
          normalizeProviderConfigReasoning(provider),
        ]),
      )
    : undefined;
  const deepseekProvider = cleanProviderOverride(normalizedProviders?.deepseek);
  const openAiCompatibleProvider = cleanProviderOverride(
    normalizedProviders?.["openai-compatible"],
    process.env.LINGHUN_OPENAI_MODEL ? openAiCompatibleModelPlaceholder : undefined,
  );
  const hasOpenAiCompatibleEnv = Boolean(
    process.env.LINGHUN_OPENAI_BASE_URL ||
      process.env.LINGHUN_OPENAI_API_KEY ||
      process.env.LINGHUN_OPENAI_MODEL,
  );
  const geminiProvider = cleanProviderOverride(normalizedProviders?.gemini);

  return {
    ...defaultConfig,
    ...input,
    defaultModel:
      process.env.LINGHUN_DEFAULT_MODEL ?? input.defaultModel ?? defaultConfig.defaultModel,
    providers: {
      ...defaultConfig.providers,
      ...normalizedProviders,
      deepseek: {
        ...defaultConfig.providers.deepseek,
        ...deepseekProvider,
        baseUrl:
          process.env.LINGHUN_DEEPSEEK_BASE_URL ??
          deepseekProvider?.baseUrl ??
          defaultConfig.providers.deepseek.baseUrl,
        apiKey:
          process.env.LINGHUN_DEEPSEEK_API_KEY ??
          deepseekProvider?.apiKey ??
          defaultConfig.providers.deepseek.apiKey,
        model:
          process.env.LINGHUN_DEEPSEEK_MODEL ??
          deepseekProvider?.model ??
          defaultConfig.providers.deepseek.model,
      },
      "openai-compatible": {
        ...defaultConfig.providers["openai-compatible"],
        ...openAiCompatibleProvider,
        baseUrl:
          process.env.LINGHUN_OPENAI_BASE_URL ??
          openAiCompatibleProvider?.baseUrl ??
          defaultConfig.providers["openai-compatible"].baseUrl,
        apiKey:
          process.env.LINGHUN_OPENAI_API_KEY ??
          openAiCompatibleProvider?.apiKey ??
          defaultConfig.providers["openai-compatible"].apiKey,
        model:
          process.env.LINGHUN_OPENAI_MODEL ??
          openAiCompatibleProvider?.model ??
          defaultConfig.providers["openai-compatible"].model,
        endpointProfile: normalizeEndpointProfile(
          process.env.LINGHUN_OPENAI_ENDPOINT_PROFILE ??
            openAiCompatibleProvider?.endpointProfile ??
            defaultConfig.providers["openai-compatible"].endpointProfile,
        ),
        reasoningLevel:
          (openAiCompatibleProvider || hasOpenAiCompatibleEnv) && process.env.LINGHUN_INFERENCE_LEVEL
            ? normalizeReasoningLevel(process.env.LINGHUN_INFERENCE_LEVEL)
            : (openAiCompatibleProvider?.reasoningLevel ??
            defaultConfig.providers["openai-compatible"].reasoningLevel),
        includeUsage:
          process.env.LINGHUN_OPENAI_INCLUDE_USAGE !== undefined
            ? parseEnvBoolean(process.env.LINGHUN_OPENAI_INCLUDE_USAGE)
            : (openAiCompatibleProvider?.includeUsage ??
              defaultConfig.providers["openai-compatible"].includeUsage),
      },
      gemini: {
        ...defaultConfig.providers.gemini,
        ...geminiProvider,
        reasoningLevel:
          geminiProvider && process.env.LINGHUN_INFERENCE_LEVEL
            ? normalizeReasoningLevel(process.env.LINGHUN_INFERENCE_LEVEL)
            : (geminiProvider?.reasoningLevel ?? defaultConfig.providers.gemini.reasoningLevel),
      },
    },
    modelRoutes: {
      ...defaultConfig.modelRoutes,
      ...input.modelRoutes,
      routes: mergeModelRoutes(input.modelRoutes?.routes),
    },
    permission: normalizePermissionConfig(input.permission),
    mcp: {
      ...defaultConfig.mcp,
      ...input.mcp,
      servers: {
        ...defaultConfig.mcp.servers,
        ...input.mcp?.servers,
      },
    },
    storage: {
      ...defaultConfig.storage,
      ...input.storage,
      memory: {
        ...defaultConfig.storage.memory,
        ...input.storage?.memory,
      },
    },
    index: {
      ...defaultConfig.index,
      ...input.index,
    },
    promptCache: {
      ...defaultConfig.promptCache,
      ...input.promptCache,
    },
    skills: {
      ...defaultConfig.skills,
      ...input.skills,
    },
    workflows: {
      ...defaultConfig.workflows,
      ...input.workflows,
    },
    hooks: {
      ...defaultConfig.hooks,
      ...input.hooks,
    },
    plugins: {
      ...defaultConfig.plugins,
      ...input.plugins,
    },
    remote: mergeRemoteConfig(input.remote),
    nativeRunner: mergeNativeRunnerConfig(input.nativeRunner),
    workspaceTrust: mergeWorkspaceTrustConfig(input.workspaceTrust),
  };
}
