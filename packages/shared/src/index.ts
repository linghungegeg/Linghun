export const LINGHUN_NAME = "Linghun";
export const LINGHUN_CLI_NAME = "linghun";
export const LINGHUN_VERSION = "0.1.17";
export const DEFAULT_DEEPSEEK_BASE_URL = "https://api.deepseek.com/v1";
export const CODEBASE_MEMORY_COMMAND = "codebase-memory-mcp";
export const CODEBASE_MEMORY_ENV = "LINGHUN_CODEBASE_MEMORY_MCP";
export const TOGGLE_DETAILS_KEYBIND = "Ctrl+O";

export const DEEPSEEK_API_MODELS = ["deepseek-chat", "deepseek-reasoner"] as const;
export type DeepSeekApiModel = (typeof DEEPSEEK_API_MODELS)[number];

export const DEEPSEEK_LEGACY_MODEL_ALIASES: Readonly<Record<string, DeepSeekApiModel>> = {
  "deepseek-v4-flash": "deepseek-chat",
  "deepseek-v4-pro": "deepseek-reasoner",
};

export function normalizeDeepSeekModelName(model: string): string {
  return DEEPSEEK_LEGACY_MODEL_ALIASES[model] ?? model;
}

export function isDeepSeekApiModel(model: string): model is DeepSeekApiModel {
  return (DEEPSEEK_API_MODELS as readonly string[]).includes(model);
}

// MiniMax exposes OpenAI-compatible and Anthropic-compatible endpoints, each with a
// global (minimax.io) and a mainland-China (minimaxi.com) host. A provider keeps a single
// active base URL, so these named constants back the config defaults and env template.
export const DEFAULT_MINIMAX_BASE_URL = "https://api.minimax.io/v1";
export const DEFAULT_MINIMAX_ANTHROPIC_BASE_URL = "https://api.minimax.io/anthropic";
export const DEFAULT_MINIMAX_CN_BASE_URL = "https://api.minimaxi.com/v1";
export const DEFAULT_MINIMAX_CN_ANTHROPIC_BASE_URL = "https://api.minimaxi.com/anthropic";

export const MINIMAX_API_MODELS = ["MiniMax-M3.1-Flash", "MiniMax-M4", "MiniMax-M3"] as const;
export type MiniMaxApiModel = (typeof MINIMAX_API_MODELS)[number];

export function isMiniMaxApiModel(model: string): model is MiniMaxApiModel {
  return (MINIMAX_API_MODELS as readonly string[]).includes(model);
}

// Image generation is a separate REST surface from the chat endpoints: a single POST path
// served by the same two hosts as the text models. The region ids keep the global and
// mainland-China endpoints addressable without duplicating the host literals.
export type MiniMaxRegion = "global_en" | "cn_zh";

export const MINIMAX_IMAGE_ENDPOINT_PATH = "/image_generation";

export const MINIMAX_IMAGE_ENDPOINTS: Readonly<Record<MiniMaxRegion, string>> = {
  global_en: `${DEFAULT_MINIMAX_BASE_URL}${MINIMAX_IMAGE_ENDPOINT_PATH}`,
  cn_zh: `${DEFAULT_MINIMAX_CN_BASE_URL}${MINIMAX_IMAGE_ENDPOINT_PATH}`,
};

export const H3_IMAGE_MODEL = "MiniMax-H3-Image";
export const MINIMAX_IMAGE_MODELS = ["image-01", "image-01-live", H3_IMAGE_MODEL] as const;
export type MiniMaxImageModel = (typeof MINIMAX_IMAGE_MODELS)[number];

export const DEFAULT_MINIMAX_IMAGE_MODEL: MiniMaxImageModel = "image-01";

// Returned image links are temporary, so callers must persist the bytes inside this window.
export const MINIMAX_IMAGE_URL_TTL_HOURS = 24;

export function isMiniMaxImageModel(model: string): model is MiniMaxImageModel {
  return (MINIMAX_IMAGE_MODELS as readonly string[]).includes(model);
}

