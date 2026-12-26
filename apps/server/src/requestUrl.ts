import * as Option from "effect/Option";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

function firstHeader(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const first = value.split(",")[0]?.trim();
  return first && first.length > 0 ? first : undefined;
}

/**
 * `HttpServerRequest.toURL` that honors `X-Forwarded-Proto` and `X-Forwarded-Host`
 * so TLS-terminating proxies verify OAuth and pairing URLs against the client-visible
 * origin. The path stays the server's own, so routes match behind a path-prefixed relay.
 */
export const requestUrl = (request: HttpServerRequest.HttpServerRequest): Option.Option<URL> => {
  const forwardedProto = firstHeader(request.headers["x-forwarded-proto"]);
  const base = HttpServerRequest.toURL(
    forwardedProto === "https" && request.protocol !== "https"
      ? request.modify({ protocol: "https" })
      : request,
  );
  if (Option.isNone(base)) return base;

  const url = new URL(base.value.href);
  if (forwardedProto === "http" || forwardedProto === "https") {
    url.protocol = `${forwardedProto}:`;
  }
  const forwardedHost = firstHeader(request.headers["x-forwarded-host"]);
  if (forwardedHost) {
    // Setting `host` without a port keeps the old one, which would leak the local listener port.
    url.port = "";
    url.host = forwardedHost;
  }
  return Option.some(url);
};

function cleanForwardedPrefix(
  request: HttpServerRequest.HttpServerRequest,
  origin: string,
): string {
  const raw = firstHeader(request.headers["x-forwarded-prefix"]);
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return "";
  const clean = raw.replace(/\/+$/u, "");
  if (clean.length === 0) return "";
  const resolved = URL.parse(clean, origin);
  if (
    resolved === null ||
    resolved.origin !== origin ||
    resolved.pathname !== clean ||
    resolved.search !== "" ||
    resolved.hash !== ""
  ) {
    return "";
  }
  return clean;
}

/**
 * The client-visible base URL for this environment, including a relay's
 * `X-Forwarded-Prefix` (for example `https://relay.example/e/<environmentId>`),
 * without a trailing slash.
 */
export const publicRequestBaseUrl = (
  request: HttpServerRequest.HttpServerRequest,
): Option.Option<string> =>
  Option.map(
    requestUrl(request),
    (url) => `${url.origin}${cleanForwardedPrefix(request, url.origin)}`,
  );

/**
 * The full URL the client addressed, including a relay's `X-Forwarded-Prefix`
 * (for example `/e/<environmentId>`). Only for comparing against what the client
 * signed, such as a DPoP `htu`; never for routing.
 */
export const publicRequestUrl = (
  request: HttpServerRequest.HttpServerRequest,
): Option.Option<URL> =>
  Option.map(requestUrl(request), (url) => {
    const cleanPrefix = cleanForwardedPrefix(request, url.origin);
    if (
      cleanPrefix.length > 0 &&
      !url.pathname.startsWith(`${cleanPrefix}/`) &&
      url.pathname !== cleanPrefix
    ) {
      url.pathname = `${cleanPrefix}${url.pathname}`;
    }
    return url;
  });
