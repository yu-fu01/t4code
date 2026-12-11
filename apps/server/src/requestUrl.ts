import * as Option from "effect/Option";
import { HttpServerRequest } from "effect/http";

function firstHeader(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const first = value.split(",")[0]?.trim();
  return first && first.length > 0 ? first : undefined;
}

/**
 * `HttpServerRequest.toURL` that honors `X-Forwarded-Proto`, `X-Forwarded-Host`,
 * and `X-Forwarded-Prefix` so TLS-terminating proxies and path-prefixed self-hosted
 * relay tunnels verify DPoP, OAuth, and pairing URLs against the client-visible URL.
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
    url.host = forwardedHost;
  }
  const forwardedPrefix = firstHeader(request.headers["x-forwarded-prefix"]);
  if (forwardedPrefix && forwardedPrefix.startsWith("/")) {
    const cleanPrefix = forwardedPrefix.replace(/\/+$/u, "");
    if (
      cleanPrefix.length > 0 &&
      !url.pathname.startsWith(`${cleanPrefix}/`) &&
      url.pathname !== cleanPrefix
    ) {
      url.pathname = `${cleanPrefix}${url.pathname.startsWith("/") ? url.pathname : `/${url.pathname}`}`;
    }
  }
  return Option.some(url);
};
