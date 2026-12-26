// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers, effecttsgo/global-console -- Self-hosted relay/auth module runs directly on standard Node/Web APIs outside Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  RelayAccessTokenType,
  RelayDpopTokenExchangeGrantType,
  RelayEnvironmentConnectScope,
  RelayEnvironmentStatusScope,
  RelayJwtSubjectTokenType,
  RelayMobileRegistrationScope,
  type RelayAgentActivityPublishProofPayload,
  type RelayAgentActivityPublishRequest,
  type RelayClientDeviceRecord,
  type RelayDeviceRegistrationRequest,
  type RelayEnvironmentHealthResponse,
  type RelayEnvironmentHealthResponseProofPayload,
  type RelayEnvironmentLinkProofPayload,
  type RelayEnvironmentMintResponse,
  type RelayEnvironmentMintResponseProofPayload,
  type SelfHostedRelayRegistrationMode,
  type SelfHostedRelayRole,
  type SelfHostedRelayUser,
} from "@t3tools/contracts/relay";
import { verifyDpopProof } from "@t3tools/shared/dpop";
import {
  normalizeRelayIssuer,
  RELAY_ACTIVITY_PUBLISH_TYP,
  RELAY_HEALTH_REQUEST_TYP,
  RELAY_HEALTH_RESPONSE_TYP,
  RELAY_LINK_PROOF_TYP,
  RELAY_MINT_REQUEST_TYP,
  RELAY_MINT_RESPONSE_TYP,
} from "@t3tools/shared/relayJwt";
import { normalizeSelfHostedRelayUrl } from "@t3tools/shared/relayUrl";
import { renderAdminUiHtml } from "./adminUi.ts";
import {
  deliverAgentActivityToDevice,
  publishAndDispatchAgentActivity,
  readUserAgentActivityAggregate,
} from "./agentActivity.ts";
import type { RelayServerConfig } from "./config.ts";
import { createFcmSender } from "./fcm.ts";
import { createHostRequestService, type HostRequestResult } from "./hostRequests.ts";
import { MobilePushHub } from "./mobilePushHub.ts";
import {
  type DpopAccessTokenClaims,
  getOrCreateRelayKeyPair,
  hashPassword,
  randomToken,
  type RelayKeyPair,
  sha256Hex,
  signEdDsaJwt,
  timingSafeEqualHex,
  type UserAccessTokenClaims,
  verifyEdDsaJwt,
  verifyEdDsaJwtWithPem,
  verifyPassword,
} from "./crypto.ts";
import { RelayDatabase, type StoredEnvironment, type StoredUser } from "./db.ts";
import { PresenceHub } from "./presenceHub.ts";
import { SlidingWindowRateLimiter } from "./rateLimiter.ts";
import { TunnelForwardError, TunnelHub } from "./tunnelHub.ts";

const USER_JWT_TYP = "t4-relay-user+jwt";
const DPOP_JWT_TYP = "at+jwt";
const MAX_JSON_BODY_BYTES = 1024 * 1024;
const ALLOWED_DPOP_SCOPES = new Set<string>([
  RelayEnvironmentConnectScope,
  RelayEnvironmentStatusScope,
  RelayMobileRegistrationScope,
]);

export interface RunningRelayServer {
  readonly server: NodeHttp.Server;
  readonly db: RelayDatabase;
  readonly keyPair: RelayKeyPair;
  readonly tunnelHub: TunnelHub;
  readonly presenceHub: PresenceHub;
  readonly mobilePushHub: MobilePushHub;
  readonly start: () => Promise<{
    readonly host: string;
    readonly port: number;
    readonly url: string;
  }>;
  readonly stop: () => Promise<void>;
}

function toPublicUser(user: StoredUser): SelfHostedRelayUser {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    disabled: user.disabled,
    createdAt: user.createdAt,
  };
}

function makeTraceId(): string {
  return NodeCrypto.randomBytes(16).toString("hex");
}

function getRequestIp(req: NodeHttp.IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim().length > 0) {
    return forwarded.split(",")[0]?.trim() || "unknown";
  }
  return req.socket.remoteAddress ?? "unknown";
}

function resolveIncomingRequestBaseUrl(
  req: NodeHttp.IncomingMessage,
  config: RelayServerConfig,
): string {
  const forwardedProto = req.headers["x-forwarded-proto"] ?? req.headers["x-forwarded-scheme"];
  const proto =
    typeof forwardedProto === "string" && forwardedProto.trim().length > 0
      ? forwardedProto.split(",")[0]?.trim() === "https"
        ? "https"
        : "http"
      : "http";
  const forwardedHost = req.headers["x-forwarded-host"];
  const host =
    (typeof forwardedHost === "string" && forwardedHost.split(",")[0]?.trim()) ||
    req.headers.host ||
    `127.0.0.1:${config.port}`;
  return normalizeSelfHostedRelayUrl(`${proto}://${host}`) ?? `${proto}://${host}`;
}

/**
 * Older hosts set `url.host` from X-Forwarded-Host, which keeps their local listener port when
 * the value has none; an explicit default port makes them rebuild the client's DPoP `htu`.
 */
function forwardedHostWithPort(url: URL): string {
  if (url.port) return url.host;
  return `${url.host}:${url.protocol === "https:" ? 443 : 80}`;
}

function resolveRequestBaseUrl(req: NodeHttp.IncomingMessage, config: RelayServerConfig): string {
  if (config.publicUrl) {
    return config.publicUrl;
  }
  return resolveIncomingRequestBaseUrl(req, config);
}

function resolveDpopCandidateUrls(
  req: NodeHttp.IncomingMessage,
  config: RelayServerConfig,
  pathname: string,
): ReadonlyArray<string> {
  const candidates = new Set<string>();
  const incomingBase = resolveIncomingRequestBaseUrl(req, config);
  candidates.add(`${incomingBase.replace(/\/+$/u, "")}${pathname}`);
  if (config.publicUrl) {
    candidates.add(`${config.publicUrl.replace(/\/+$/u, "")}${pathname}`);
  }
  return [...candidates];
}

function verifyDpopAgainstRequest(
  req: NodeHttp.IncomingMessage,
  config: RelayServerConfig,
  pathname: string,
  options: {
    readonly method: string;
    readonly expectedThumbprint?: string;
    readonly expectedAccessToken?: string;
  },
) {
  const proof = typeof req.headers.dpop === "string" ? req.headers.dpop : null;
  const nowEpochSeconds = Math.floor(Date.now() / 1000);
  const candidates = resolveDpopCandidateUrls(req, config, pathname);
  let lastResult = verifyDpopProof({
    proof,
    method: options.method,
    url: candidates[0] ?? pathname,
    nowEpochSeconds,
    ...(options.expectedThumbprint ? { expectedThumbprint: options.expectedThumbprint } : {}),
    ...(options.expectedAccessToken ? { expectedAccessToken: options.expectedAccessToken } : {}),
  });
  if (lastResult.ok) {
    return lastResult;
  }
  for (let index = 1; index < candidates.length; index++) {
    const candidateResult = verifyDpopProof({
      proof,
      method: options.method,
      url: candidates[index]!,
      nowEpochSeconds,
      ...(options.expectedThumbprint ? { expectedThumbprint: options.expectedThumbprint } : {}),
      ...(options.expectedAccessToken ? { expectedAccessToken: options.expectedAccessToken } : {}),
    });
    if (candidateResult.ok) {
      return candidateResult;
    }
    lastResult = candidateResult;
  }
  return lastResult;
}

