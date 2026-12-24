import { LinghunError } from "@linghun/core";
import {
  DEFAULT_MINIMAX_IMAGE_MODEL,
  MINIMAX_IMAGE_MODELS,
  MINIMAX_IMAGE_URL_TTL_HOURS,
  readPositiveIntEnv,
  resolveMiniMaxImageEndpoint,
  resolveMiniMaxRegion,
} from "@linghun/shared";

/**
 * Image generation runs on its own REST surface: one POST call returns finished images
 * instead of a token stream, so it does not go through the streaming Provider contract.
 * This module owns the model registry, the request schema and the response decoding.
 */

export type ImageOutputFormat = "url" | "base64";

export const IMAGE_OUTPUT_FORMATS: readonly ImageOutputFormat[] = ["url", "base64"];

export const IMAGE_ASPECT_RATIOS: readonly string[] = [
  "1:1",
  "16:9",
  "4:3",
  "3:2",
  "2:3",
  "3:4",
  "9:16",
  "21:9",
];

export const IMAGE_PROMPT_MAX_LENGTH = 1500;
export const IMAGE_MIN_DIMENSION = 512;
export const IMAGE_MAX_DIMENSION = 2048;
export const IMAGE_DIMENSION_MULTIPLE = 8;
export const IMAGE_MIN_COUNT = 1;
export const IMAGE_MAX_COUNT = 9;

export type ImageGenerationModelInfo = {
  id: string;
  displayName: string;
  providerId: string;
  outputFormats: readonly ImageOutputFormat[];
  /** Hours before a returned image URL expires; bytes must be persisted before that. */
  urlTtlHours: number;
};

// Published shared versions may predate H3. Keep the registry usable with both
// the pinned package and the workspace source, without duplicate entries.
const H3_IMAGE_MODEL = "MiniMax-H3-Image";
const imageModelIds = [...new Set<string>([...MINIMAX_IMAGE_MODELS, H3_IMAGE_MODEL])];
export const minimaxImageModels: ImageGenerationModelInfo[] = imageModelIds.map((id) => ({
  id,
  displayName: id === H3_IMAGE_MODEL ? "MiniMax H3 Image" : id === DEFAULT_MINIMAX_IMAGE_MODEL ? "MiniMax Image 01" : "MiniMax Image 01 Live",
  providerId: "minimax",
  outputFormats: IMAGE_OUTPUT_FORMATS,
  urlTtlHours: MINIMAX_IMAGE_URL_TTL_HOURS,
}));

export const defaultImageModelId: string = DEFAULT_MINIMAX_IMAGE_MODEL;

export function findKnownImageModel(modelId: string): ImageGenerationModelInfo | undefined {
  return minimaxImageModels.find((model) => model.id === modelId);
}

export function listKnownImageModels(): ImageGenerationModelInfo[] {
  return [...minimaxImageModels];
}

/** Request schema in project casing; `createImageGenerationRequestBody` maps it to the wire. */
export type ImageGenerationRequest = {
  model: string;
  prompt: string;
  aspectRatio?: string;
  area?: "1K" | "2K" | "4K";
  /** H3 only. Inline images default to PNG for the TUI asset writer. */
  outputFormat?: "png" | "jpeg" | "webp";
  width?: number;
  height?: number;
  responseFormat?: ImageOutputFormat;
  seed?: number;
  /** How many images one call returns. */
  count?: number;
  promptOptimizer?: boolean;
};

export type ImageGenerationResponse = {
  imageUrls: string[];
  imagesBase64: string[];
  successCount: number;
  failedCount: number;
  failures?: { index: number; code?: string; message?: string }[];
  statusCode?: number;
  statusMessage?: string;
  traceId?: string;
  /** Hours before the returned URLs expire, when the call asked for URLs. */
  urlTtlHours?: number;
};

const IMAGE_REQUEST_TIMEOUT_MS = () =>
  readPositiveIntEnv("LINGHUN_PROVIDER_TIMEOUT_MS", 120_000);

