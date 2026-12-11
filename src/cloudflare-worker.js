const API_PATH = /^\/api\/v1(?:\/|$)/;
const HEALTH_PATH = /^\/health(?:\/|$)/;

function jsonError(status, error) {
  return Response.json(
    { error },
    {
      status,
      headers: { "cache-control": "no-store" },
    },
  );
}

function getApiOrigin(value) {
  if (typeof value !== "string" || value.length === 0) return null;

  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

export default {
  async fetch(request, env) {
    const incomingUrl = new URL(request.url);
    const isApiRequest = API_PATH.test(incomingUrl.pathname);
    const isHealthRequest = HEALTH_PATH.test(incomingUrl.pathname);

    if (!isApiRequest && !isHealthRequest) {
      return env.ASSETS.fetch(request);
    }

    const apiOrigin = getApiOrigin(env.FD_API_ORIGIN);
    if (!apiOrigin) {
      return jsonError(
        env.FD_API_ORIGIN ? 500 : 503,
        env.FD_API_ORIGIN
          ? "football_dynasty_api_origin_invalid"
          : "football_dynasty_api_unconfigured",
      );
    }

    const upstreamUrl = new URL(
      incomingUrl.pathname + incomingUrl.search,
      apiOrigin,
    );

    try {
      // Clone the original request so POST bodies, Telegram initData and
      // idempotency keys survive the same-origin proxy unchanged.
      const upstreamRequest = new Request(upstreamUrl, request);
      const headers = new Headers(upstreamRequest.headers);
      for (const header of [
        "connection",
        "keep-alive",
        "proxy-authenticate",
        "proxy-authorization",
        "te",
        "trailer",
        "transfer-encoding",
        "upgrade",
        "host",
      ]) {
        headers.delete(header);
      }
      headers.set("x-forwarded-host", incomingUrl.host);
      headers.set("x-forwarded-proto", incomingUrl.protocol.slice(0, -1));

      const proxiedRequest = new Request(upstreamRequest, {
        headers,
        redirect: "manual",
      });
      const upstreamResponse = await fetch(proxiedRequest);
      const responseHeaders = new Headers(upstreamResponse.headers);
      responseHeaders.set("cache-control", "no-store");

      return new Response(upstreamResponse.body, {
        status: upstreamResponse.status,
        statusText: upstreamResponse.statusText,
        headers: responseHeaders,
      });
    } catch {
      return jsonError(502, "football_dynasty_api_unavailable");
    }
  },
};
