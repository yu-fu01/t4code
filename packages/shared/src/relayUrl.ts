import { isLocalLoopbackHost, isPrivateNetworkHost } from "./hostClassification.ts";

export function normalizeSecureRelayUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (
      url.protocol !== "https:" ||
      url.username.length > 0 ||
      url.password.length > 0 ||
      url.search.length > 0 ||
      url.hash.length > 0 ||
      !/^\/+$/u.test(url.pathname)
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Normalizes a self-hosted relay URL. Accepts `https://` and explicit `http://`
 * (for public IP or LAN servers), optional custom ports, and optional path prefixes.
 */
export function normalizeSelfHostedRelayUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      url.username.length > 0 ||
      url.password.length > 0 ||
      url.search.length > 0 ||
      url.hash.length > 0 ||
      url.hostname.length === 0
    ) {
      return null;
    }
    const cleanPath = url.pathname.replace(/\/+$/u, "");
    return cleanPath.length > 0 ? `${url.origin}${cleanPath}` : url.origin;
  } catch {
    return null;
  }
}

export function isSelfHostedRelayUrl(value: string): boolean {
  return normalizeSelfHostedRelayUrl(value) !== null;
}

function isIpv4Literal(host: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(host);
}

/**
 * Normalizes user-entered relay server address (domain or IP, with or without scheme).
 * Defaults to `http://` for loopback, private LAN, or bare IP:port; `https://` for domains.
 */
export function parseRelayServerUrlInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(trimmed)) {
    return normalizeSelfHostedRelayUrl(trimmed);
  }
  const hostPort = trimmed.split("/")[0] ?? "";
  const bareHost = hostPort.startsWith("[")
    ? hostPort.slice(1, hostPort.indexOf("]"))
    : (hostPort.split(":")[0] ?? "");
  const defaultScheme =
    isLocalLoopbackHost(bareHost) || isPrivateNetworkHost(bareHost) || isIpv4Literal(bareHost)
      ? "http://"
      : "https://";
  return normalizeSelfHostedRelayUrl(`${defaultScheme}${trimmed}`);
}

export function isPlainHttpNonLocalUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:") return false;
    return !isLocalLoopbackHost(url.hostname) && !isPrivateNetworkHost(url.hostname);
  } catch {
    return false;
  }
}

/**
 * Joins an API pathname onto a base HTTP/HTTPS URL while preserving any base path prefix
 * (e.g. `https://1.2.3.4:8443/e/env-1` + `/api/auth/token` -> `https://1.2.3.4:8443/e/env-1/api/auth/token`).
 */
export function joinBaseUrlPath(baseUrl: string, pathname: string): string {
  const url = new URL(baseUrl);
  const basePath = url.pathname.replace(/\/+$/u, "");
  const normalizedTail = pathname.startsWith("/") ? pathname : `/${pathname}`;
  url.pathname = `${basePath}${normalizedTail}` || "/";
  url.search = "";
  url.hash = "";
  return url.toString();
}

/**
 * Returns a base URL string suitable for HttpApiClient (with trailing slash when needed so
 * base path prefixes like `/e/<envId>` are preserved).
 */
export function normalizeEndpointBaseUrl(httpBaseUrl: string): string {
  const url = new URL(httpBaseUrl);
  const basePath = url.pathname.replace(/\/+$/u, "");
  url.pathname = basePath.length > 0 ? basePath : "/";
  url.search = "";
  url.hash = "";
  return url.toString();
}

/**
 * Appends a WebSocket pathname (e.g. `/ws`) onto a `wsBaseUrl` while preserving any base path
 * prefix (e.g. `wss://1.2.3.4:8443/e/env-1` -> `wss://1.2.3.4:8443/e/env-1/ws`).
 */
export function joinWsBaseUrlPath(wsBaseUrl: string, pathname = "/ws"): URL {
  const url = new URL(wsBaseUrl);
  const basePath = url.pathname.replace(/\/+$/u, "");
  const normalizedTail = pathname.startsWith("/") ? pathname : `/${pathname}`;
  if (!basePath.endsWith(normalizedTail)) {
    url.pathname = `${basePath}${normalizedTail}`;
  }
  return url;
}

const RELAY_ENVIRONMENT_BASE_PATH_PATTERN = /^(\/(?:[^/]+\/)*?e\/[^/]+)(?:\/.*)?$/u;

/**
 * Extracts a self-hosted relay environment base path (e.g. `/e/<envId>` or
 * `/relay/e/<envId>`) from a URL pathname, or `""` when the path is not a relay route.
 */
export function extractRelayEnvironmentBasePath(pathname: string): string {
  const match = RELAY_ENVIRONMENT_BASE_PATH_PATTERN.exec(pathname);
  return match?.[1] ?? "";
}

/**
 * Normalizes a peer or environment address to its origin plus any self-hosted relay
 * environment path (`/e/<envId>`), stripping credentials, query, hash, and inner paths.
 */
export function normalizePeerBaseUrl(value: string): string | null {
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return `${parsed.origin}${extractRelayEnvironmentBasePath(parsed.pathname)}`;
  } catch {
    return null;
  }
}