function invalidRequest(message: string, suggestion: string): LinghunError {
  return new LinghunError({
    code: "IMAGE_REQUEST_INVALID",
    message: `Image generation request is invalid: ${message}`,
    suggestion,
    recoverable: true,
  });
}

function h3Body(request: ImageGenerationRequest, prompt: string): Record<string, unknown> {
  const { width, height, area, aspectRatio, count = 1, responseFormat = "url" } = request;
  const invalid = (message: string) => invalidRequest(message, "Check H3 image parameters.");
  if (Array.from(prompt).length > 32000) throw invalid("prompt exceeds 32000 characters");
  if (request.seed !== undefined) throw invalid("seed is not supported");
  if (!Number.isInteger(count) || count < 1 || count > 10) throw invalid("count must be 1..10");
  if (!IMAGE_OUTPUT_FORMATS.includes(responseFormat)) throw invalid("unsupported response format");
  const body: Record<string, unknown> = {
    model: H3_IMAGE_MODEL, prompt, n: count,
    response_format: responseFormat === "base64" ? "b64_json" : "url",
    disable_prompt_enhanced: request.promptOptimizer === false,
  };
  let pixels: number;
  if (width !== undefined || height !== undefined) {
    if (width === undefined || height === undefined || !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) || width <= 0 || height <= 0 ||
        aspectRatio !== undefined || area !== undefined) {
      throw invalid("use paired positive dimensions without aspectRatio or area");
    }
    pixels = width * height;
    if (pixels < 655360 || pixels > 20000000 || Math.max(width, height) > 3 * Math.min(width, height)) {
      throw invalid("unsupported H3 size or ratio");
    }
    body.size = String(width) + "x" + height;
  } else {
    if (area !== undefined && !["1K", "2K", "4K"].includes(area)) throw invalid("invalid area");
    pixels = ({ "1K": 1024, "2K": 2048, "4K": 4096 }[area ?? "4K"]) ** 2;
    if (area) body.area = area;
    if (aspectRatio !== undefined && aspectRatio !== "auto") {
      if (!/^[1-9]\d{0,2}:[1-9]\d{0,2}$/.test(aspectRatio)) throw invalid("expected X:Y");
      const [x = 0, y = 0] = aspectRatio.split(":").map(Number);
      if (Math.max(x, y) > Math.min(300, 3 * Math.min(x, y))) throw invalid("invalid ratio");
      body.aspect_ratio = aspectRatio;
    } else if (request.promptOptimizer === false) {
      throw invalid("disabling enhancement requires explicit dimensions or a ratio");
    }
  }
  const format = request.outputFormat ?? (responseFormat === "base64" ? "png" : "jpeg");
  if (!["png", "jpeg", "webp"].includes(format)) throw invalid("unsupported output format");
  body.output_format = format;
  if (responseFormat === "base64" && pixels * count > (format === "png" ? 20000000 : 80000000)) {
    throw invalid("base64 area exceeded");
  }
  return body;
}

function assertDimension(label: string, value: number): void {
  if (!Number.isInteger(value)) {
    throw invalidRequest(`${label} must be an integer`, `Pass an integer ${label} in pixels.`);
  }
  if (value < IMAGE_MIN_DIMENSION || value > IMAGE_MAX_DIMENSION) {
    throw invalidRequest(
      `${label} must be between ${IMAGE_MIN_DIMENSION} and ${IMAGE_MAX_DIMENSION}`,
      `Use a ${label} inside the supported pixel range.`,
    );
  }
  if (value % IMAGE_DIMENSION_MULTIPLE !== 0) {
    throw invalidRequest(
      `${label} must be divisible by ${IMAGE_DIMENSION_MULTIPLE}`,
      `Round ${label} to the nearest multiple of ${IMAGE_DIMENSION_MULTIPLE}.`,
    );
  }
}

/**
 * Validates the request and maps it to the wire body. Only fields the caller actually set
 * are emitted, so provider-side defaults stay in force and nothing is silently fixed.
 */
