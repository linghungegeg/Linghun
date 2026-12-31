import { describe, expect, it } from "vitest";
import {
  AIAPI_NETWORK_API_MODELS,
  ATLARA_API_MODELS,
  ATLASCLOUD_API_MODELS,
  BF16_API_MODELS,
  DEFAULT_AIAPI_NETWORK_BASE_URL,
  DEFAULT_ATLARA_BASE_URL,
  DEFAULT_ATLASCLOUD_BASE_URL,
  DEFAULT_BF16_BASE_URL,
  DEFAULT_INFER_BASE_URL,
  DEFAULT_MINIMAX_ANTHROPIC_BASE_URL,
  DEFAULT_MINIMAX_BASE_URL,
  DEFAULT_MINIMAX_CN_ANTHROPIC_BASE_URL,
  DEFAULT_MINIMAX_CN_BASE_URL,
  DEFAULT_MINIMAX_IMAGE_MODEL,
  DEFAULT_REQUESTY_BASE_URL,
  DEFAULT_SCROKROAD_BASE_URL,
  DEFAULT_STRAITLY_BASE_URL,
  DEFAULT_TRUSTEDROUTER_BASE_URL,
  DEFAULT_UBERLLM_BASE_URL,
  INFER_API_MODELS,
  LINGHUN_CLI_NAME,
  LINGHUN_NAME,
  LINGHUN_VERSION,
  MINIMAX_API_MODELS,
  MINIMAX_IMAGE_ENDPOINTS,
  MINIMAX_IMAGE_MODELS,
  MINIMAX_IMAGE_URL_TTL_HOURS,
  REQUESTY_API_MODELS,
  SCROKROAD_API_MODELS,
  STRAITLY_API_MODELS,
  TRUSTEDROUTER_API_MODELS,
  UBERLLM_API_MODELS,
  canonicalPathForCompare,
  canonicalPathKeyForCompare,
  isAiApiNetworkApiModel,
  isAtlaraApiModel,
  isAtlasCloudApiModel,
  isBf16ApiModel,
  isInferApiModel,
  isMiniMaxApiModel,
  isMiniMaxImageModel,
  isPathInside,
  isRequestyApiModel,
  isScrokroadApiModel,
  isStraitlyApiModel,
  isTrustedRouterApiModel,
  isUberLlmApiModel,
  normalizePathSeparators,
  pathsReferToSameLocation,
  resolveMiniMaxImageEndpoint,
  resolveMiniMaxRegion,
} from "./index.js";