function httpToWsBaseUrl(httpBaseUrl: string): string {
  const url = new URL(httpBaseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString().replace(/\/+$/u, "");
}

function makeEnvironmentEndpoint(baseUrl: string, environmentId: string) {
  const cleanBase = baseUrl.replace(/\/+$/u, "");
  const encodedId = encodeURIComponent(environmentId);
  return {
    httpBaseUrl: `${cleanBase}/e/${encodedId}`,
    wsBaseUrl: `${httpToWsBaseUrl(cleanBase)}/e/${encodedId}`,
    providerKind: "t3_relay" as const,
  };
}

const DEFAULT_CORS_ALLOW_HEADERS =
  "authorization, dpop, content-type, x-t3-client-id, x-t3-trace-id, x-request-id, traceparent, tracestate, b3, baggage";

function setCorsHeaders(
  res: NodeHttp.ServerResponse,
  corsOrigin: string,
  req?: NodeHttp.IncomingMessage,
): void {
  const reqOrigin = typeof req?.headers.origin === "string" ? req.headers.origin.trim() : "";
  if (corsOrigin === "*" && reqOrigin) {
    res.setHeader("access-control-allow-origin", reqOrigin);
    res.setHeader("access-control-allow-credentials", "true");
    res.setHeader("vary", "Origin");
  } else {
    res.setHeader("access-control-allow-origin", corsOrigin);
  }
  const requestedHeaders =
    typeof req?.headers["access-control-request-headers"] === "string"
      ? req.headers["access-control-request-headers"].trim()
      : "";
  res.setHeader(
    "access-control-allow-headers",
    requestedHeaders
      ? `${DEFAULT_CORS_ALLOW_HEADERS}, ${requestedHeaders}`
      : DEFAULT_CORS_ALLOW_HEADERS,
  );
  res.setHeader(
    "access-control-expose-headers",
    "traceparent, tracestate, b3, dpop-nonce, x-request-id, x-t3-trace-id, www-authenticate",
  );
  res.setHeader("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader("access-control-max-age", "86400");
}

function sendJson(
  res: NodeHttp.ServerResponse,
  status: number,
  body: unknown,
  corsOrigin: string,
  extraHeaders?: Record<string, string>,
): void {
  if (res.writableEnded) return;
  if (!res.getHeader("access-control-allow-origin")) {
    setCorsHeaders(res, corsOrigin);
  }
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

function readBodyBuffer(
  req: NodeHttp.IncomingMessage,
  maxBytes = MAX_JSON_BODY_BYTES,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Array<Buffer> = [];
    let total = 0;
    req.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      total += buf.byteLength;
      if (total > maxBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJsonBody<T>(req: NodeHttp.IncomingMessage): Promise<T | null> {
  try {
    const buf = await readBodyBuffer(req);
    if (buf.byteLength === 0) return null;
    return JSON.parse(buf.toString("utf8")) as T;
  } catch {
    return null;
  }
}

function parseBearerToken(req: NodeHttp.IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+(.+)$/iu.exec(header.trim());
  return match?.[1]?.trim() || null;
}

function parseDpopAuthToken(req: NodeHttp.IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header !== "string") return null;
  const match = /^DPoP\s+(.+)$/iu.exec(header.trim());
  return match?.[1]?.trim() || null;
}

function extractProxyTarget(
  pathname: string,
): { readonly environmentId: string; readonly innerPath: string } | null {
  const match = /^\/e\/([^/]+)(\/.*)?$/u.exec(pathname);
  if (!match?.[1]) return null;
  try {
    const environmentId = decodeURIComponent(match[1]);
    const innerPath = match[2] && match[2].length > 0 ? match[2] : "/";
    return { environmentId, innerPath };
  } catch {
    return null;
  }
}

export function bootstrapAdminUser(
  db: RelayDatabase,
  config: Pick<RelayServerConfig, "adminUsername" | "adminPassword">,
): void {
  if (!config.adminUsername || !config.adminPassword) {
    return;
  }
  const existing = db.findUserByUsername(config.adminUsername);
  if (existing) {
    return;
  }
  db.createUser({
    id: `usr_${NodeCrypto.randomUUID()}`,
    username: config.adminUsername,
    passwordHash: hashPassword(config.adminPassword),
    role: "admin",
    createdAt: new Date().toISOString(),
  });
}

export function createRelayServer(config: RelayServerConfig): RunningRelayServer {
  const startedAtMs = Date.now();
  const db = new RelayDatabase(config.dbPath);
  const keyPair = getOrCreateRelayKeyPair(db);
  bootstrapAdminUser(db, config);

  const getEffectiveRegistrationMode = (): SelfHostedRelayRegistrationMode => {
    const stored = db.getMeta("registration_mode");
    if (stored === "open" || stored === "closed") {
      return stored;
    }
    return config.registrationMode;
  };

  const presenceHub = new PresenceHub();
  const mobilePushHub = new MobilePushHub();
  const fcmSender = createFcmSender(config.fcmServiceAccount);
  const loginLimiter = new SlidingWindowRateLimiter({
    maxAttempts: 10,
    windowMs: 5 * 60 * 1000,
  });

  const tunnelHub = new TunnelHub({
    onOnline: (environmentId, userId) => {
      const now = new Date().toISOString();
      db.updateEnvironmentLastSeen(environmentId, now);
      presenceHub.publish(userId, {
        type: "environment_online",
        environmentId: EnvironmentId.make(environmentId),
        timestamp: now,
      });
    },
    onOffline: (environmentId, userId) => {
      const now = new Date().toISOString();
      db.updateEnvironmentLastSeen(environmentId, now);
      presenceHub.publish(userId, {
        type: "environment_offline",
        environmentId: EnvironmentId.make(environmentId),
        timestamp: now,
      });
    },
  });

  const issueUserTokens = (user: StoredUser, issuer: string, deviceLabel?: string) => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const accessToken = signEdDsaJwt(keyPair.privateKey, USER_JWT_TYP, {
      sub: user.id,
      username: user.username,
      role: user.role,
      iss: normalizeRelayIssuer(issuer),
      iat: nowSeconds,
      exp: nowSeconds + config.accessTokenTtlSeconds,
      jti: randomToken(16),
    } satisfies UserAccessTokenClaims);

    const refreshToken = randomToken(32);
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + config.refreshTokenTtlSeconds * 1000).toISOString();
    db.createSession({
      id: `ses_${NodeCrypto.randomUUID()}`,
      userId: user.id,
      refreshTokenHash: sha256Hex(refreshToken),
      deviceLabel: deviceLabel?.trim() || null,
      expiresAt,
      revokedAt: null,
      createdAt: nowIso,
    });

    return {
      user: toPublicUser(user),
      accessToken,
      refreshToken,
      expiresIn: config.accessTokenTtlSeconds,
    };
  };

  const authenticateUserBearer = (
    req: NodeHttp.IncomingMessage,
    queryToken?: string | null,
  ):
    | { readonly ok: true; readonly user: StoredUser }
    | { readonly ok: false; readonly reason: "missing_bearer" | "invalid_bearer" } => {
    const token = parseBearerToken(req) ?? queryToken ?? null;
    if (!token) {
      return { ok: false, reason: "missing_bearer" };
    }
    const claims = verifyEdDsaJwt<UserAccessTokenClaims>(keyPair.publicKey, token, USER_JWT_TYP);
    if (!claims?.sub) {
      return { ok: false, reason: "invalid_bearer" };
    }
    const user = db.findUserById(claims.sub);
    if (!user || user.disabled) {
      return { ok: false, reason: "invalid_bearer" };
    }
    return { ok: true, user };
  };

  const authenticateEnvironmentBearer = (
    req: NodeHttp.IncomingMessage,
    environmentId: string,
  ): StoredEnvironment | null => {
    const token = parseBearerToken(req);
    if (!token) return null;
    const env = db.findEnvironmentById(environmentId);
    if (!env) return null;
    if (!timingSafeEqualHex(sha256Hex(token), env.environmentCredentialHash)) {
      return null;
    }
    return env;
  };

  const authenticateDpopClient = (
    req: NodeHttp.IncomingMessage,
    pathname: string,
    requiredScope: string,
  ):
    | {
        readonly ok: true;
        readonly user: StoredUser;
        readonly thumbprint: string;
        readonly scopes: ReadonlyArray<string>;
      }
    | {
        readonly ok: false;
        readonly reason: "missing_bearer" | "invalid_bearer" | "invalid_dpop" | "not_authorized";
        readonly dpopFailureReason?: string;
      } => {
    // Allow direct user Bearer fallback when a non-secure-context browser cannot produce WebCrypto DPoP.
    const dpopToken = parseDpopAuthToken(req);
    if (!dpopToken) {
      const bearer = authenticateUserBearer(req);
      if (bearer.ok) {
        return {
          ok: true,
          user: bearer.user,
          thumbprint: "",
          scopes: [requiredScope],
        };
      }
      return { ok: false, reason: bearer.reason };
    }

    const claims = verifyEdDsaJwt<DpopAccessTokenClaims>(
      keyPair.publicKey,
      dpopToken,
      DPOP_JWT_TYP,
    );
    if (!claims?.sub || !claims.cnf?.jkt) {
      return { ok: false, reason: "invalid_bearer" };
    }

    const verified = verifyDpopAgainstRequest(req, config, pathname, {
      method: req.method ?? "POST",
      expectedThumbprint: claims.cnf.jkt,
      expectedAccessToken: dpopToken,
    });
    if (!verified.ok) {
      return {
        ok: false,
        reason: "invalid_dpop",
        dpopFailureReason: verified.code,
      };
    }

    const scopes = claims.scope.split(/\s+/u).filter(Boolean);
    if (!scopes.includes(requiredScope)) {
      return { ok: false, reason: "not_authorized" };
    }

    const user = db.findUserById(claims.sub);
    if (!user || user.disabled) {
      return { ok: false, reason: "invalid_bearer" };
    }

    return {
      ok: true,
      user,
      thumbprint: verified.thumbprint,
      scopes,
    };
  };

  /** The ordinary environment link: verifies the host's signed proof and spends its challenge. */
  const linkEnvironment = (input: {
    readonly userId: string;
    readonly proof: unknown;
    readonly notificationsEnabled: boolean;
    readonly liveActivitiesEnabled: boolean;
    readonly managedTunnelsEnabled: boolean;
    readonly baseUrl: string;
    readonly traceId: string;
  }): { readonly status: number; readonly body: unknown } => {
    const proofToken = typeof input.proof === "string" ? input.proof.trim() : "";
    if (!proofToken) {
      return {
        status: 400,
        body: {
          code: "environment_link_proof_invalid",
          reason: "invalid_signature_or_scope",
          traceId: input.traceId,
        },
      };
    }

    // Extract environmentPublicKey from unverified payload, then verify JWT signature with it.
    const parts = proofToken.split(".");
    if (parts.length !== 3 || !parts[1]) {
      return {
        status: 400,
        body: {
          code: "environment_link_proof_invalid",
          reason: "invalid_signature_or_scope",
          traceId: input.traceId,
        },
      };
    }
    let unverified: Partial<RelayEnvironmentLinkProofPayload>;
    try {
      unverified = JSON.parse(
        Buffer.from(parts[1], "base64url").toString("utf8"),
      ) as Partial<RelayEnvironmentLinkProofPayload>;
    } catch {
      return {
        status: 400,
        body: {
          code: "environment_link_proof_invalid",
          reason: "invalid_signature_or_scope",
          traceId: input.traceId,
        },
      };
    }

    if (!unverified.environmentPublicKey || !unverified.environmentId || !unverified.challenge) {
      return {
        status: 400,
        body: {
          code: "environment_link_proof_invalid",
          reason: "invalid_signature_or_scope",
          traceId: input.traceId,
        },
      };
    }

    const verified = verifyEdDsaJwtWithPem<RelayEnvironmentLinkProofPayload>(
      unverified.environmentPublicKey,
      proofToken,
      RELAY_LINK_PROOF_TYP,
    );
    if (!verified) {
      return {
        status: 400,
        body: {
          code: "environment_link_proof_invalid",
          reason: "invalid_signature_or_scope",
          traceId: input.traceId,
        },
      };
    }

    if (verified.descriptor?.environmentId !== verified.environmentId) {
      return {
        status: 400,
        body: {
          code: "environment_link_proof_invalid",
          reason: "descriptor_mismatch",
          traceId: input.traceId,
        },
      };
    }

    const nowIso = new Date().toISOString();
    const consumed = db.consumeLinkChallenge(verified.challenge, input.userId, nowIso);
    if (!consumed) {
      return {
        status: 400,
        body: {
          code: "environment_link_proof_invalid",
          reason: "challenge_invalid",
          traceId: input.traceId,
        },
      };
    }

    // Anti-hijack: refuse to relink an active environment under a different key until unlinked.
    const existing = db.findEnvironmentById(verified.environmentId);
    if (existing && existing.environmentPublicKey.trim() !== verified.environmentPublicKey.trim()) {
      return {
        status: 400,
        body: {
          code: "environment_link_proof_invalid",
          reason: "environment_key_mismatch",
          traceId: input.traceId,
        },
      };
    }

    const tunnelToken = randomToken(32);
    const environmentCredential = randomToken(32);
    const useManagedTunnel = input.managedTunnelsEnabled;
    const endpoint = useManagedTunnel
      ? makeEnvironmentEndpoint(input.baseUrl, verified.environmentId)
      : {
          httpBaseUrl: verified.endpoint.httpBaseUrl,
          wsBaseUrl: verified.endpoint.wsBaseUrl,
          providerKind: "manual" as const,
        };

    const relayIssuer = normalizeRelayIssuer(verified.aud || input.baseUrl);
    db.upsertEnvironment({
      environmentId: verified.environmentId,
      userId: input.userId,
      label: verified.descriptor.label || verified.environmentId,
      environmentPublicKey: verified.environmentPublicKey.trim(),
      providerKind: endpoint.providerKind,
      httpBaseUrl: endpoint.httpBaseUrl,
      wsBaseUrl: endpoint.wsBaseUrl,
      relayIssuer,
      tunnelTokenHash: sha256Hex(tunnelToken),
      environmentCredentialHash: sha256Hex(environmentCredential),
      notificationsEnabled: input.notificationsEnabled,
      liveActivitiesEnabled: input.liveActivitiesEnabled,
      holdWebhooksWhileOffline: false,
      linkedAt: nowIso,
      lastSeenAt: existing?.lastSeenAt ?? null,
    });

    presenceHub.publish(input.userId, {
      type: "environment_linked",
      environmentId: verified.environmentId,
      timestamp: nowIso,
    });

    return {
      status: 200,
      body: {
        ok: true,
        cloudUserId: input.userId,
        environmentId: verified.environmentId,
        endpoint,
        endpointRuntime: useManagedTunnel
          ? {
              providerKind: "t3_relay" as const,
              connectorToken: tunnelToken,
              tunnelId: verified.environmentId,
              tunnelName: verified.descriptor.label || verified.environmentId,
            }
          : null,
        relayIssuer,
        environmentCredential,
        cloudMintPublicKey: keyPair.publicKeyPem,
      },
    };
  };

  const hostRequests = createHostRequestService({ db, linkEnvironment });
  // Per client IP before proof verification or writes, bounding public request creation.
  const hostRequestCreateLimiter = new SlidingWindowRateLimiter({
    maxAttempts: 20,
    windowMs: 60 * 1000,
  });

  /** Hosts a host-request proof may name as its audience: this relay as configured or as reached. */
  const hostRequestAudienceHosts = (req: NodeHttp.IncomingMessage): ReadonlyArray<string> =>
    [resolveIncomingRequestBaseUrl(req, config), config.publicUrl]
      .flatMap((value) => {
        if (!value) return [];
        try {
          return [new URL(value).host.toLowerCase()];
        } catch {
          return [];
        }
      })
      .filter((host, index, hosts) => hosts.indexOf(host) === index);

  const sendHostRequestResult = <A>(
    res: NodeHttp.ServerResponse,
    result: HostRequestResult<A>,
  ): void => {
    if (result.ok) {
      sendJson(res, 200, result.value, config.corsOrigin);
    } else {
      sendJson(res, result.status, result.body, config.corsOrigin);
    }
  };

  const handleRequest = async (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) => {
    const traceId = makeTraceId();
    const baseUrl = resolveRequestBaseUrl(req, config);
    const reqUrl = new URL(req.url ?? "/", baseUrl);
    const pathname = reqUrl.pathname;
    const method = (req.method ?? "GET").toUpperCase();

    // Reverse-tunnel HTTP proxy route: /e/:environmentId/*
    const proxyTarget = extractProxyTarget(pathname);
    if (proxyTarget) {
      if (method === "OPTIONS") {
        setCorsHeaders(res, config.corsOrigin, req);
        res.writeHead(204);
        res.end();
        return;
      }
      const parsedBase = new URL(baseUrl);
      const basePathPrefix = parsedBase.pathname.replace(/\/+$/u, "");
      const forwardedPrefix = `${basePathPrefix}/e/${encodeURIComponent(proxyTarget.environmentId)}`;
      const innerPathWithQuery = `${proxyTarget.innerPath}${reqUrl.search}`;
      tunnelHub.proxyHttpRequest(
        proxyTarget.environmentId,
        innerPathWithQuery,
        req,
        res,
        config.corsOrigin,
        {
          proto: parsedBase.protocol.replace(/:$/u, ""),
          host: forwardedHostWithPort(parsedBase),
          prefix: forwardedPrefix,
        },
      );
      return;
    }

    setCorsHeaders(res, config.corsOrigin, req);
    if (method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (method === "GET" && (pathname === "/" || pathname === "/admin" || pathname === "/admin/")) {
      const html = renderAdminUiHtml();
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-frame-options": "DENY",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      });
      res.end(html);
      return;
    }

    // Health & discovery metadata
    if (method === "GET" && (pathname === "/health" || pathname === "/healthz")) {
      sendJson(res, 200, { ok: true, service: "relay" }, config.corsOrigin);
      return;
    }

    if (method === "GET" && pathname === "/v1/auth/info") {
      sendJson(
        res,
        200,
        {
          service: "t4-relay",
          version: config.version,
          registrationMode: getEffectiveRegistrationMode(),
          providerKind: "t3_relay",
          hasUsers: db.countUsers() > 0,
        },
        config.corsOrigin,
      );
      return;
    }

    if (method === "GET" && pathname === "/.well-known/oauth-authorization-server") {
      sendJson(
        res,
        200,
        {
          issuer: baseUrl,
          token_endpoint: `${baseUrl}/v1/client/dpop-token`,
          grant_types_supported: [RelayDpopTokenExchangeGrantType],
          token_endpoint_auth_methods_supported: ["none"],
          dpop_signing_alg_values_supported: ["ES256"],
          scopes_supported: [
            RelayEnvironmentConnectScope,
            RelayEnvironmentStatusScope,
            RelayMobileRegistrationScope,
          ],
        },
        config.corsOrigin,
      );
      return;
    }

    if (method === "GET" && pathname === "/.well-known/oauth-protected-resource") {
      sendJson(
        res,
        200,
        {
          resource: baseUrl,
          authorization_servers: [baseUrl],
          scopes_supported: [
            RelayEnvironmentConnectScope,
            RelayEnvironmentStatusScope,
            RelayMobileRegistrationScope,
          ],
          dpop_bound_access_tokens_required: true,
          dpop_signing_alg_values_supported: ["ES256"],
        },
        config.corsOrigin,
      );
      return;
    }

    if (method === "POST" && pathname === "/v1/auth/login") {
      const body = await readJsonBody<{
        username?: string;
        password?: string;
        deviceLabel?: string;
      }>(req);
      const username = body?.username?.trim() ?? "";
      const password = body?.password ?? "";
      if (!username || !password) {
        sendJson(
          res,
          400,
          { code: "invalid_request", message: "Username and password are required.", traceId },
          config.corsOrigin,
        );
        return;
      }
      const rateKey = `${getRequestIp(req)}:${username.toLowerCase()}`;
      const rate = loginLimiter.check(rateKey);
      if (!rate.allowed) {
        sendJson(
          res,
          429,
          {
            code: "rate_limited",
            message: `Too many failed sign-in attempts. Try again in ${rate.retryAfterSeconds}s.`,
            traceId,
          },
          config.corsOrigin,
          { "retry-after": String(rate.retryAfterSeconds) },
        );
        return;
      }

      const user = db.findUserByUsername(username);
      if (!user || user.disabled || !verifyPassword(password, user.passwordHash)) {
        loginLimiter.recordFailure(rateKey);
        sendJson(
          res,
          401,
          { code: "invalid_credentials", message: "Invalid username or password.", traceId },
          config.corsOrigin,
        );
        return;
      }

      loginLimiter.reset(rateKey);
      sendJson(res, 200, issueUserTokens(user, baseUrl, body?.deviceLabel), config.corsOrigin);
      return;
    }

    if (method === "POST" && pathname === "/v1/auth/register") {
      if (getEffectiveRegistrationMode() !== "open") {
        sendJson(
          res,
          403,
          {
            code: "registration_closed",
            message: "Public registration is disabled on this relay server.",
            traceId,
          },
          config.corsOrigin,
        );
        return;
      }
      const body = await readJsonBody<{
        username?: string;
        password?: string;
        deviceLabel?: string;
      }>(req);
      const username = body?.username?.trim() ?? "";
      const password = body?.password ?? "";
      if (username.length < 2 || username.length > 64) {
        sendJson(
          res,
          400,
          {
            code: "invalid_username",
            message: "Username must be between 2 and 64 characters.",
            traceId,
          },
          config.corsOrigin,
        );
        return;
      }
      if (password.length < 6) {
        sendJson(
          res,
          400,
          { code: "weak_password", message: "Password must be at least 6 characters.", traceId },
          config.corsOrigin,
        );
        return;
      }
      if (db.findUserByUsername(username)) {
        sendJson(
          res,
          409,
          { code: "username_taken", message: "That username is already registered.", traceId },
          config.corsOrigin,
        );
        return;
      }
      const role: SelfHostedRelayRole = db.countUsers() === 0 ? "admin" : "user";
      const created = db.createUser({
        id: `usr_${NodeCrypto.randomUUID()}`,
        username,
        passwordHash: hashPassword(password),
        role,
        createdAt: new Date().toISOString(),
      });
      sendJson(res, 201, issueUserTokens(created, baseUrl, body?.deviceLabel), config.corsOrigin);
      return;
    }

    if (method === "POST" && pathname === "/v1/auth/refresh") {
      const body = await readJsonBody<{ refreshToken?: string }>(req);
      const rawRefresh = body?.refreshToken?.trim() ?? "";
      if (!rawRefresh) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: "missing_bearer", traceId },
          config.corsOrigin,
        );
        return;
      }
      const session = db.findSessionByTokenHash(sha256Hex(rawRefresh));
      const nowIso = new Date().toISOString();
      if (!session || session.revokedAt !== null || session.expiresAt <= nowIso) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: "invalid_bearer", traceId },
          config.corsOrigin,
        );
        return;
      }
      const user = db.findUserById(session.userId);
      if (!user || user.disabled) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: "invalid_bearer", traceId },
          config.corsOrigin,
        );
        return;
      }
      db.revokeSession(session.id, nowIso);
      sendJson(
        res,
        200,
        issueUserTokens(user, baseUrl, session.deviceLabel ?? undefined),
        config.corsOrigin,
      );
      return;
    }

    if (method === "POST" && pathname === "/v1/auth/logout") {
      const body = await readJsonBody<{ refreshToken?: string }>(req);
      const rawRefresh = body?.refreshToken?.trim();
      if (rawRefresh) {
        const session = db.findSessionByTokenHash(sha256Hex(rawRefresh));
        if (session) {
          db.revokeSession(session.id, new Date().toISOString());
        }
      }
      sendJson(res, 200, { ok: true }, config.corsOrigin);
      return;
    }

    if (method === "GET" && pathname === "/v1/auth/me") {
      const auth = authenticateUserBearer(req);
      if (!auth.ok) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      sendJson(res, 200, { user: toPublicUser(auth.user) }, config.corsOrigin);
      return;
    }

    if (method === "POST" && pathname === "/v1/auth/password") {
      const auth = authenticateUserBearer(req);
      if (!auth.ok) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      const body = await readJsonBody<{ currentPassword?: string; newPassword?: string }>(req);
      if (!body?.currentPassword || !body?.newPassword || body.newPassword.length < 6) {
        sendJson(
          res,
          400,
          {
            code: "invalid_request",
            message: "Current password and a new password (min 6 chars) are required.",
            traceId,
          },
          config.corsOrigin,
        );
        return;
      }
      if (!verifyPassword(body.currentPassword, auth.user.passwordHash)) {
        sendJson(
          res,
          401,
          { code: "invalid_credentials", message: "Current password is incorrect.", traceId },
          config.corsOrigin,
        );
        return;
      }
      db.updateUserPassword(auth.user.id, hashPassword(body.newPassword));
      db.revokeSessionsForUser(auth.user.id, new Date().toISOString());
      sendJson(res, 200, { ok: true }, config.corsOrigin);
      return;
    }

    if (pathname === "/v1/admin/users" && (method === "GET" || method === "POST")) {
      const auth = authenticateUserBearer(req);
      if (!auth.ok) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      if (auth.user.role !== "admin") {
        sendJson(
          res,
          403,
          { code: "forbidden", message: "Administrator privileges are required.", traceId },
          config.corsOrigin,
        );
        return;
      }
      if (method === "GET") {
        sendJson(res, 200, { users: db.listUsers() }, config.corsOrigin);
        return;
      }
      const body = await readJsonBody<{
        username?: string;
        password?: string;
        role?: SelfHostedRelayRole;
      }>(req);
      const username = body?.username?.trim() ?? "";
      const password = body?.password ?? "";
      if (username.length < 2 || password.length < 6) {
        sendJson(
          res,
          400,
          {
            code: "invalid_request",
            message: "Username (min 2 chars) and password (min 6 chars) are required.",
            traceId,
          },
          config.corsOrigin,
        );
        return;
      }
      if (db.findUserByUsername(username)) {
        sendJson(
          res,
          409,
          { code: "username_taken", message: "Username already exists.", traceId },
          config.corsOrigin,
        );
        return;
      }
      const created = db.createUser({
        id: `usr_${NodeCrypto.randomUUID()}`,
        username,
        passwordHash: hashPassword(password),
        role: body?.role === "admin" ? "admin" : "user",
        createdAt: new Date().toISOString(),
      });
      sendJson(res, 201, { user: toPublicUser(created) }, config.corsOrigin);
      return;
    }

    const adminDeleteMatch =
      method === "DELETE" ? /^\/v1\/admin\/users\/([^/]+)$/u.exec(pathname) : null;
    if (adminDeleteMatch?.[1]) {
      const auth = authenticateUserBearer(req);
      if (!auth.ok) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      if (auth.user.role !== "admin") {
        sendJson(
          res,
          403,
          { code: "forbidden", message: "Administrator privileges are required.", traceId },
          config.corsOrigin,
        );
        return;
      }
      const targetId = decodeURIComponent(adminDeleteMatch[1]);
      if (targetId === auth.user.id) {
        sendJson(
          res,
          400,
          {
            code: "cannot_delete_self",
            message: "You cannot delete your own active admin account.",
            traceId,
          },
          config.corsOrigin,
        );
        return;
      }
      for (const env of db.listEnvironmentsForUser(targetId)) {
        tunnelHub.disconnect(env.environmentId, "Account deleted");
      }
      db.deleteUser(targetId);
      sendJson(res, 200, { ok: true }, config.corsOrigin);
      return;
    }

    const requireAdmin = (): StoredUser | null => {
      const auth = authenticateUserBearer(req);
      if (!auth.ok) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return null;
      }
      if (auth.user.role !== "admin") {
        sendJson(
          res,
          403,
          { code: "forbidden", message: "Administrator privileges are required.", traceId },
          config.corsOrigin,
        );
        return null;
      }
      return auth.user;
    };

    const serializeConsoleEnvironment = (
      env: StoredEnvironment,
      connectedMap: ReadonlyMap<string, string>,
      usernameById?: ReadonlyMap<string, string>,
    ) => {
      const connectedAt = connectedMap.get(env.environmentId) ?? null;
      return {
        environmentId: env.environmentId,
        userId: env.userId,
        ...(usernameById ? { username: usernameById.get(env.userId) ?? env.userId } : {}),
        label: env.label,
        endpoint: makeEnvironmentEndpoint(baseUrl, env.environmentId),
        online: connectedAt !== null,
        connectedAt,
        linkedAt: env.linkedAt,
        lastSeenAt: env.lastSeenAt,
      };
    };

    if (method === "GET" && pathname === "/v1/auth/environments") {
      const auth = authenticateUserBearer(req);
      if (!auth.ok) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      const connectedMap = new Map(
        tunnelHub.listConnectedSessions().map((s) => [s.environmentId, s.connectedAt]),
      );
      const environments = db
        .listEnvironmentsForUser(auth.user.id)
        .map((env) => serializeConsoleEnvironment(env, connectedMap));
      sendJson(res, 200, { environments }, config.corsOrigin);
      return;
    }

    if (method === "GET" && pathname === "/v1/auth/sessions") {
      const auth = authenticateUserBearer(req);
      if (!auth.ok) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      const sessions = db
        .listActiveSessionsForUser(auth.user.id, new Date().toISOString())
        .map((s) => ({
          id: s.id,
          userId: s.userId,
          deviceLabel: s.deviceLabel,
          createdAt: s.createdAt,
          expiresAt: s.expiresAt,
        }));
      sendJson(res, 200, { sessions }, config.corsOrigin);
      return;
    }

    const userSessionDeleteMatch =
      method === "DELETE" ? /^\/v1\/auth\/sessions\/([^/]+)$/u.exec(pathname) : null;
    if (userSessionDeleteMatch?.[1]) {
      const auth = authenticateUserBearer(req);
      if (!auth.ok) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      const sessionId = decodeURIComponent(userSessionDeleteMatch[1]);
      const session = db.findSessionById(sessionId);
      if (!session || session.userId !== auth.user.id) {
        sendJson(
          res,
          404,
          { code: "session_not_found", message: "Session not found.", traceId },
          config.corsOrigin,
        );
        return;
      }
      db.revokeSession(sessionId, new Date().toISOString());
      sendJson(res, 200, { ok: true }, config.corsOrigin);
      return;
    }

    if (method === "GET" && pathname === "/v1/admin/overview") {
      const admin = requireAdmin();
      if (!admin) return;
      const users = db.listUsers();
      const environments = db.listAllEnvironments();
      const connected = tunnelHub.listConnectedSessions();
      const sessions = db.listActiveSessions(new Date().toISOString());
      sendJson(
        res,
        200,
        {
          service: "t4-relay",
          version: config.version,
          publicUrl: baseUrl,
          registrationMode: getEffectiveRegistrationMode(),
          uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
          nodeVersion: process.version,
          totalUsers: users.length,
          disabledUsers: users.filter((u) => u.disabled).length,
          totalEnvironments: environments.length,
          onlineTunnels: connected.length,
          activeSessions: sessions.length,
        },
        config.corsOrigin,
      );
      return;
    }

    if (method === "PATCH" && pathname === "/v1/admin/settings") {
      const admin = requireAdmin();
      if (!admin) return;
      const body = await readJsonBody<{ registrationMode?: string }>(req);
      if (body?.registrationMode !== "open" && body?.registrationMode !== "closed") {
        sendJson(
          res,
          400,
          {
            code: "invalid_request",
            message: "registrationMode must be 'open' or 'closed'.",
            traceId,
          },
          config.corsOrigin,
        );
        return;
      }
      db.setMeta("registration_mode", body.registrationMode);
      sendJson(
        res,
        200,
        { ok: true, registrationMode: getEffectiveRegistrationMode() },
        config.corsOrigin,
      );
      return;
    }

    const adminPatchUserMatch =
      method === "PATCH" ? /^\/v1\/admin\/users\/([^/]+)$/u.exec(pathname) : null;
    if (adminPatchUserMatch?.[1]) {
      const admin = requireAdmin();
      if (!admin) return;
      const targetId = decodeURIComponent(adminPatchUserMatch[1]);
      const target = db.findUserById(targetId);
      if (!target) {
        sendJson(
          res,
          404,
          { code: "user_not_found", message: "User not found.", traceId },
          config.corsOrigin,
        );
        return;
      }
      const body = await readJsonBody<{
        disabled?: boolean;
        role?: SelfHostedRelayRole;
        password?: string;
      }>(req);
      if (body?.password !== undefined && body.password.length < 6) {
        sendJson(
          res,
          400,
          { code: "weak_password", message: "Password must be at least 6 characters.", traceId },
          config.corsOrigin,
        );
        return;
      }
      if (targetId === admin.id && (body?.disabled === true || body?.role === "user")) {
        sendJson(
          res,
          400,
          {
            code: "cannot_modify_self",
            message: "You cannot disable or demote your own active admin account.",
            traceId,
          },
          config.corsOrigin,
        );
        return;
      }
      const nowIso = new Date().toISOString();
      if (typeof body?.disabled === "boolean") {
        db.setUserDisabled(targetId, body.disabled);
        if (body.disabled) {
          db.revokeSessionsForUser(targetId, nowIso);
          for (const env of db.listEnvironmentsForUser(targetId)) {
            tunnelHub.disconnect(env.environmentId, "Account disabled");
          }
        }
      }
      if (body?.role === "admin" || body?.role === "user") {
        db.updateUserRole(targetId, body.role);
      }
      if (typeof body?.password === "string" && body.password.length >= 6) {
        db.updateUserPassword(targetId, hashPassword(body.password));
        db.revokeSessionsForUser(targetId, nowIso);
      }
      const updated = db.findUserById(targetId);
      sendJson(
        res,
        200,
        { user: updated ? toPublicUser(updated) : toPublicUser(target) },
        config.corsOrigin,
      );
      return;
    }

    if (method === "GET" && pathname === "/v1/admin/environments") {
      const admin = requireAdmin();
      if (!admin) return;
      const connectedMap = new Map(
        tunnelHub.listConnectedSessions().map((s) => [s.environmentId, s.connectedAt]),
      );
      const usernameById = new Map(db.listUsers().map((u) => [u.id, u.username]));
      const environments = db
        .listAllEnvironments()
        .map((env) => serializeConsoleEnvironment(env, connectedMap, usernameById));
      sendJson(res, 200, { environments }, config.corsOrigin);
      return;
    }

    const adminEnvDisconnectMatch =
      method === "POST" ? /^\/v1\/admin\/environments\/([^/]+)\/disconnect$/u.exec(pathname) : null;
    if (adminEnvDisconnectMatch?.[1]) {
      const admin = requireAdmin();
      if (!admin) return;
      const environmentId = decodeURIComponent(adminEnvDisconnectMatch[1]);
      tunnelHub.disconnect(environmentId, "Disconnected by administrator");
      sendJson(res, 200, { ok: true }, config.corsOrigin);
      return;
    }

    const adminEnvDeleteMatch =
      method === "DELETE" ? /^\/v1\/admin\/environments\/([^/]+)$/u.exec(pathname) : null;
    if (adminEnvDeleteMatch?.[1]) {
      const admin = requireAdmin();
      if (!admin) return;
      const environmentId = decodeURIComponent(adminEnvDeleteMatch[1]);
      const existing = db.findEnvironmentById(environmentId);
      if (existing) {
        db.deleteEnvironmentById(environmentId);
        tunnelHub.disconnect(environmentId, "Deregistered by administrator");
        presenceHub.publish(existing.userId, {
          type: "environment_unlinked",
          environmentId: EnvironmentId.make(environmentId),
          timestamp: new Date().toISOString(),
        });
      }
      sendJson(res, 200, { ok: true }, config.corsOrigin);
      return;
    }

    if (method === "GET" && pathname === "/v1/admin/sessions") {
      const admin = requireAdmin();
      if (!admin) return;
      const usernameById = new Map(db.listUsers().map((u) => [u.id, u.username]));
      const sessions = db.listActiveSessions(new Date().toISOString()).map((s) => ({
        id: s.id,
        userId: s.userId,
        username: usernameById.get(s.userId) ?? s.userId,
        deviceLabel: s.deviceLabel,
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
      }));
      sendJson(res, 200, { sessions }, config.corsOrigin);
      return;
    }

    const adminSessionDeleteMatch =
      method === "DELETE" ? /^\/v1\/admin\/sessions\/([^/]+)$/u.exec(pathname) : null;
    if (adminSessionDeleteMatch?.[1]) {
      const admin = requireAdmin();
      if (!admin) return;
      const sessionId = decodeURIComponent(adminSessionDeleteMatch[1]);
      db.revokeSession(sessionId, new Date().toISOString());
      sendJson(res, 200, { ok: true }, config.corsOrigin);
      return;
    }

    if (method === "GET" && pathname === "/v1/events") {
      const auth = authenticateUserBearer(req, reqUrl.searchParams.get("token"));
      if (!auth.ok) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      setCorsHeaders(res, config.corsOrigin);
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      });
      res.write(": connected\n\n");
      presenceHub.subscribe(auth.user.id, res);
      return;
    }

    if (method === "GET" && pathname === "/v1/environments") {
      const auth = authenticateUserBearer(req);
      if (!auth.ok) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      const environments = db.listEnvironmentsForUser(auth.user.id).map((env) => ({
        environmentId: env.environmentId,
        label: env.label,
        endpoint:
          env.providerKind === "t3_relay"
            ? makeEnvironmentEndpoint(baseUrl, env.environmentId)
            : {
                httpBaseUrl: env.httpBaseUrl,
                wsBaseUrl: env.wsBaseUrl,
                providerKind: env.providerKind,
              },
        linkedAt: env.linkedAt,
      }));
      sendJson(res, 200, { environments }, config.corsOrigin);
      return;
    }

    if (
      method === "GET" &&
      (pathname === "/v1/client/devices" || pathname === "/v2/client/devices")
    ) {
      const auth = authenticateUserBearer(req);
      if (!auth.ok) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      const isV1 = pathname === "/v1/client/devices";
      const devices: Array<RelayClientDeviceRecord> = db
        .listMobileDevicesByUser(auth.user.id)
        .filter((device) => !isV1 || (device.platform === "ios" && device.iosMajorVersion !== null))
        .map((device) => ({
          deviceId: device.deviceId,
          label: device.label,
          platform: device.platform,
          iosMajorVersion: device.iosMajorVersion,
          androidApiLevel: device.androidApiLevel,
          appVersion: device.appVersion,
          notifications: {
            enabled: device.preferences.notificationsEnabled,
            notifyOnApproval: device.preferences.notifyOnApproval,
            notifyOnInput: device.preferences.notifyOnInput,
            notifyOnCompletion: device.preferences.notifyOnCompletion,
            notifyOnFailure: device.preferences.notifyOnFailure,
          },
          liveActivities: {
            enabled: device.preferences.liveActivitiesEnabled,
          },
          updatedAt: device.updatedAt,
        }));
      sendJson(res, 200, { devices }, config.corsOrigin);
      return;
    }

    if (method === "POST" && pathname === "/v1/mobile/devices") {
      const auth = authenticateDpopClient(req, pathname, RelayMobileRegistrationScope);
      if (!auth.ok) {
        sendJson(
          res,
          auth.reason === "not_authorized" ? 403 : 401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      const body = await readJsonBody<Partial<RelayDeviceRegistrationRequest>>(req);
      const deviceId = typeof body?.deviceId === "string" ? body.deviceId.trim() : "";
      const label = typeof body?.label === "string" ? body.label.trim() : "";
      const platform =
        body?.platform === "ios" || body?.platform === "android" ? body.platform : null;
      if (!deviceId || !label || !platform || !body?.preferences) {
        sendJson(
          res,
          400,
          {
            code: "invalid_request",
            message: "Invalid mobile device registration payload.",
            traceId,
          },
          config.corsOrigin,
        );
        return;
      }
      const nowMs = Date.now();
      const stored = db.upsertMobileDevice({
        userId: auth.user.id,
        deviceId,
        label,
        platform,
        iosMajorVersion: typeof body.iosMajorVersion === "number" ? body.iosMajorVersion : null,
        androidApiLevel: typeof body.androidApiLevel === "number" ? body.androidApiLevel : null,
        appVersion: typeof body.appVersion === "string" ? body.appVersion.trim() || null : null,
        bundleId: typeof body.bundleId === "string" ? body.bundleId.trim() || null : null,
        apsEnvironment:
          body.apsEnvironment === "sandbox" || body.apsEnvironment === "production"
            ? body.apsEnvironment
            : null,
        pushToken: typeof body.pushToken === "string" ? body.pushToken.trim() || null : null,
        pushToStartToken:
          typeof body.pushToStartToken === "string" ? body.pushToStartToken.trim() || null : null,
        preferences: {
          liveActivitiesEnabled: Boolean(body.preferences.liveActivitiesEnabled),
          notificationsEnabled: Boolean(body.preferences.notificationsEnabled),
          notifyOnApproval: Boolean(body.preferences.notifyOnApproval),
          notifyOnInput: Boolean(body.preferences.notifyOnInput),
          notifyOnCompletion: Boolean(body.preferences.notifyOnCompletion),
          notifyOnFailure: Boolean(body.preferences.notifyOnFailure),
        },
        nowIso: new Date(nowMs).toISOString(),
      });
      if (platform === "android") {
        const aggregate = readUserAgentActivityAggregate(db, auth.user.id, nowMs);
        if (aggregate !== null) {
          void deliverAgentActivityToDevice({
            db,
            pushHub: mobilePushHub,
            fcmSender,
            device: stored,
            aggregate,
            publishedState: null,
            replay: true,
            nowMs,
          }).catch(() => {});
        }
      }
      sendJson(res, 200, { ok: true }, config.corsOrigin);
      return;
    }

    const mobileDeviceDeleteMatch =
      method === "DELETE" ? /^\/v1\/mobile\/devices\/([^/]+)$/u.exec(pathname) : null;
    if (mobileDeviceDeleteMatch?.[1]) {
      const auth = authenticateDpopClient(req, pathname, RelayMobileRegistrationScope);
      if (!auth.ok) {
        sendJson(
          res,
          auth.reason === "not_authorized" ? 403 : 401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      const deviceId = decodeURIComponent(mobileDeviceDeleteMatch[1]);
      db.deleteMobileDevice(auth.user.id, deviceId);
      sendJson(res, 200, { ok: true }, config.corsOrigin);
      return;
    }

    if (method === "POST" && pathname === "/v1/mobile/live-activities") {
      const auth = authenticateDpopClient(req, pathname, RelayMobileRegistrationScope);
      if (!auth.ok) {
        sendJson(
          res,
          auth.reason === "not_authorized" ? 403 : 401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      sendJson(res, 200, { ok: true }, config.corsOrigin);
      return;
    }

    if (method === "GET" && pathname === "/v1/mobile/agent-activity") {
      const auth = authenticateDpopClient(req, pathname, RelayMobileRegistrationScope);
      if (!auth.ok) {
        sendJson(
          res,
          auth.reason === "not_authorized" ? 403 : 401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      const aggregate = readUserAgentActivityAggregate(db, auth.user.id);
      sendJson(res, 200, { aggregate }, config.corsOrigin);
      return;
    }

    // T4 Connect host requests: host side, authenticated by proofs signed with the host's own key.
    if (method === "POST" && pathname === "/v1/host-requests") {
      const rateKey = getRequestIp(req);
      const rate = hostRequestCreateLimiter.check(rateKey);
      if (!rate.allowed) {
        sendJson(
          res,
          429,
          {
            _tag: "RelayHostRequestRateLimitedError",
            code: "host_request_rate_limited",
            traceId,
          },
          config.corsOrigin,
          { "retry-after": String(rate.retryAfterSeconds) },
        );
        return;
      }
      hostRequestCreateLimiter.recordFailure(rateKey);
      const body = await readJsonBody<{ proof?: unknown }>(req);
      sendHostRequestResult(
        res,
        hostRequests.create({
          proof: body?.proof,
          audienceHosts: hostRequestAudienceHosts(req),
          traceId,
        }),
      );
      return;
    }

    const hostActionMatch =
      method === "POST"
        ? /^\/v1\/host-requests\/([^/]+)\/(poll|cancel|link)$/u.exec(pathname)
        : null;
    if (hostActionMatch?.[1] && hostActionMatch[2]) {
      const requestId = decodeURIComponent(hostActionMatch[1]);
      const body = await readJsonBody<{ proof?: unknown }>(req);
      const action = hostActionMatch[2];
      if (action === "link") {
        const result = hostRequests.link({ requestId, proof: body?.proof, baseUrl, traceId });
        if (result.ok) {
          sendJson(res, result.value.status, result.value.body, config.corsOrigin);
        } else {
          sendJson(res, result.status, result.body, config.corsOrigin);
        }
        return;
      }
      const input = {
        requestId,
        proof: body?.proof,
        audienceHosts: hostRequestAudienceHosts(req),
        traceId,
      };
      sendHostRequestResult(
        res,
        action === "poll" ? hostRequests.poll(input) : hostRequests.cancel(input),
      );
      return;
    }

    // T4 Connect host requests: account side, for a signed-in device.
    if (method === "GET" && pathname === "/v1/client/host-requests") {
      const auth = authenticateUserBearer(req);
      if (!auth.ok) {
        sendJson(
          res,
          401,
          { _tag: "RelayAuthInvalidError", code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      sendJson(res, 200, { requests: hostRequests.list(auth.user) }, config.corsOrigin);
      return;
    }

    const clientHostActionMatch =
      method === "POST"
        ? /^\/v1\/client\/host-requests\/([^/]+)\/(approve|reject)$/u.exec(pathname)
        : null;
    if (clientHostActionMatch?.[1] && clientHostActionMatch[2]) {
      const auth = authenticateUserBearer(req);
      if (!auth.ok) {
        sendJson(
          res,
          401,
          { _tag: "RelayAuthInvalidError", code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      const requestId = decodeURIComponent(clientHostActionMatch[1]);
      if (clientHostActionMatch[2] === "approve") {
        const body = await readJsonBody<{ hostKeyThumbprint?: unknown }>(req);
        sendHostRequestResult(
          res,
          hostRequests.approve({
            user: auth.user,
            requestId,
            hostKeyThumbprint: body?.hostKeyThumbprint,
            traceId,
          }),
        );
      } else {
        sendHostRequestResult(res, hostRequests.reject({ user: auth.user, requestId, traceId }));
      }
      return;
    }

    if (method === "GET" && pathname === "/v1/client/t3chat-link") {
      const auth = authenticateUserBearer(req);
      if (!auth.ok) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      sendJson(
        res,
        200,
        { available: false, link: null, maxTunnelsOverride: 1000 },
        config.corsOrigin,
      );
      return;
    }

    if (method === "POST" && pathname === "/v1/client/environment-link-challenges") {
      const auth = authenticateUserBearer(req);
      if (!auth.ok) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      const body = await readJsonBody<{
        notificationsEnabled?: boolean;
        liveActivitiesEnabled?: boolean;
        managedTunnelsEnabled?: boolean;
      }>(req);
      const challenge = randomToken(24);
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
      db.createLinkChallenge({
        challenge,
        userId: auth.user.id,
        notificationsEnabled: Boolean(body?.notificationsEnabled),
        liveActivitiesEnabled: Boolean(body?.liveActivitiesEnabled),
        managedTunnelsEnabled: body?.managedTunnelsEnabled !== false,
        expiresAt,
        usedAt: null,
      });
      sendJson(res, 200, { challenge, expiresAt }, config.corsOrigin);
      return;
    }

    if (method === "POST" && pathname === "/v1/client/environment-links") {
      const auth = authenticateUserBearer(req);
      if (!auth.ok) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      const body = await readJsonBody<{
        proof?: string;
        notificationsEnabled?: boolean;
        liveActivitiesEnabled?: boolean;
        managedTunnelsEnabled?: boolean;
      }>(req);
      const outcome = linkEnvironment({
        userId: auth.user.id,
        proof: body?.proof,
        notificationsEnabled: Boolean(body?.notificationsEnabled),
        liveActivitiesEnabled: Boolean(body?.liveActivitiesEnabled),
        managedTunnelsEnabled: body?.managedTunnelsEnabled !== false,
        baseUrl,
        traceId,
      });
      sendJson(res, outcome.status, outcome.body, config.corsOrigin);
      return;
    }

    const unlinkMatch =
      method === "DELETE" ? /^\/v1\/client\/environment-links\/([^/]+)$/u.exec(pathname) : null;
    if (unlinkMatch?.[1]) {
      const auth = authenticateUserBearer(req);
      if (!auth.ok) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      const environmentId = decodeURIComponent(unlinkMatch[1]);
      db.deleteEnvironment(environmentId, auth.user.id);
      tunnelHub.disconnect(environmentId, "Environment unlinked");
      presenceHub.publish(auth.user.id, {
        type: "environment_unlinked",
        environmentId: EnvironmentId.make(environmentId),
        timestamp: new Date().toISOString(),
      });
      sendJson(res, 200, { ok: true }, config.corsOrigin);
      return;
    }

    const releaseTunnelMatch =
      method === "DELETE"
        ? /^\/v1\/client\/environment-links\/([^/]+)\/tunnel$/u.exec(pathname)
        : null;
    if (releaseTunnelMatch?.[1]) {
      const auth = authenticateUserBearer(req);
      if (!auth.ok) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: auth.reason, traceId },
          config.corsOrigin,
        );
        return;
      }
      const environmentId = decodeURIComponent(releaseTunnelMatch[1]);
      const env = db.findEnvironmentById(environmentId);
      if (env && env.userId === auth.user.id) {
        tunnelHub.disconnect(environmentId, "Tunnel released");
      }
      sendJson(res, 200, { ok: true }, config.corsOrigin);
      return;
    }

    if (method === "POST" && pathname === "/v1/client/dpop-token") {
      const rawBody = await readBodyBuffer(req);
      const params = new URLSearchParams(rawBody.toString("utf8"));
      const grantType = params.get("grant_type");
      const subjectToken = params.get("subject_token")?.trim();
      const subjectTokenType = params.get("subject_token_type");
      const requestedTokenType = params.get("requested_token_type");
      const scope = params.get("scope")?.trim() ?? "";
      const clientId = params.get("client_id")?.trim() ?? "t3-web";

      if (
        grantType !== RelayDpopTokenExchangeGrantType ||
        subjectTokenType !== RelayJwtSubjectTokenType ||
        requestedTokenType !== RelayAccessTokenType ||
        !subjectToken
      ) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: "invalid_bearer", traceId },
          config.corsOrigin,
        );
        return;
      }

      const claims = verifyEdDsaJwt<UserAccessTokenClaims>(
        keyPair.publicKey,
        subjectToken,
        USER_JWT_TYP,
      );
      if (!claims?.sub) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: "invalid_bearer", traceId },
          config.corsOrigin,
        );
        return;
      }
      const user = db.findUserById(claims.sub);
      if (!user || user.disabled) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: "invalid_bearer", traceId },
          config.corsOrigin,
        );
        return;
      }

      const dpopVerified = verifyDpopAgainstRequest(req, config, pathname, {
        method: "POST",
      });
      if (!dpopVerified.ok) {
        sendJson(
          res,
          401,
          {
            code: "auth_invalid",
            reason: "invalid_dpop",
            dpopFailureReason: dpopVerified.code,
            traceId,
          },
          config.corsOrigin,
        );
        return;
      }

      const requestedScopes = scope.split(/\s+/u).filter((item) => ALLOWED_DPOP_SCOPES.has(item));
      if (requestedScopes.length === 0) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: "not_authorized", traceId },
          config.corsOrigin,
        );
        return;
      }

      const nowSeconds = Math.floor(Date.now() / 1000);
      const grantedScope = requestedScopes.join(" ");
      const accessToken = signEdDsaJwt(keyPair.privateKey, DPOP_JWT_TYP, {
        sub: user.id,
        iss: normalizeRelayIssuer(baseUrl),
        aud: normalizeRelayIssuer(baseUrl),
        scope: grantedScope,
        client_id: clientId,
        cnf: { jkt: dpopVerified.thumbprint },
        iat: nowSeconds,
        exp: nowSeconds + config.dpopTokenTtlSeconds,
        jti: randomToken(16),
      } satisfies DpopAccessTokenClaims);

      sendJson(
        res,
        200,
        {
          access_token: accessToken,
          issued_token_type: RelayAccessTokenType,
          token_type: "DPoP",
          expires_in: config.dpopTokenTtlSeconds,
          scope: grantedScope,
        },
        config.corsOrigin,
      );
      return;
    }

    const statusMatch =
      method === "POST" ? /^\/v1\/environments\/([^/]+)\/status$/u.exec(pathname) : null;
    if (statusMatch?.[1]) {
      const auth = authenticateDpopClient(req, pathname, RelayEnvironmentStatusScope);
      if (!auth.ok) {
        sendJson(
          res,
          401,
          {
            code: "auth_invalid",
            reason: auth.reason,
            ...(auth.dpopFailureReason ? { dpopFailureReason: auth.dpopFailureReason } : {}),
            traceId,
          },
          config.corsOrigin,
        );
        return;
      }

      const environmentId = decodeURIComponent(statusMatch[1]);
      const env = db.findEnvironmentById(environmentId);
      if (!env || env.userId !== auth.user.id) {
        sendJson(
          res,
          403,
          {
            code: "environment_connect_not_authorized",
            reason: "environment_link_not_found",
            traceId,
          },
          config.corsOrigin,
        );
        return;
      }

      const endpoint = makeEnvironmentEndpoint(baseUrl, env.environmentId);
      const checkedAt = new Date().toISOString();
      if (!tunnelHub.isConnected(env.environmentId)) {
        sendJson(
          res,
          200,
          {
            environmentId: env.environmentId,
            endpoint,
            status: "offline",
            checkedAt,
            endpointFailure: "tunnel_down",
            error: "Environment tunnel is not connected.",
            traceId,
          },
          config.corsOrigin,
        );
        return;
      }

      const nonce = randomToken(16);
      const nowSeconds = Math.floor(Date.now() / 1000);
      const proof = signEdDsaJwt(keyPair.privateKey, RELAY_HEALTH_REQUEST_TYP, {
        iss: env.relayIssuer,
        aud: `t3-env:${env.environmentId}`,
        sub: env.userId,
        jti: randomToken(16),
        iat: nowSeconds,
        exp: nowSeconds + 60,
        environmentId: env.environmentId,
        nonce,
        scope: ["environment:status"],
      });

      try {
        const forwarded = await tunnelHub.forwardInternalRequest(env.environmentId, {
          method: "POST",
          path: "/api/t3-connect/health",
          headers: [["content-type", "application/json"]],
          body: Buffer.from(JSON.stringify({ proof }), "utf8"),
          timeoutMs: 8_000,
        });
        if (forwarded.status !== 200) {
          sendJson(
            res,
            200,
            {
              environmentId: env.environmentId,
              endpoint,
              status: "offline",
              checkedAt,
              endpointFailure: "origin_unreachable",
              endpointStatus: forwarded.status,
              error: `Environment health check returned HTTP ${forwarded.status}.`,
              traceId,
            },
            config.corsOrigin,
          );
          return;
        }
        const parsed = JSON.parse(
          forwarded.body.toString("utf8"),
        ) as Partial<RelayEnvironmentHealthResponse>;
        const verifiedResp = parsed.proof
          ? verifyEdDsaJwtWithPem<RelayEnvironmentHealthResponseProofPayload>(
              env.environmentPublicKey,
              parsed.proof,
              RELAY_HEALTH_RESPONSE_TYP,
            )
          : null;
        if (
          !verifiedResp ||
          verifiedResp.environmentId !== env.environmentId ||
          verifiedResp.requestNonce !== nonce ||
          !parsed.descriptor
        ) {
          sendJson(
            res,
            200,
            {
              environmentId: env.environmentId,
              endpoint,
              status: "offline",
              checkedAt,
              endpointFailure: "invalid_response",
              error: "Environment returned an invalid health proof.",
              traceId,
            },
            config.corsOrigin,
          );
          return;
        }

        sendJson(
          res,
          200,
          {
            environmentId: env.environmentId,
            endpoint,
            status: "online",
            checkedAt: parsed.checkedAt ?? checkedAt,
            descriptor: parsed.descriptor,
            traceId,
          },
          config.corsOrigin,
        );
      } catch (error) {
        const failure = error instanceof TunnelForwardError ? error.code : ("unknown" as const);
        sendJson(
          res,
          200,
          {
            environmentId: env.environmentId,
            endpoint,
            status: "offline",
            checkedAt,
            endpointFailure: failure,
            error: error instanceof Error ? error.message : "Health check failed.",
            traceId,
          },
          config.corsOrigin,
        );
      }
      return;
    }

    const connectMatch =
      method === "POST" ? /^\/v1\/environments\/([^/]+)\/connect$/u.exec(pathname) : null;
    if (connectMatch?.[1]) {
      const auth = authenticateDpopClient(req, pathname, RelayEnvironmentConnectScope);
      if (!auth.ok) {
        sendJson(
          res,
          401,
          {
            code: "auth_invalid",
            reason: auth.reason,
            ...(auth.dpopFailureReason ? { dpopFailureReason: auth.dpopFailureReason } : {}),
            traceId,
          },
          config.corsOrigin,
        );
        return;
      }

      const environmentId = decodeURIComponent(connectMatch[1]);
      const env = db.findEnvironmentById(environmentId);
      if (!env || env.userId !== auth.user.id) {
        sendJson(
          res,
          403,
          {
            code: "environment_connect_not_authorized",
            reason: "environment_link_not_found",
            traceId,
          },
          config.corsOrigin,
        );
        return;
      }

      const body = await readJsonBody<{
        deviceId?: string;
        clientProofKeyThumbprint?: string;
        clientKeyThumbprint?: string;
      }>(req);
      const clientProofKeyThumbprint =
        auth.thumbprint || body?.clientProofKeyThumbprint || body?.clientKeyThumbprint || "";
      if (!clientProofKeyThumbprint) {
        sendJson(
          res,
          403,
          {
            code: "environment_connect_not_authorized",
            reason: "client_proof_key_thumbprint_missing",
            traceId,
          },
          config.corsOrigin,
        );
        return;
      }

      if (!tunnelHub.isConnected(env.environmentId)) {
        sendJson(
          res,
          502,
          {
            code: "environment_endpoint_unavailable",
            reason: "endpoint_request_failed",
            endpointFailure: "tunnel_down",
            traceId,
          },
          config.corsOrigin,
        );
        return;
      }

      const nonce = randomToken(16);
      const nowSeconds = Math.floor(Date.now() / 1000);
      const proof = signEdDsaJwt(keyPair.privateKey, RELAY_MINT_REQUEST_TYP, {
        iss: env.relayIssuer,
        aud: `t3-env:${env.environmentId}`,
        sub: env.userId,
        jti: randomToken(16),
        iat: nowSeconds,
        exp: nowSeconds + 60,
        environmentId: env.environmentId,
        clientProofKeyThumbprint,
        cnf: { jkt: clientProofKeyThumbprint },
        ...(body?.deviceId ? { deviceId: body.deviceId } : {}),
        nonce,
        scope: ["environment:connect"],
      });

      try {
        const forwarded = await tunnelHub.forwardInternalRequest(env.environmentId, {
          method: "POST",
          path: "/api/t3-connect/mint-credential",
          headers: [["content-type", "application/json"]],
          body: Buffer.from(JSON.stringify({ proof }), "utf8"),
          timeoutMs: 10_000,
        });
        if (forwarded.status !== 200) {
          sendJson(
            res,
            502,
            {
              code: "environment_endpoint_unavailable",
              reason: "endpoint_request_failed",
              endpointFailure: "origin_unreachable",
              endpointStatus: forwarded.status,
              traceId,
            },
            config.corsOrigin,
          );
          return;
        }
        const parsed = JSON.parse(
          forwarded.body.toString("utf8"),
        ) as Partial<RelayEnvironmentMintResponse>;
        const verifiedResp = parsed.proof
          ? verifyEdDsaJwtWithPem<RelayEnvironmentMintResponseProofPayload>(
              env.environmentPublicKey,
              parsed.proof,
              RELAY_MINT_RESPONSE_TYP,
            )
          : null;
        if (
          !verifiedResp ||
          !parsed.credential ||
          !parsed.expiresAt ||
          verifiedResp.environmentId !== env.environmentId ||
          verifiedResp.requestNonce !== nonce ||
          verifiedResp.clientProofKeyThumbprint !== clientProofKeyThumbprint ||
          verifiedResp.credential !== parsed.credential
        ) {
          sendJson(
            res,
            502,
            {
              code: "environment_endpoint_unavailable",
              reason: "endpoint_response_invalid",
              endpointFailure: "invalid_response",
              traceId,
            },
            config.corsOrigin,
          );
          return;
        }

        sendJson(
          res,
          200,
          {
            environmentId: env.environmentId,
            endpoint: makeEnvironmentEndpoint(baseUrl, env.environmentId),
            credential: parsed.credential,
            expiresAt: parsed.expiresAt,
          },
          config.corsOrigin,
        );
      } catch (error) {
        if (error instanceof TunnelForwardError && error.code === "timeout") {
          sendJson(
            res,
            504,
            { code: "environment_endpoint_timed_out", traceId },
            config.corsOrigin,
          );
          return;
        }
        sendJson(
          res,
          502,
          {
            code: "environment_endpoint_unavailable",
            reason: "endpoint_request_failed",
            endpointFailure:
              error instanceof TunnelForwardError ? error.code : ("unknown" as const),
            traceId,
          },
          config.corsOrigin,
        );
      }
      return;
    }

    const serverEnvMatch =
      method === "POST" ? /^\/v1\/environments\/([^/]+)\/(.+)$/u.exec(pathname) : null;
    if (serverEnvMatch?.[1] && serverEnvMatch[2]) {
      const environmentId = decodeURIComponent(serverEnvMatch[1]);
      const subpath = serverEnvMatch[2];
      const env = authenticateEnvironmentBearer(req, environmentId);
      if (!env) {
        sendJson(
          res,
          401,
          { code: "auth_invalid", reason: "invalid_bearer", traceId },
          config.corsOrigin,
        );
        return;
      }

      if (subpath === "tunnel/recovery") {
        sendJson(res, 200, { status: "ready" }, config.corsOrigin);
        return;
      }

      if (subpath === "tunnel") {
        const nextTunnelToken = randomToken(32);
        const endpoint = makeEnvironmentEndpoint(baseUrl, env.environmentId);
        db.upsertEnvironment({
          ...env,
          httpBaseUrl: endpoint.httpBaseUrl,
          wsBaseUrl: endpoint.wsBaseUrl,
          tunnelTokenHash: sha256Hex(nextTunnelToken),
        });
        sendJson(
          res,
          200,
          {
            endpoint,
            endpointRuntime: {
              providerKind: "t3_relay" as const,
              connectorToken: nextTunnelToken,
              tunnelId: env.environmentId,
              tunnelName: env.label,
            },
          },
          config.corsOrigin,
        );
        return;
      }

      if (subpath === "link-preferences") {
        const body = await readJsonBody<{ holdWebhooksWhileOffline?: boolean }>(req);
        const holdWebhooksWhileOffline = Boolean(body?.holdWebhooksWhileOffline);
        db.updateEnvironmentPreferences(env.environmentId, { holdWebhooksWhileOffline });
        sendJson(res, 200, { holdWebhooksWhileOffline }, config.corsOrigin);
        return;
      }

      if (subpath === "live-activity-preference") {
        const body = await readJsonBody<{ liveActivitiesEnabled?: boolean }>(req);
        db.updateEnvironmentPreferences(env.environmentId, {
          liveActivitiesEnabled: Boolean(body?.liveActivitiesEnabled),
        });
        sendJson(res, 200, { ok: true }, config.corsOrigin);
        return;
      }

      if (subpath === "hooks/wake") {
        sendJson(res, 200, { pending: false }, config.corsOrigin);
        return;
      }

      const activityMatch = /^threads\/([^/]+)\/agent-activity$/u.exec(subpath);
      if (activityMatch?.[1]) {
        const threadId = decodeURIComponent(activityMatch[1]);
        const body = await readJsonBody<Partial<RelayAgentActivityPublishRequest>>(req);
        if (!body || typeof body.proof !== "string" || !body.proof.trim()) {
          sendJson(
            res,
            400,
            { code: "invalid_request", message: "Missing agent activity proof.", traceId },
            config.corsOrigin,
          );
          return;
        }
        const verified = verifyEdDsaJwtWithPem<RelayAgentActivityPublishProofPayload>(
          env.environmentPublicKey,
          body.proof,
          RELAY_ACTIVITY_PUBLISH_TYP,
        );
        if (
          !verified ||
          verified.environmentId !== env.environmentId ||
          verified.threadId !== threadId
        ) {
          sendJson(
            res,
            401,
            { code: "auth_invalid", reason: "invalid_proof", traceId },
            config.corsOrigin,
          );
          return;
        }
        const deliveries = await publishAndDispatchAgentActivity({
          db,
          pushHub: mobilePushHub,
          fcmSender,
          webhookUrl: config.notificationWebhookUrl,
          webhookSecret: config.notificationWebhookSecret,
          userId: env.userId,
          environmentId: env.environmentId,
          threadId,
          state: body.state ?? null,
        });
        sendJson(res, 200, { ok: true, deliveries }, config.corsOrigin);
        return;
      }
    }

    sendJson(
      res,
      404,
      { code: "not_found", message: "Route not found.", traceId },
      config.corsOrigin,
    );
  };

  const server = NodeHttp.createServer((req, res) => {
    void handleRequest(req, res).catch((error: unknown) => {
      console.error("[t4-relay] Unhandled request error", error);
      if (!res.writableEnded) {
        sendJson(
          res,
          500,
          { code: "internal_error", reason: "internal_error", traceId: makeTraceId() },
          config.corsOrigin,
        );
      }
    });
  });

  const wsServer = new NodeWS.WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    const baseUrl = resolveRequestBaseUrl(req, config);
    const reqUrl = new URL(req.url ?? "/", baseUrl);
    const pathname = reqUrl.pathname;

    // 1. Outbound reverse tunnel connection from an apps/server host
    if (pathname === "/v1/tunnel/connect") {
      const environmentId =
        (typeof req.headers["x-t4-environment-id"] === "string"
          ? req.headers["x-t4-environment-id"].trim()
          : "") ||
        reqUrl.searchParams.get("environmentId")?.trim() ||
        "";
      const token = parseBearerToken(req) || reqUrl.searchParams.get("token")?.trim() || "";
      const env = environmentId ? db.findEnvironmentById(environmentId) : null;
      if (!env || !token || !timingSafeEqualHex(sha256Hex(token), env.tunnelTokenHash)) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      wsServer.handleUpgrade(req, socket, head, (ws) => {
        tunnelHub.attach(env.environmentId, env.userId, ws);
      });
      return;
    }

    // 1b. Real-time mobile notification stream (works with zero Firebase/APNs setup)
    if (pathname === "/v1/mobile/events") {
      const headerToken = parseBearerToken(req) ?? reqUrl.searchParams.get("token")?.trim() ?? null;
      const queryDeviceId = reqUrl.searchParams.get("deviceId")?.trim() || "";
      wsServer.handleUpgrade(req, socket, head, (ws) => {
        let authenticated = false;
        let authTimer: ReturnType<typeof setTimeout> | null = null;

        const completeAuth = (token: string, deviceId: string) => {
          if (authenticated) return;
          const claims = verifyEdDsaJwt<UserAccessTokenClaims>(
            keyPair.publicKey,
            token,
            USER_JWT_TYP,
          );
          const user = claims?.sub ? db.findUserById(claims.sub) : null;
          if (!user || user.disabled || !deviceId) {
            try {
              ws.close(4401, "Unauthorized");
            } catch {
              // Ignore close errors.
            }
            return;
          }
          authenticated = true;
          if (authTimer) {
            clearTimeout(authTimer);
            authTimer = null;
          }
          mobilePushHub.attach(user.id, deviceId, ws);
          try {
            ws.send(
              JSON.stringify({
                type: "ready",
                userId: user.id,
                deviceId,
                fcmEnabled: fcmSender.enabled,
                heartbeat: true,
              }),
            );
          } catch {
            return;
          }
          const device = db.getMobileDevice(user.id, deviceId);
          if (device) {
            const nowMs = Date.now();
            const aggregate = readUserAgentActivityAggregate(db, user.id, nowMs);
            if (aggregate !== null) {
              void deliverAgentActivityToDevice({
                db,
                pushHub: mobilePushHub,
                fcmSender,
                device,
                aggregate,
                publishedState: null,
                replay: true,
                nowMs,
              }).catch(() => {});
            }
          }
        };

        if (headerToken && queryDeviceId) {
          completeAuth(headerToken, queryDeviceId);
          return;
        }

        authTimer = setTimeout(() => {
          if (!authenticated) {
            try {
              ws.close(4401, "Authentication timeout");
            } catch {
              // Ignore close errors.
            }
          }
        }, 10_000);
        authTimer.unref?.();

        ws.on("message", (raw) => {
          if (authenticated) {
            // Clients can't see WebSocket ping frames, so they probe liveness with app-level pings.
            if (String(raw) === '{"type":"ping"}') {
              try {
                ws.send('{"type":"pong"}');
              } catch {
                // The close handler cleans up.
              }
            }
            return;
          }
          try {
            const parsed = JSON.parse(String(raw)) as {
              type?: unknown;
              token?: unknown;
              deviceId?: unknown;
            };
            if (
              parsed.type === "auth" &&
              typeof parsed.token === "string" &&
              parsed.token.trim().length > 0
            ) {
              const resolvedDeviceId =
                (typeof parsed.deviceId === "string" ? parsed.deviceId.trim() : "") ||
                queryDeviceId;
              completeAuth(parsed.token.trim(), resolvedDeviceId);
            }
          } catch {
            // Ignore malformed auth frames until timeout.
          }
        });
        ws.on("close", () => {
          if (authTimer) {
            clearTimeout(authTimer);
            authTimer = null;
          }
        });
      });
      return;
    }

    // 2. Client WebSocket connection proxied to /e/:environmentId/*
    const proxyTarget = extractProxyTarget(pathname);
    if (proxyTarget) {
      if (!tunnelHub.isConnected(proxyTarget.environmentId)) {
        socket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      const parsedBase = new URL(baseUrl);
      const basePathPrefix = parsedBase.pathname.replace(/\/+$/u, "");
      const forwardedPrefix = `${basePathPrefix}/e/${encodeURIComponent(proxyTarget.environmentId)}`;
      wsServer.handleUpgrade(req, socket, head, (ws) => {
        tunnelHub.proxyWebSocket(
          proxyTarget.environmentId,
          `${proxyTarget.innerPath}${reqUrl.search}`,
          req,
          ws,
          {
            proto: parsedBase.protocol.replace(/:$/u, ""),
            host: forwardedHostWithPort(parsedBase),
            prefix: forwardedPrefix,
          },
        );
      });
      return;
    }

    socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    socket.destroy();
  });

  return {
    server,
    db,
    keyPair,
    tunnelHub,
    presenceHub,
    mobilePushHub,
    start: () =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(config.port, config.host, () => {
          server.off("error", reject);
          const addr = server.address() as NodeNet.AddressInfo;
          const displayHost =
            addr.address === "0.0.0.0" || addr.address === "::" ? "127.0.0.1" : addr.address;
          resolve({
            host: addr.address,
            port: addr.port,
            url: config.publicUrl ?? `http://${displayHost}:${addr.port}`,
          });
        });
      }),
    stop: async () => {
      tunnelHub.closeAll();
      presenceHub.closeAll();
      mobilePushHub.closeAll();
      await new Promise<void>((resolve) => {
        wsServer.close(() => {
          server.closeAllConnections();
          server.close(() => resolve());
        });
      });
      db.close();
    },
  };
}
