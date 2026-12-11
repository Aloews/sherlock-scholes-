import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/cloudflare-worker.js";

const wrangler = JSON.parse(readFileSync("wrangler.jsonc", "utf8")) as {
  name: string;
  main: string;
  assets: {
    directory: string;
    binding: string;
    not_found_handling: string;
    run_worker_first: string[];
  };
};

type WorkerEnvironment = {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  FD_API_ORIGIN?: string;
};

type WorkerHandler = {
  fetch: (request: Request, env: WorkerEnvironment) => Promise<Response>;
};

const handler = worker as WorkerHandler;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Cloudflare Worker routing", () => {
  it("matches the connected staging Worker and serves the Vite SPA", () => {
    expect(wrangler.name).toBe("sherlock-scholes-stage");
    expect(wrangler.main).toBe("./src/cloudflare-worker.js");
    expect(wrangler.assets.directory).toBe("./dist");
    expect(wrangler.assets.binding).toBe("ASSETS");
    expect(wrangler.assets.not_found_handling).toBe("single-page-application");
    expect(wrangler.assets.run_worker_first).toEqual(["/api/*", "/health/*"]);
  });

  it("serves frontend routes from static assets", async () => {
    const assetResponse = new Response("<div id=\"root\"></div>", {
      headers: { "content-type": "text/html" },
    });
    const assetFetch = vi.fn(async () => assetResponse);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await handler.fetch(
      new Request("https://sherlock-scholes.example.workers.dev/dynasty"),
      { ASSETS: { fetch: assetFetch }, FD_API_ORIGIN: "https://api.example.test" },
    );

    expect(response).toBe(assetResponse);
    expect(assetFetch).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("proxies API mutations and preserves Telegram and idempotency headers", async () => {
    const fetchMock = vi.fn(async () => Response.json({ id: "campaign-1" }));
    vi.stubGlobal("fetch", fetchMock);
    const request = new Request(
      "https://sherlock-scholes.example.workers.dev/api/v1/campaigns?limit=2",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tg-init-data": "signed-telegram-init-data",
          "idempotency-key": "mutation-key-1",
        },
        body: JSON.stringify({ name: "Test campaign" }),
      },
    );

    const response = await handler.fetch(request, {
      ASSETS: { fetch: vi.fn() },
      FD_API_ORIGIN: "https://api.example.test",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: "campaign-1" });
    expect(fetchMock).toHaveBeenCalledOnce();

    const proxiedRequest = fetchMock.mock.calls[0]?.[0] as Request;
    expect(proxiedRequest.url).toBe(
      "https://api.example.test/api/v1/campaigns?limit=2",
    );
    expect(proxiedRequest.method).toBe("POST");
    expect(proxiedRequest.headers.get("x-tg-init-data")).toBe(
      "signed-telegram-init-data",
    );
    expect(proxiedRequest.headers.get("idempotency-key")).toBe("mutation-key-1");
    expect(proxiedRequest.headers.get("x-forwarded-host")).toBe(
      "sherlock-scholes.example.workers.dev",
    );
    expect(await proxiedRequest.json()).toEqual({ name: "Test campaign" });
  });

  it("proxies health endpoints to the Rust API", async () => {
    const fetchMock = vi.fn(async () => new Response("ready"));
    vi.stubGlobal("fetch", fetchMock);

    const response = await handler.fetch(
      new Request("https://sherlock-scholes.example.workers.dev/health/ready"),
      {
        ASSETS: { fetch: vi.fn() },
        FD_API_ORIGIN: "https://api.example.test",
      },
    );

    expect(await response.text()).toBe("ready");
    expect((fetchMock.mock.calls[0]?.[0] as Request).url).toBe(
      "https://api.example.test/health/ready",
    );
  });

  it("fails closed instead of serving index.html when the API origin is missing", async () => {
    const assetFetch = vi.fn();
    const response = await handler.fetch(
      new Request("https://sherlock-scholes.example.workers.dev/api/v1/campaigns"),
      { ASSETS: { fetch: assetFetch } },
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "football_dynasty_api_unconfigured",
    });
    expect(assetFetch).not.toHaveBeenCalled();
  });

  it("rejects non-HTTPS API origins", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await handler.fetch(
      new Request("https://sherlock-scholes.example.workers.dev/api/v1/campaigns"),
      {
        ASSETS: { fetch: vi.fn() },
        FD_API_ORIGIN: "http://api.example.test",
      },
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "football_dynasty_api_origin_invalid",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not proxy paths outside the API and health namespaces", async () => {
    const assetFetch = vi.fn(async () => new Response("asset"));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await handler.fetch(
      new Request("https://sherlock-scholes.example.workers.dev/api/docs"),
      {
        ASSETS: { fetch: assetFetch },
        FD_API_ORIGIN: "https://api.example.test",
      },
    );

    expect(await response.text()).toBe("asset");
    expect(assetFetch).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