describe("shared constants", () => {
  it("uses Linghun naming conventions", () => {
    expect(LINGHUN_NAME).toBe("Linghun");
    expect(LINGHUN_CLI_NAME).toBe("linghun");
    expect(LINGHUN_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe("MiniMax provider constants", () => {
  it("exposes global and mainland-China OpenAI- and Anthropic-compatible base URLs", () => {
    expect(DEFAULT_MINIMAX_BASE_URL).toBe("https://api.minimax.io/v1");
    expect(DEFAULT_MINIMAX_ANTHROPIC_BASE_URL).toBe("https://api.minimax.io/anthropic");
    expect(DEFAULT_MINIMAX_CN_BASE_URL).toBe("https://api.minimaxi.com/v1");
    expect(DEFAULT_MINIMAX_CN_ANTHROPIC_BASE_URL).toBe("https://api.minimaxi.com/anthropic");
  });

  it("lists the current MiniMax API models and recognizes them", () => {
    expect(MINIMAX_API_MODELS).toEqual(["MiniMax-M3.1-Flash", "MiniMax-M4", "MiniMax-M3"]);
    expect(isMiniMaxApiModel("MiniMax-M3.1-Flash")).toBe(true);
    expect(isMiniMaxApiModel("MiniMax-M3")).toBe(true);
    expect(isMiniMaxApiModel("MiniMax-M2.7")).toBe(false);
    expect(isMiniMaxApiModel("deepseek-chat")).toBe(false);
  });
});

describe("MiniMax image constants", () => {
  it("exposes the global and mainland-China image endpoints", () => {
    expect(MINIMAX_IMAGE_ENDPOINTS.global_en).toBe("https://api.minimax.io/v1/image_generation");
    expect(MINIMAX_IMAGE_ENDPOINTS.cn_zh).toBe("https://api.minimaxi.com/v1/image_generation");
  });

  it("lists the current image models and recognizes them", () => {
    expect(MINIMAX_IMAGE_MODELS).toEqual(["image-01", "image-01-live", "MiniMax-H3-Image"]);
    expect(DEFAULT_MINIMAX_IMAGE_MODEL).toBe("image-01");
    expect(isMiniMaxImageModel("image-01")).toBe(true);
    expect(isMiniMaxImageModel("image-01-live")).toBe(true);
    expect(isMiniMaxImageModel("MiniMax-M3")).toBe(false);
  });

  it("keeps a configured mainland-China chat host on the mainland-China image endpoint", () => {
    expect(resolveMiniMaxRegion(DEFAULT_MINIMAX_CN_BASE_URL)).toBe("cn_zh");
    expect(resolveMiniMaxRegion(DEFAULT_MINIMAX_BASE_URL)).toBe("global_en");
    expect(resolveMiniMaxImageEndpoint(DEFAULT_MINIMAX_CN_BASE_URL)).toBe(
      MINIMAX_IMAGE_ENDPOINTS.cn_zh,
    );
    expect(resolveMiniMaxImageEndpoint(DEFAULT_MINIMAX_CN_ANTHROPIC_BASE_URL)).toBe(
      MINIMAX_IMAGE_ENDPOINTS.cn_zh,
    );
  });

  it("falls back to the global image endpoint for a missing or unparsable base URL", () => {
    expect(resolveMiniMaxImageEndpoint(undefined)).toBe(MINIMAX_IMAGE_ENDPOINTS.global_en);
    expect(resolveMiniMaxImageEndpoint("not a url")).toBe(MINIMAX_IMAGE_ENDPOINTS.global_en);
  });

  it("records the image URL lifetime so callers persist bytes in time", () => {
    expect(MINIMAX_IMAGE_URL_TTL_HOURS).toBe(24);
  });
});

describe("MartLLM provider constants", () => {
  it("exposes one OpenAI- and Anthropic-compatible base URL", () => {
    expect(DEFAULT_UBERLLM_BASE_URL).toBe("https://api.martllm.com/v1");
  });

  it("lists the default MartLLM models and recognizes them", () => {
    expect(UBERLLM_API_MODELS).toEqual(["deepseek/deepseek-v4.1-flash", "deepseek/deepseek-v4-pro"]);
    expect(isUberLlmApiModel("deepseek/deepseek-v4.1-flash")).toBe(true);
    expect(isUberLlmApiModel("deepseek/deepseek-v4-pro")).toBe(true);
    expect(isUberLlmApiModel("deepseek-chat")).toBe(false);
  });
});

describe("Requesty provider constants", () => {
  it("exposes the OpenAI-compatible Requesty base URL", () => {
    expect(DEFAULT_REQUESTY_BASE_URL).toBe("https://router.requesty.ai/v1");
  });

  it("lists the default Requesty models and recognizes them", () => {
    expect(REQUESTY_API_MODELS).toEqual(["openai/gpt-5.4-mini", "anthropic/claude-sonnet-5-5"]);
    expect(isRequestyApiModel("openai/gpt-5.4-mini")).toBe(true);
    expect(isRequestyApiModel("anthropic/claude-sonnet-5-5")).toBe(true);
    expect(isRequestyApiModel("deepseek-chat")).toBe(false);
  });
});

describe("Atlas Cloud provider constants", () => {
  it("exposes the OpenAI-compatible Atlas Cloud base URL", () => {
    expect(DEFAULT_ATLASCLOUD_BASE_URL).toBe("https://api.atlascloud.ai/v1");
  });

  it("lists the default Atlas Cloud models and recognizes them", () => {
    expect(ATLASCLOUD_API_MODELS).toEqual(["zai-org/glm-5.2", "deepseek-ai/deepseek-v4-pro"]);
    expect(isAtlasCloudApiModel("zai-org/glm-5.2")).toBe(true);
    expect(isAtlasCloudApiModel("deepseek-chat")).toBe(false);
  });
});

describe("Atlara provider constants", () => {
  it("exposes the OpenAI-compatible Atlara base URL", () => {
    expect(DEFAULT_ATLARA_BASE_URL).toBe("https://api.atlara.ai/v1");
  });

  it("lists the default Atlara models and recognizes them", () => {
    expect(ATLARA_API_MODELS).toEqual(["DeepSeek-V4.1-Flash", "GLM-5.3"]);
    expect(isAtlaraApiModel("DeepSeek-V4.1-Flash")).toBe(true);
    expect(isAtlaraApiModel("deepseek-v4.1-flash")).toBe(false);
  });
});

describe("Infer provider constants", () => {
  it("exposes the OpenAI-compatible Infer base URL", () => {
    expect(DEFAULT_INFER_BASE_URL).toBe("https://infer.flow7.org/v1");
  });

  it("lists the default Infer models with their route suffix and recognizes them", () => {
    expect(INFER_API_MODELS).toEqual([
      "infer/gpt-6.3-astra:low-cost",
      "infer/claude-opus-5-5:low-cost",
    ]);
    expect(isInferApiModel("infer/gpt-6.3-astra:low-cost")).toBe(true);
    expect(isInferApiModel("infer/gpt-6.3-astra")).toBe(false);
  });
});

describe("BF16 provider constants", () => {
  it("exposes the OpenAI-compatible BF16 base URL", () => {
    expect(DEFAULT_BF16_BASE_URL).toBe("https://api.bf16.ai/v1");
  });

  it("lists the default BF16 models and recognizes them", () => {
    expect(BF16_API_MODELS).toEqual([
      "deepseek/deepseek-v4.1-flash-uncensored",
      "zai-org/glm-5.3-uncensored",
    ]);
    expect(isBf16ApiModel("deepseek/deepseek-v4.1-flash-uncensored")).toBe(true);
    expect(isBf16ApiModel("zai-org/glm-5.3-uncensored")).toBe(true);
    expect(isBf16ApiModel("deepseek/deepseek-v4.1-flash")).toBe(false);
  });
});

describe("Straitly provider constants", () => {
  it("exposes the OpenAI-compatible Straitly base URL", () => {
    expect(DEFAULT_STRAITLY_BASE_URL).toBe("https://api.straitly.ai/v1");
  });

  it("lists the default Straitly models and recognizes them", () => {
    expect(STRAITLY_API_MODELS).toEqual([
      "deepseek/deepseek-v4-1-flash-1017",
      "anthropic/claude-haiku-5-5",
    ]);
    expect(isStraitlyApiModel("deepseek/deepseek-v4-1-flash-1017")).toBe(true);
    expect(isStraitlyApiModel("anthropic/claude-haiku-5-5")).toBe(true);
    expect(isStraitlyApiModel("deepseek/deepseek-v4.1-flash")).toBe(false);
  });
});

describe("TrustedRouter provider constants", () => {
  it("exposes the OpenAI-compatible TrustedRouter base URL", () => {
    expect(DEFAULT_TRUSTEDROUTER_BASE_URL).toBe("https://api.trustedrouter.com/v1");
  });

  it("lists the default TrustedRouter model first and recognizes listed ids", () => {
    expect(TRUSTEDROUTER_API_MODELS[0]).toBe("deepseek/deepseek-v4.1-flash-1214");
    expect(new Set(TRUSTEDROUTER_API_MODELS).size).toBe(TRUSTEDROUTER_API_MODELS.length);
    expect(isTrustedRouterApiModel("anthropic/claude-sonnet-5.6")).toBe(true);
    expect(isTrustedRouterApiModel("claude-sonnet-5.6")).toBe(false);
  });
});

describe("Scrokroad provider constants", () => {
  it("exposes the base URL and recognizes only the unprefixed model ids", () => {
    expect(DEFAULT_SCROKROAD_BASE_URL).toBe("https://api.scrokroad.com/v1");
    for (const model of SCROKROAD_API_MODELS) {
      expect(isScrokroadApiModel(model)).toBe(true);
    }
    expect(isScrokroadApiModel("deepseek/deepseek-v4.1-flash-uncensored")).toBe(false);
  });
});

describe("AI API provider constants", () => {
  it("exposes the base URL and recognizes only the unprefixed model ids", () => {
    expect(DEFAULT_AIAPI_NETWORK_BASE_URL).toBe("https://api.aiapi.network/v1");
    expect(AIAPI_NETWORK_API_MODELS[0]).toBe("deepseek-v4.1-flash");
    for (const model of AIAPI_NETWORK_API_MODELS) {
      expect(isAiApiNetworkApiModel(model)).toBe(true);
    }
    expect(isAiApiNetworkApiModel("deepseek/deepseek-v4.1-flash")).toBe(false);
  });
});

describe("shared path helpers", () => {
  it("normalizes separators and compares Windows drive-letter casing consistently", () => {
    const upper = "G:\\Linghun 项目\\子目录";
    const lower = "g:/linghun 项目/子目录";

    expect(normalizePathSeparators(upper)).toBe("G:/Linghun 项目/子目录");
    expect(canonicalPathForCompare(upper, true)).toBe(canonicalPathForCompare(lower, true));
    expect(isPathInside("G:\\Linghun 项目\\子目录\\file.txt", "g:/linghun 项目", true)).toBe(true);
    expect(isPathInside("G:\\Linghun 项目-旁边\\file.txt", "g:/linghun 项目", true)).toBe(false);
    expect(canonicalPathKeyForCompare("G:\\Linghun 项目\\file.txt\\", true)).toBe(
      "g:/linghun 项目/file.txt",
    );
    expect(pathsReferToSameLocation("dist\\report.md", "dist/report.md", true)).toBe(true);
    expect(pathsReferToSameLocation("dist/report.md", "docs/report.md", true)).toBe(false);
  });
});