/**
 * Picks the image region that matches an already configured chat base URL, so a project
 * that points its provider at the mainland-China host keeps generating on that host.
 */
export function resolveMiniMaxRegion(baseUrl?: string): MiniMaxRegion {
  if (!baseUrl) return "global_en";
  try {
    const host = new URL(baseUrl).hostname;
    return host.endsWith(".minimaxi.com") || host === "minimaxi.com" || host === "api.minimax.cn"
      ? "cn_zh" : "global_en";
  } catch {
    return "global_en";
  }
}

export function resolveMiniMaxImageEndpoint(baseUrl?: string): string {
  return MINIMAX_IMAGE_ENDPOINTS[resolveMiniMaxRegion(baseUrl)];
}

// MartLLM is a pay-as-you-go gateway with one key for DeepSeek, MiniMax, GLM, Kimi, Qwen,
// Claude and other models. The same /v1 base URL serves /chat/completions, /responses and
// the Anthropic-compatible /v1/messages, so every endpoint profile works without a second host.
export const DEFAULT_UBERLLM_BASE_URL = "https://api.martllm.com/v1";

export const UBERLLM_API_MODELS = ["deepseek/deepseek-v4.1-flash", "deepseek/deepseek-v4-pro"] as const;
export type UberLlmApiModel = (typeof UBERLLM_API_MODELS)[number];

export function isUberLlmApiModel(model: string): model is UberLlmApiModel {
  return (UBERLLM_API_MODELS as readonly string[]).includes(model);
}

// Requesty is a routing layer with one key in front of first party providers (OpenAI,
// Anthropic, Google and others). Model ids use the vendor/model form. The EU endpoint is
// https://router.eu.requesty.ai/v1 and can be set through LINGHUN_REQUESTY_BASE_URL.
export const DEFAULT_REQUESTY_BASE_URL = "https://router.requesty.ai/v1";

export const REQUESTY_API_MODELS = ["openai/gpt-5.4-mini", "anthropic/claude-sonnet-5-5"] as const;
export type RequestyApiModel = (typeof REQUESTY_API_MODELS)[number];

export function isRequestyApiModel(model: string): model is RequestyApiModel {
  return (REQUESTY_API_MODELS as readonly string[]).includes(model);
}

// Atlas Cloud is an OpenAI-compatible gateway with one key in front of DeepSeek, Qwen, Kimi,
// GLM, MiniMax and other hosted models. Model ids use the vendor/model form. Keys:
// https://console.atlascloud.ai/api-keys?utm_source=github&utm_medium=link&utm_campaign=Linghun
export const DEFAULT_ATLASCLOUD_BASE_URL = "https://api.atlascloud.ai/v1";

export const ATLASCLOUD_API_MODELS = ["zai-org/glm-5.2", "deepseek-ai/deepseek-v4-pro"] as const;
export type AtlasCloudApiModel = (typeof ATLASCLOUD_API_MODELS)[number];

export function isAtlasCloudApiModel(model: string): model is AtlasCloudApiModel {
  return (ATLASCLOUD_API_MODELS as readonly string[]).includes(model);
}

// Atlara is a local-first, OpenAI-compatible API: one key for open models (DeepSeek, GLM,
// Qwen) plus Claude, GPT and Gemini. Model ids are case-sensitive. Keys:
// https://cloud.atlara.ai
export const DEFAULT_ATLARA_BASE_URL = "https://api.atlara.ai/v1";

export const ATLARA_API_MODELS = ["DeepSeek-V4.1-Flash", "GLM-5.3"] as const;
export type AtlaraApiModel = (typeof ATLARA_API_MODELS)[number];

export function isAtlaraApiModel(model: string): model is AtlaraApiModel {
  return (ATLARA_API_MODELS as readonly string[]).includes(model);
}