export function createImageGenerationRequestBody(
  request: ImageGenerationRequest,
): Record<string, unknown> {
  const model = request.model.trim();
  if (!model) {
    throw invalidRequest("model is required", "Set an image model on the image role route.");
  }
  if (!findKnownImageModel(model)) {
    throw invalidRequest(
      `model ${model} is not a known image model`,
      `Known image models: ${imageModelIds.join(", ")}.`,
    );
  }
  const prompt = request.prompt.trim();
  if (!prompt) {
    throw invalidRequest("prompt is required", "Describe the image you want to generate.");
  }
  if (model === H3_IMAGE_MODEL) return h3Body(request, prompt);
  if (request.area !== undefined || request.outputFormat !== undefined) {
    throw invalidRequest("area and outputFormat require H3", "Omit H3 options for Image 01.");
  }
  if (prompt.length > IMAGE_PROMPT_MAX_LENGTH) {
    throw invalidRequest(
      `prompt exceeds ${IMAGE_PROMPT_MAX_LENGTH} characters`,
      "Shorten the prompt and retry.",
    );
  }
  if (request.aspectRatio !== undefined && !IMAGE_ASPECT_RATIOS.includes(request.aspectRatio)) {
    throw invalidRequest(
      `aspect_ratio ${request.aspectRatio} is not supported`,
      `Supported aspect ratios: ${IMAGE_ASPECT_RATIOS.join(", ")}.`,
    );
  }
  // width and height only take effect as a pair; a lone value would be dropped server side.
  if ((request.width === undefined) !== (request.height === undefined)) {
    throw invalidRequest(
      "width and height must be sent together",
      "Provide both width and height, or use aspectRatio instead.",
    );
  }
  if (request.width !== undefined) assertDimension("width", request.width);
  if (request.height !== undefined) assertDimension("height", request.height);
  if (request.responseFormat !== undefined && !IMAGE_OUTPUT_FORMATS.includes(request.responseFormat)) {
    throw invalidRequest(
      `response_format ${request.responseFormat} is not supported`,
      `Supported output formats: ${IMAGE_OUTPUT_FORMATS.join(", ")}.`,
    );
  }
  if (request.count !== undefined) {
    if (
      !Number.isInteger(request.count) ||
      request.count < IMAGE_MIN_COUNT ||
      request.count > IMAGE_MAX_COUNT
    ) {
      throw invalidRequest(
        `count must be an integer between ${IMAGE_MIN_COUNT} and ${IMAGE_MAX_COUNT}`,
        "Request a supported number of images per call.",
      );
    }
  }
  if (request.seed !== undefined && !Number.isInteger(request.seed)) {
    throw invalidRequest("seed must be an integer", "Pass an integer seed for reproducible runs.");
  }
  const body: Record<string, unknown> = { model, prompt };
  if (request.aspectRatio !== undefined) body.aspect_ratio = request.aspectRatio;
  if (request.width !== undefined) body.width = request.width;
  if (request.height !== undefined) body.height = request.height;
  if (request.responseFormat !== undefined) body.response_format = request.responseFormat;
  if (request.seed !== undefined) body.seed = request.seed;
  if (request.count !== undefined) body.n = request.count;
  if (request.promptOptimizer !== undefined) body.prompt_optimizer = request.promptOptimizer;
  return body;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

// The counters are typed as integers but are returned quoted in practice, so accept both.
function asCount(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function asOptionalNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

// Buffer.from silently ignores bad characters. Validate before the TUI persists the bytes.
function isInlineBase64(value: string): boolean {
  if (/[^A-Za-z0-9+/=]/.test(value)) return false;
  const padding = value.indexOf("=");
  if (padding === -1) return value.length % 4 !== 1;
  return value.length % 4 === 0 && (padding === value.length - 1 ||
    (padding === value.length - 2 && value.endsWith("==")));
}

/**
 * Decodes the JSON body. The transport can answer HTTP 200 while reporting a failure in
 * `base_resp.status_code`, so a non-zero status is surfaced as an error rather than as an
 * empty success.
 */
export function decodeImageGenerationResponse(parsed: unknown): ImageGenerationResponse {
  const root = asRecord(parsed);
  if (!root) {
    throw new LinghunError({
      code: "IMAGE_RESPONSE_MALFORMED",
      message: "Image generation response was not a JSON object.",
      suggestion: "Check the configured base URL; a gateway may be rewriting the response.",
      recoverable: true,
    });
  }
  const baseResp = asRecord(root.base_resp);
  const statusCode = asOptionalNumber(baseResp?.status_code);
  const statusMessage = asOptionalString(baseResp?.status_msg);
  if (statusCode !== undefined && statusCode !== 0) {
    throw new LinghunError({
      code: "IMAGE_GENERATION_REJECTED",
      message: `Image generation failed: status ${statusCode}${statusMessage ? ` (${statusMessage})` : ""}.`,
      suggestion:
        "Check the API key, the account balance and whether the prompt was flagged, then retry.",
      recoverable: true,
    });
  }
  if (Array.isArray(root.data)) {
    const imageUrls: string[] = [];
    const imagesBase64: string[] = [];
    const failures: NonNullable<ImageGenerationResponse["failures"]> = [];
    for (const [offset, raw] of root.data.entries()) {
      const item = asRecord(raw);
      const error = asRecord(item?.error);
      const url = asOptionalString(item?.url);
      const encoded = asOptionalString(item?.b64_json);
      if (error && item?.url === undefined && item?.b64_json === undefined) {
        failures.push({ index: offset + 1, code: asOptionalString(error.code), message: asOptionalString(error.message) });
      } else if (item?.error === undefined && url && !encoded) imageUrls.push(url);
      else if (item?.error === undefined && encoded && !url && isInlineBase64(encoded)) imagesBase64.push(encoded);
      else throw new LinghunError({ code: "IMAGE_RESPONSE_MALFORMED", message: "Invalid H3 image item.", recoverable: false });
    }
    const successCount = imageUrls.length + imagesBase64.length;
    if (!successCount) throw new LinghunError({
      code: "IMAGE_RESPONSE_EMPTY", message: "No H3 images succeeded.", recoverable: false,
    });
    return {
      imageUrls, imagesBase64, successCount, failedCount: failures.length, failures,
      traceId: asOptionalString(root.request_id),
      urlTtlHours: imageUrls.length ? MINIMAX_IMAGE_URL_TTL_HOURS : undefined,
    };
  }
  const data = asRecord(root.data);
  const imageUrls = asStringArray(data?.image_urls);
  const imagesBase64 = asStringArray(data?.image_base64);
  const metadata = asRecord(root.metadata);
  const failedCount = asCount(metadata?.failed_count);
  const successCount = asCount(metadata?.success_count);
  if (imageUrls.length === 0 && imagesBase64.length === 0) {
    throw new LinghunError({
      code: "IMAGE_RESPONSE_EMPTY",
      message: `Image generation returned no images (failed count ${failedCount}).`,
      suggestion: "Rewrite the prompt and retry; every requested image may have been rejected.",
      recoverable: true,
    });
  }
  return {
    imageUrls,
    imagesBase64,
    successCount: successCount || imageUrls.length + imagesBase64.length,
    failedCount,
    statusCode,
    statusMessage,
    traceId: asOptionalString(root.id),
    urlTtlHours: imageUrls.length > 0 ? MINIMAX_IMAGE_URL_TTL_HOURS : undefined,
  };
}

export type ImageGenerationCall = {
  apiKey?: string;
  /** H3 requires an explicit official MiniMax HTTPS URL to select the region. */
  baseUrl?: string;
  request: ImageGenerationRequest;
  signal?: AbortSignal;
};

export function resolveImageEndpoint(baseUrl?: string, model?: string): string {
  if (model === H3_IMAGE_MODEL) {
    // A routed gateway key must never be forwarded to a different provider.
    const origin = baseUrl && URL.canParse(baseUrl) ? new URL(baseUrl).origin : "";
    if (!["https://api.minimax.io", "https://api.minimax.cn", "https://api.minimaxi.com"].includes(origin) ||
        !baseUrl?.toLowerCase().startsWith("https://")) {
      throw invalidRequest("H3 requires an official MiniMax HTTPS base URL", "Check the image provider route.");
    }
    return resolveImageRegion(baseUrl) === "cn_zh"
      ? "https://api.minimax.cn/v1/images/generations"
      : "https://api.minimax.io/v1/images/generations";
  }
  return resolveMiniMaxImageEndpoint(baseUrl);
}

export function resolveImageRegion(baseUrl?: string): string {
  if (baseUrl) {
    try {
      if (new URL(baseUrl).hostname === "api.minimax.cn") return "cn_zh";
    } catch {
      return "global_en";
    }
  }
  return resolveMiniMaxRegion(baseUrl);
}

export function isKnownImageModel(modelId: string): boolean {
  return imageModelIds.includes(modelId);
}

/** Sends one image generation call and returns the decoded images. */
export async function generateImage(call: ImageGenerationCall): Promise<ImageGenerationResponse> {
  const apiKey = call.apiKey?.trim();
  if (!apiKey) {
    throw new LinghunError({
      code: "MODEL_API_KEY_MISSING",
      message: "Image generation needs an API key on the routed provider.",
      suggestion: "Set the provider api_key in provider.env, then run /model doctor.",
      recoverable: true,
    });
  }
  const body = createImageGenerationRequestBody(call.request);
  const h3 = body.model === H3_IMAGE_MODEL;
  const endpoint = resolveImageEndpoint(call.baseUrl, call.request.model.trim());
  const timeoutMs = h3 ? Math.max(600_000, IMAGE_REQUEST_TIMEOUT_MS()) : IMAGE_REQUEST_TIMEOUT_MS();
  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
  let response: Response;
  let parsed: unknown;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      ...(h3 ? { redirect: "error" as const } : {}),
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: call.signal
        ? AbortSignal.any([call.signal, timeoutController.signal])
        : timeoutController.signal,
    });
    if (!h3) clearTimeout(timer); // Preserve the legacy header-only timeout.
    if (response.ok) {
      try {
        parsed = await response.json();
      } catch (error) {
        if (h3 && (timeoutController.signal.aborted || call.signal?.aborted)) throw error;
      }
    }
  } catch (error) {
    if (timeoutController.signal.aborted && !call.signal?.aborted) {
      throw new LinghunError({
        code: "PROVIDER_REQUEST_TIMEOUT",
        message: `Image generation timed out after ${timeoutMs}ms.` +
          (h3 ? " The request may be billed. Check its status before resubmitting." : ""),
        suggestion: h3 ? "Check generation status before resubmitting; the request may be billed."
          : "Raise LINGHUN_PROVIDER_TIMEOUT_MS or retry with fewer images.",
        recoverable: !h3,
        cause: error,
      });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    const authFailure = response.status === 401 || response.status === 403;
    throw new LinghunError({
      code: authFailure ? "PROVIDER_API_KEY_ERROR" : "PROVIDER_HTTP_ERROR",
      message: `Image generation failed: HTTP ${response.status}.`,
      suggestion: authFailure
        ? "Check that the provider api_key is valid for the image endpoint."
        : "Run /model doctor and confirm the image model and base URL are accepted.",
      recoverable: true,
    });
  }
  if (h3) {
    const data = asRecord(parsed)?.data;
    if (!Array.isArray(data) || data.length !== body.n) {
      throw new LinghunError({ code: "IMAGE_RESPONSE_MALFORMED", message: "Unexpected H3 result count.", recoverable: false });
    }
  }
  const result = decodeImageGenerationResponse(parsed);
  if (h3 && (body.response_format === "b64_json" ? result.imageUrls : result.imagesBase64).length > 0) {
    throw new LinghunError({
      code: "IMAGE_RESPONSE_MALFORMED", message: "Unexpected H3 image format.", recoverable: false,
    });
  }
  return result;
}
