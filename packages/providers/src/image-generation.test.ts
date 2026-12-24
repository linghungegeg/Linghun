import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MINIMAX_BASE_URL,
  DEFAULT_MINIMAX_CN_BASE_URL,
  MINIMAX_IMAGE_ENDPOINTS,
} from "@linghun/shared";
import {
  createImageGenerationRequestBody,
  decodeImageGenerationResponse,
  defaultImageModelId,
  findKnownImageModel,
  generateImage,
  listKnownImageModels,
  minimaxImageModels,
} from "./image-generation.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

type FetchMock = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

function successBody(overrides?: Record<string, unknown>): Record<string, unknown> {
  return {
    id: "trace-1",
    data: { image_urls: ["https://example.invalid/first.png"] },
    metadata: { success_count: 1, failed_count: 0 },
    base_resp: { status_code: 0, status_msg: "success" },
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MiniMax-H3-Image", () => {
  const request = { model: "MiniMax-H3-Image", prompt: "test" };

  it("validates size, ratio, enhancement and total JPEG area independently of Image 01", () => {
    for (const options of [
      { width: 640, height: 1024, count: 1 },
      { width: 5000, height: 4000, count: 4, responseFormat: "base64" },
      { aspectRatio: "300:100", area: "1K", count: 10, promptOptimizer: false },
      { aspectRatio: "100:300", area: "4K", count: 4, responseFormat: "base64" },
      { width: 600, height: 1800, promptOptimizer: false },
      { area: "2K", count: 10, responseFormat: "base64" },
      { prompt: "𠮷".repeat(32000) },
    ] as const) expect(createImageGenerationRequestBody({ ...request, outputFormat: "jpeg", ...options })).toBeDefined();
    for (const options of [
      { width: 640, height: 1023 }, { width: 5001, height: 4000 }, { aspectRatio: "300:99" },
      { width: 1024, height: 1024, aspectRatio: "1:1", area: "1K" },
      { area: "2K", promptOptimizer: false }, { count: 5, responseFormat: "base64" },
      { count: 11 }, { seed: 5 }, { prompt: "x".repeat(32001) }, { height: 1024 },
    ] as const) expect(() => createImageGenerationRequestBody({ ...request, outputFormat: "jpeg", ...options })).toThrow();
    expect(() => createImageGenerationRequestBody({ ...request, responseFormat: "base64", count: 2 })).toThrow();
    expect(createImageGenerationRequestBody({ ...request, responseFormat: "base64" }).output_format).toBe("png");
  });

  it("routes by region and keeps successful images alongside indexed failures", async () => {
    const fetchMock = vi.fn<FetchMock>().mockImplementation(async () => jsonResponse({
      data: [{ error: { code: "1027", message: "rejected" } }, { b64_json: "YQ==" }],
      request_id: "trace-h3", usage: { generated_images: 1 },
    }));
    vi.stubGlobal("fetch", fetchMock);
    for (const baseUrl of [DEFAULT_MINIMAX_CN_BASE_URL, "https://api.minimax.cn/v1", DEFAULT_MINIMAX_BASE_URL]) {
      const result = await generateImage({ apiKey: "test", baseUrl,
        request: { ...request, width: 2720, height: 1536, count: 2, responseFormat: "base64", promptOptimizer: false },
      });
      const [url, init] = fetchMock.mock.calls.at(-1)!;
      expect(url).toBe(baseUrl === DEFAULT_MINIMAX_BASE_URL
        ? "https://api.minimax.io/v1/images/generations" : "https://api.minimax.cn/v1/images/generations");
      expect(JSON.parse(String(init?.body))).toEqual({ ...request, size: "2720x1536", n: 2,
        response_format: "b64_json", output_format: "png", disable_prompt_enhanced: true });
      expect(result).toMatchObject({ imagesBase64: ["YQ=="], successCount: 1, failedCount: 1,
        failures: [{ index: 1, code: "1027" }], traceId: "trace-h3" });
    }
    expect(decodeImageGenerationResponse({ data: [{ url: "https://example.invalid/img" }] }))
      .toMatchObject({ successCount: 1, urlTtlHours: 24 });
    expect(() => decodeImageGenerationResponse({ data: [{ error: { code: "1027" } }] })).toThrow();
  });

  it.each([400, 401, 402, 422, 429, 500])("does not retry HTTP %i", async (status) => {
    const mock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse({}, status));
    vi.stubGlobal("fetch", mock);
    await expect(generateImage({ apiKey: "test", baseUrl: DEFAULT_MINIMAX_BASE_URL, request })).rejects.toThrow(String(status));
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("does not follow redirects that can replay a billable POST", async () => {
    const mock = vi.fn<FetchMock>().mockResolvedValue(jsonResponse({ data: [{ url: "https://example.invalid/img" }] }));
    vi.stubGlobal("fetch", mock);
    await generateImage({ apiKey: "test", baseUrl: DEFAULT_MINIMAX_BASE_URL, request });
    expect(mock.mock.calls[0]?.[1]?.redirect).toBe("error");
  });

  it("keeps the timeout active until the H3 response body is read", async () => {
    vi.useFakeTimers();
    try {
      const mock = vi.fn<FetchMock>().mockImplementation(async (_, init) => {
        const response = jsonResponse({});
        vi.spyOn(response, "json").mockImplementation(() => new Promise((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }));
        return response;
      });
      vi.stubGlobal("fetch", mock);
      const pending = generateImage({ apiKey: "test", baseUrl: DEFAULT_MINIMAX_BASE_URL, request }).catch((error) => error);
      await vi.advanceTimersByTimeAsync(600000);
      expect(mock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      expect(await pending).toMatchObject({ code: "PROVIDER_REQUEST_TIMEOUT", recoverable: false });
      expect(mock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects URLs when an inline H3 image was requested", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse({ data: [{ url: "https://example.invalid/img" }] }));
    await expect(generateImage({ apiKey: "test", baseUrl: DEFAULT_MINIMAX_BASE_URL, request: { ...request, responseFormat: "base64" } }))
      .rejects.toMatchObject({ code: "IMAGE_RESPONSE_MALFORMED", recoverable: false });
  });

  it.each([
    { responseFormat: "url", image: { url: "https://example.invalid/img" } },
    { responseFormat: "base64", image: { b64_json: "YQ==" } },
  ] as const)("rejects a single item carrying both an error and $responseFormat data", async ({ responseFormat, image }) => {
    const mock = vi.fn<FetchMock>().mockImplementation(async () => jsonResponse({
      data: [image, { ...image, error: { code: "1027", message: "rejected" } }],
    }));
    vi.stubGlobal("fetch", mock);
    await expect(generateImage({
      apiKey: "test", baseUrl: DEFAULT_MINIMAX_BASE_URL,
      request: { ...request, count: 2, area: "1K", responseFormat },
    })).rejects.toMatchObject({ code: "IMAGE_RESPONSE_MALFORMED", recoverable: false });
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("does not accept an error envelope as a successful batch", () => {
    expect(() => decodeImageGenerationResponse({
      base_resp: { status_code: 1008 }, data: [{ url: "https://example.invalid/img" }],
    })).toThrow(/1008/);
  });

  it.each([undefined, "", "bad", "https://gateway.example/v1", "https://notminimaxi.com", "http://api.minimax.io"])(
    "rejects unverified H3 routes before fetch: %s", async (baseUrl) => {
      const mock = vi.fn<FetchMock>();
      vi.stubGlobal("fetch", mock);
      await expect(generateImage({ apiKey: "test", baseUrl, request })).rejects.toThrow(/official MiniMax/);
      expect(mock).not.toHaveBeenCalled();
    },
  );

  it.each(["!!!", " ", "A", "Y==="])("rejects malformed inline data: %s", (b64_json) => {
    expect(() => decodeImageGenerationResponse({ data: [{ b64_json }] })).toThrow(/Invalid H3/);
  });

  it("does not resubmit after a generation timeout", async () => {
    vi.useFakeTimers();
    try {
      const mock = vi.fn<FetchMock>().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      }));
      vi.stubGlobal("fetch", mock);
      const check = expect(generateImage({ apiKey: "test", baseUrl: DEFAULT_MINIMAX_BASE_URL, request })).rejects.toMatchObject({
        code: "PROVIDER_REQUEST_TIMEOUT", recoverable: false, message: expect.stringMatching(/billed/),
      });
      await vi.advanceTimersByTimeAsync(599999);
      expect(mock.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await check;
      expect(mock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("image model registry", () => {
  it("registers image models with the default first", () => {
    expect(minimaxImageModels.map((model) => model.id)).toEqual(["image-01", "image-01-live", "MiniMax-H3-Image"]);
    expect(defaultImageModelId).toBe("image-01");
    for (const model of minimaxImageModels) {
      expect(model.providerId).toBe("minimax");
      expect(model.outputFormats).toEqual(["url", "base64"]);
      expect(model.urlTtlHours).toBe(24);
    }
  });

  it("looks up known image models and rejects text models", () => {
    expect(findKnownImageModel("image-01")?.displayName).toBe("MiniMax Image 01");
    expect(findKnownImageModel("image-01-live")?.displayName).toBe("MiniMax Image 01 Live");
    expect(findKnownImageModel("MiniMax-M3")).toBeUndefined();
    expect(listKnownImageModels()).toHaveLength(3);
  });
});

describe("image generation request schema", () => {
  it("emits only the fields the caller set", () => {
    expect(createImageGenerationRequestBody({ model: "image-01", prompt: "a red circle" })).toEqual({
      model: "image-01",
      prompt: "a red circle",
    });
  });

  it("maps every optional field to its wire name", () => {
    expect(
      createImageGenerationRequestBody({
        model: "image-01",
        prompt: "a red circle",
        aspectRatio: "16:9",
        responseFormat: "base64",
        seed: 7,
        count: 3,
        promptOptimizer: true,
      }),
    ).toEqual({
      model: "image-01",
      prompt: "a red circle",
      aspect_ratio: "16:9",
      response_format: "base64",
      seed: 7,
      n: 3,
      prompt_optimizer: true,
    });
  });

  it("passes width and height through as a pair", () => {
    expect(
      createImageGenerationRequestBody({
        model: "image-01",
        prompt: "a red circle",
        width: 1024,
        height: 768,
      }),
    ).toMatchObject({ width: 1024, height: 768 });
  });

  it("rejects requests the endpoint would refuse", () => {
    expect(() => createImageGenerationRequestBody({ model: "image-01", prompt: "  " })).toThrow(
      /prompt is required/,
    );
    expect(() =>
      createImageGenerationRequestBody({ model: "MiniMax-M3", prompt: "a red circle" }),
    ).toThrow(/not a known image model/);
    expect(() =>
      createImageGenerationRequestBody({ model: "image-01", prompt: "x", aspectRatio: "5:4" }),
    ).toThrow(/aspect_ratio 5:4 is not supported/);
    expect(() =>
      createImageGenerationRequestBody({ model: "image-01", prompt: "x", width: 1024 }),
    ).toThrow(/width and height must be sent together/);
    expect(() =>
      createImageGenerationRequestBody({
        model: "image-01",
        prompt: "x",
        width: 1020,
        height: 1024,
      }),
    ).toThrow(/width must be divisible by 8/);
    expect(() =>
      createImageGenerationRequestBody({ model: "image-01", prompt: "x", width: 256, height: 256 }),
    ).toThrow(/width must be between 512 and 2048/);
    expect(() =>
      createImageGenerationRequestBody({ model: "image-01", prompt: "x", count: 10 }),
    ).toThrow(/count must be an integer between 1 and 9/);
    expect(() =>
      createImageGenerationRequestBody({ model: "image-01", prompt: "x".repeat(1501) }),
    ).toThrow(/prompt exceeds 1500 characters/);
  });
});

describe("image generation response decoding", () => {
  it("decodes URLs, counters and the trace id", () => {
    const decoded = decodeImageGenerationResponse(successBody());

    expect(decoded.imageUrls).toEqual(["https://example.invalid/first.png"]);
    expect(decoded.imagesBase64).toEqual([]);
    expect(decoded.successCount).toBe(1);
    expect(decoded.failedCount).toBe(0);
    expect(decoded.statusCode).toBe(0);
    expect(decoded.traceId).toBe("trace-1");
    expect(decoded.urlTtlHours).toBe(24);
  });

  it("accepts counters returned as strings", () => {
    const decoded = decodeImageGenerationResponse(
      successBody({
        data: { image_urls: ["https://example.invalid/a.png", "https://example.invalid/b.png"] },
        metadata: { success_count: "2", failed_count: "1" },
      }),
    );

    expect(decoded.successCount).toBe(2);
    expect(decoded.failedCount).toBe(1);
  });

  it("decodes inline base64 images without a URL lifetime", () => {
    const decoded = decodeImageGenerationResponse(
      successBody({ data: { image_base64: ["aGVsbG8="] } }),
    );

    expect(decoded.imagesBase64).toEqual(["aGVsbG8="]);
    expect(decoded.imageUrls).toEqual([]);
    expect(decoded.urlTtlHours).toBeUndefined();
  });

  it("surfaces a non-zero status code instead of reporting an empty success", () => {
    expect(() =>
      decodeImageGenerationResponse(
        successBody({ base_resp: { status_code: 1026, status_msg: "sensitive content" } }),
      ),
    ).toThrow(/status 1026 \(sensitive content\)/);
  });

  it("reports a rejected generation when no image came back", () => {
    expect(() =>
      decodeImageGenerationResponse(
        successBody({ data: {}, metadata: { success_count: 0, failed_count: 1 } }),
      ),
    ).toThrow(/returned no images \(failed count 1\)/);
  });

  it("reports a malformed body", () => {
    expect(() => decodeImageGenerationResponse("not json")).toThrow(/was not a JSON object/);
  });
});

describe("image generation call", () => {
  it("posts to the global endpoint with bearer auth and the mapped body", async () => {
    const fetchMock = vi.fn<FetchMock>(async () => jsonResponse(successBody()));
    vi.stubGlobal("fetch", fetchMock);

    const result = await generateImage({
      apiKey: "test-key",
      baseUrl: DEFAULT_MINIMAX_BASE_URL,
      request: { model: "image-01", prompt: "a red circle", responseFormat: "base64" },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(MINIMAX_IMAGE_ENDPOINTS.global_en);
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.method).toBe("POST");
    const headers = init?.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer test-key");
    expect(headers["content-type"]).toBe("application/json");
    expect(JSON.parse(String(init?.body))).toEqual({
      model: "image-01",
      prompt: "a red circle",
      response_format: "base64",
    });
    expect(result.imageUrls).toHaveLength(1);
  });

  it("posts to the mainland-China endpoint when the provider uses that host", async () => {
    const fetchMock = vi.fn<FetchMock>(async () => jsonResponse(successBody()));
    vi.stubGlobal("fetch", fetchMock);

    await generateImage({
      apiKey: "test-key",
      baseUrl: DEFAULT_MINIMAX_CN_BASE_URL,
      request: { model: "image-01", prompt: "a red circle" },
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe(MINIMAX_IMAGE_ENDPOINTS.cn_zh);
  });

  it("requires an API key before sending anything", async () => {
    const fetchMock = vi.fn<FetchMock>(async () => jsonResponse(successBody()));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      generateImage({ request: { model: "image-01", prompt: "a red circle" } }),
    ).rejects.toThrow(/needs an API key/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("validates the request before sending anything", async () => {
    const fetchMock = vi.fn<FetchMock>(async () => jsonResponse(successBody()));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      generateImage({ apiKey: "test-key", request: { model: "image-01", prompt: "" } }),
    ).rejects.toThrow(/prompt is required/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps an unauthorized status to an API key error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<FetchMock>(async () => jsonResponse({ message: "denied" }, 401)),
    );

    await expect(
      generateImage({ apiKey: "test-key", request: { model: "image-01", prompt: "a red circle" } }),
    ).rejects.toThrow(/HTTP 401/);
  });
});