// Infer by Flow7 is an OpenAI-compatible API for GPT, Claude, Gemini, Grok and other
// models. Model ids are `infer/<model>:<route>`, where the route (low-cost, balanced,
// stable, official) picks how the request is served. Keys: https://infer.flow7.org/app#/keys
export const DEFAULT_INFER_BASE_URL = "https://infer.flow7.org/v1";

export const INFER_API_MODELS = [
  "infer/gpt-6.3-astra:low-cost",
  "infer/claude-opus-5-5:low-cost",
] as const;
export type InferApiModel = (typeof INFER_API_MODELS)[number];

export function isInferApiModel(model: string): model is InferApiModel {
  return (INFER_API_MODELS as readonly string[]).includes(model);
}

// BF16 is an OpenAI-compatible API for open-weights models (DeepSeek, GLM, Kimi, Qwen,
// and smart-router aliases). Model ids use the vendor/model form; live catalog:
// https://api.bf16.ai/v1/models. Keys: https://bf16.ai/dashboard/keys
export const DEFAULT_BF16_BASE_URL = "https://api.bf16.ai/v1";

export const BF16_API_MODELS = [
  "deepseek/deepseek-v4.1-flash-uncensored",
  "zai-org/glm-5.3-uncensored",
] as const;
export type Bf16ApiModel = (typeof BF16_API_MODELS)[number];

export function isBf16ApiModel(model: string): model is Bf16ApiModel {
  return (BF16_API_MODELS as readonly string[]).includes(model);
}

// Straitly is an OpenAI-compatible AI gateway: one key for Claude, GPT, Gemini, Grok, DeepSeek
// and other models. Both ids use the vendor/model form, so the Claude id stays on Chat
// Completions. Live list: https://api.straitly.ai/v1/models. Keys: https://straitly.ai/app/keys
export const DEFAULT_STRAITLY_BASE_URL = "https://api.straitly.ai/v1";

export const STRAITLY_API_MODELS = [
  "deepseek/deepseek-v4-1-flash-1017",
  "anthropic/claude-haiku-5-5",
] as const;
export type StraitlyApiModel = (typeof STRAITLY_API_MODELS)[number];

export function isStraitlyApiModel(model: string): model is StraitlyApiModel {
  return (STRAITLY_API_MODELS as readonly string[]).includes(model);
}

// TrustedRouter is an OpenAI-compatible gateway: one key for Claude, GPT, Gemini, Grok, DeepSeek
// and other models. These ids carry built-in limits; any other chat model id from the live list
// can be configured too. Live list: https://api.trustedrouter.com/v1/models.
// Keys: https://trustedrouter.com/console/api-keys?utm_source=linghun
export const DEFAULT_TRUSTEDROUTER_BASE_URL = "https://api.trustedrouter.com/v1";

export const TRUSTEDROUTER_API_MODELS = [
  "deepseek/deepseek-v4.1-flash-1214",
  "anthropic/claude-sonnet-5.6",
  "openai/gpt-6.2-sol",
  "google/gemini-3.8-flash",
  "x-ai/grok-4.7",
  "qwen/qwen4-max",
  "moonshotai/kimi-k3.1-pro",
  "z-ai/glm-5.4",
  "mistralai/mistral-large-4",
  "meta/muse-spark-1.3",
  "minimax/minimax-m4",
] as const;
export type TrustedRouterApiModel = (typeof TRUSTEDROUTER_API_MODELS)[number];

export function isTrustedRouterApiModel(model: string): model is TrustedRouterApiModel {
  return (TRUSTEDROUTER_API_MODELS as readonly string[]).includes(model);
}

// Scrokroad is an OpenAI-compatible API for open-weight models, including uncensored variants.
// Model ids have no vendor prefix. Models: https://scrokroad.com/models
export const DEFAULT_SCROKROAD_BASE_URL = "https://api.scrokroad.com/v1";

export const SCROKROAD_API_MODELS = [
  "deepseek-v4.1-flash-uncensored",
  "glm-5.4-uncensored",
] as const;
export type ScrokroadApiModel = (typeof SCROKROAD_API_MODELS)[number];

export function isScrokroadApiModel(model: string): model is ScrokroadApiModel {
  return (SCROKROAD_API_MODELS as readonly string[]).includes(model);
}

// AI API (aiapi.network) is an OpenAI-compatible API for models from several labs. Model ids have
// no vendor prefix, so the provider is only added once its key is set.
// Models: https://aiapi.network/models Keys: https://aiapi.network/keys
export const DEFAULT_AIAPI_NETWORK_BASE_URL = "https://api.aiapi.network/v1";

export const AIAPI_NETWORK_API_MODELS = [
  "deepseek-v4.1-flash",
  "glm-5.3-flash",
  "gpt-6.1-terra",
] as const;
export type AiApiNetworkApiModel = (typeof AIAPI_NETWORK_API_MODELS)[number];

export function isAiApiNetworkApiModel(model: string): model is AiApiNetworkApiModel {
  return (AIAPI_NETWORK_API_MODELS as readonly string[]).includes(model);
}

export type Language = "zh-CN" | "en-US";

export type PermissionMode = "default" | "auto-review" | "plan" | "full-access";
export type LegacyPermissionMode = "acceptEdits" | "dontAsk" | "auto" | "bypass";
export type RawPermissionMode = PermissionMode | LegacyPermissionMode;

export function normalizePermissionMode(mode: RawPermissionMode): PermissionMode {
  if (mode === "acceptEdits" || mode === "auto") return "auto-review";
  if (mode === "bypass") return "full-access";
  if (mode === "dontAsk") return "default";
  return mode;
}

export function isRawPermissionMode(value: unknown): value is RawPermissionMode {
  return (
    value === "default" ||
    value === "auto-review" ||
    value === "plan" ||
    value === "full-access" ||
    value === "acceptEdits" ||
    value === "dontAsk" ||
    value === "auto" ||
    value === "bypass"
  );
}

export function normalizePathSeparators(path: string): string {
  return path.replaceAll("\\", "/");
}

export function canonicalPathForCompare(
  path: string,
  caseInsensitive = process.platform === "win32",
): string {
  const normalized = normalizePathSeparators(path);
  return caseInsensitive ? normalized.toLowerCase() : normalized;
}

export function canonicalPathKeyForCompare(
  path: string,
  caseInsensitive = process.platform === "win32",
): string {
  const normalized = canonicalPathForCompare(path.trim(), caseInsensitive).replace(/\/+/g, "/");
  return normalized.length > 1 ? normalized.replace(/\/+$/u, "") : normalized;
}

export function pathsReferToSameLocation(
  actualPath: string,
  targetPath: string,
  caseInsensitive = process.platform === "win32",
): boolean {
  return (
    canonicalPathKeyForCompare(actualPath, caseInsensitive) ===
    canonicalPathKeyForCompare(targetPath, caseInsensitive)
  );
}

export function isPathInside(
  candidatePath: string,
  rootPath: string,
  caseInsensitive = process.platform === "win32",
): boolean {
  const candidate = canonicalPathForCompare(candidatePath, caseInsensitive);
  const root = canonicalPathForCompare(rootPath, caseInsensitive);
  if (candidate === root) return true;
  const rootWithSlash = root.endsWith("/") ? root : `${root}/`;
  return candidate.startsWith(rootWithSlash);
}

export function redactCommonSecrets(value: string): string {
  return value
    .replace(
      /(api[_-]?key|apiKey|token|Authorization)(\s*[:=]\s*)(Bearer\s+)?[^\s;&,)}\]]+/giu,
      (_match, key: string, sep: string) => `${key}${sep}***`,
    )
    .replace(/Bearer\s+[A-Za-z0-9._~-]+/giu, "Bearer ***")
    .replace(/sk-[A-Za-z0-9_-]+/gu, "sk-***");
}

export function readPositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export function isNodeErrorWithCode(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === code;
}

export function formatDiagnosticError(error: unknown): string {
  return error instanceof Error ? error.message.replace(/\s+/g, " ").trim() : String(error);
}
