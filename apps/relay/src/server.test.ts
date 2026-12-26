// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-fetch -- Self-hosted relay/auth module runs directly on standard Node/Web APIs outside Effect runtime.
// oxlint-disable t3code/no-wall-clock-in-tests -- integration tests verify live EdDSA/DPoP JWT expiry against real relay clock
import * as NodeCrypto from "node:crypto";
import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  RelayAccessTokenType,
  RelayDpopTokenExchangeGrantType,
  RelayEnvironmentConnectScope,
  RelayEnvironmentStatusScope,
  RelayJwtSubjectTokenType,
  RelayEnvironmentLinkResponse,
  RelayHostRequestHostView,
  RelayListHostRequestsResponse,
  RelayMobileRegistrationScope,
  RelayProtectedError,
} from "@t3tools/contracts/relay";
import * as Schema from "effect/Schema";
import {
  computeDpopAccessTokenHash,
  computeDpopJwkThumbprint,
  type DpopPublicJwk,
} from "@t3tools/shared/dpop";
import { hostKeyThumbprint } from "@t3tools/shared/hostRequest";
import {
  RELAY_ACTIVITY_PUBLISH_TYP,
  RELAY_HOST_REQUEST_TYP,
  RELAY_HEALTH_RESPONSE_TYP,
  RELAY_LINK_PROOF_TYP,
  RELAY_MINT_RESPONSE_TYP,
} from "@t3tools/shared/relayJwt";
import {
  decodeTunnelFrame,
  decodeTunnelJsonPayload,
  decodeTunnelTextPayload,
  encodeTunnelFrame,
  encodeTunnelJsonFrame,
  encodeTunnelTextFrame,
  TUNNEL_FRAME_TYPE,
  type TunnelHttpReqHead,
  type TunnelWsOpen,
} from "@t3tools/shared/relayTunnelProtocol";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { loadRelayServerConfig } from "./config.ts";
import { signEdDsaJwt, verifyEdDsaJwtWithPem } from "./crypto.ts";
import { createRelayServer, type RunningRelayServer } from "./server.ts";

const decodeHostView = Schema.decodeUnknownSync(RelayHostRequestHostView);
const decodeError = Schema.decodeUnknownSync(RelayProtectedError);
const decodeHostRequestList = Schema.decodeUnknownSync(RelayListHostRequestsResponse);
const decodeLinkResponse = Schema.decodeUnknownSync(RelayEnvironmentLinkResponse);

function makeTestDpopSigner() {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const exported = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const publicJwk: DpopPublicJwk = { kty: "EC", crv: "P-256", x: exported.x, y: exported.y };
  const thumbprint = computeDpopJwkThumbprint(publicJwk);

  const signProof = (method: string, url: string, accessToken?: string): string => {
    const header = Buffer.from(
      JSON.stringify({ typ: "dpop+jwt", alg: "ES256", jwk: publicJwk }),
      "utf8",
    ).toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({
        htm: method.toUpperCase(),
        htu: url,
        jti: NodeCrypto.randomUUID(),
        iat: Math.floor(Date.now() / 1000),
        ...(accessToken ? { ath: computeDpopAccessTokenHash(accessToken) } : {}),
      }),
      "utf8",
    ).toString("base64url");
    const sig = NodeCrypto.sign("sha256", Buffer.from(`${header}.${payload}`, "utf8"), {
      key: privateKey,
      dsaEncoding: "ieee-p1363",
    });
    return `${header}.${payload}.${sig.toString("base64url")}`;
  };

  return { publicJwk, thumbprint, signProof };
}

describe("t4-relay self-hosted server", () => {
  const servers: Array<RunningRelayServer> = [];
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0)) {
      await fn();
    }
    for (const srv of servers.splice(0)) {
      await srv.stop();
    }
  });

  async function startTestRelay() {
    const config = {
      ...loadRelayServerConfig({
        T4_RELAY_HOST: "127.0.0.1",
        T4_RELAY_PORT: "0",
        T4_RELAY_DB_PATH: ":memory:",
        T4_RELAY_ADMIN_USER: "admin",
        T4_RELAY_ADMIN_PASSWORD: "admin-password-123",
        T4_RELAY_REGISTRATION_MODE: "closed",
      }),
    };
    const relay = createRelayServer(config);
    servers.push(relay);
    const listening = await relay.start();
    return { relay, baseUrl: listening.url };
  }

  it("supports multi-account login, refresh rotation, logout, and admin user management", async () => {
    const { baseUrl } = await startTestRelay();

    const infoRes = await fetch(`${baseUrl}/v1/auth/info`);
    expect(infoRes.status).toBe(200);
    expect(await infoRes.json()).toMatchObject({
      service: "t4-relay",
      registrationMode: "closed",
      providerKind: "t3_relay",
    });

    // Public registration is closed by default
    const regRes = await fetch(`${baseUrl}/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "stranger", password: "password123" }),
    });
    expect(regRes.status).toBe(403);

    // Admin login
    const loginRes = await fetch(`${baseUrl}/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "admin-password-123" }),
    });
    expect(loginRes.status).toBe(200);
    const adminLogin = (await loginRes.json()) as {
      user: { id: string; username: string; role: string };
      accessToken: string;
      refreshToken: string;
    };
    expect(adminLogin.user.username).toBe("admin");
    expect(adminLogin.user.role).toBe("admin");

    // Admin creates a second user "alice"
    const createRes = await fetch(`${baseUrl}/v1/admin/users`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${adminLogin.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ username: "alice", password: "alice-password" }),
    });
    expect(createRes.status).toBe(201);
    const createdAlice = (await createRes.json()) as {
      user: { id: string; username: string; role: string };
    };
    expect(createdAlice.user.username).toBe("alice");
    expect(createdAlice.user.role).toBe("user");

    // Alice can log in, refresh her token (old refresh token revoked), and cannot call admin routes
    const aliceLoginRes = await fetch(`${baseUrl}/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "alice", password: "alice-password" }),
    });
    expect(aliceLoginRes.status).toBe(200);
    const aliceLogin = (await aliceLoginRes.json()) as {
      accessToken: string;
      refreshToken: string;
    };

    const forbiddenAdmin = await fetch(`${baseUrl}/v1/admin/users`, {
      headers: { authorization: `Bearer ${aliceLogin.accessToken}` },
    });
    expect(forbiddenAdmin.status).toBe(403);

    const refreshRes = await fetch(`${baseUrl}/v1/auth/refresh`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: aliceLogin.refreshToken }),
    });
    expect(refreshRes.status).toBe(200);
    const refreshed = (await refreshRes.json()) as { refreshToken: string };
    expect(refreshed.refreshToken).not.toBe(aliceLogin.refreshToken);

    // Reusing rotated refresh token fails
    const replayRefresh = await fetch(`${baseUrl}/v1/auth/refresh`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: aliceLogin.refreshToken }),
    });
    expect(replayRefresh.status).toBe(401);

    // Logout revokes active refresh token
    await fetch(`${baseUrl}/v1/auth/logout`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: refreshed.refreshToken }),
    });
    const afterLogout = await fetch(`${baseUrl}/v1/auth/refresh`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: refreshed.refreshToken }),
    });
    expect(afterLogout.status).toBe(401);
  });

  it("links environments, isolates accounts, proxies HTTP+WS over reverse tunnel, and runs DPoP status/connect", async () => {
    const { baseUrl } = await startTestRelay();
    const wsBaseUrl = baseUrl.replace(/^http/, "ws");

    // Log in as admin and create bob to verify strict account isolation
    const adminLogin = (await (
      await fetch(`${baseUrl}/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "admin-password-123" }),
      })
    ).json()) as { user: { id: string }; accessToken: string };

    await fetch(`${baseUrl}/v1/admin/users`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${adminLogin.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ username: "bob", password: "bob-password-123" }),
    });
    const bobLogin = (await (
      await fetch(`${baseUrl}/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "bob", password: "bob-password-123" }),
      })
    ).json()) as { accessToken: string };

    // 1. Challenge + signed link proof from a simulated T4 Host environment
    const challengeRes = await fetch(`${baseUrl}/v1/client/environment-link-challenges`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${adminLogin.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        notificationsEnabled: false,
        liveActivitiesEnabled: false,
        managedTunnelsEnabled: true,
      }),
    });
    expect(challengeRes.status).toBe(200);
    const { challenge } = (await challengeRes.json()) as { challenge: string };

    const envKeys = NodeCrypto.generateKeyPairSync("ed25519");
    const envPublicPem = envKeys.publicKey.export({ type: "spki", format: "pem" }).toString();
    const envId = "env-workstation-1";
    const nowSec = Math.floor(Date.now() / 1000);
    const linkProof = signEdDsaJwt(envKeys.privateKey, RELAY_LINK_PROOF_TYP, {
      iss: envId,
      aud: baseUrl,
      sub: envId,
      jti: NodeCrypto.randomUUID(),
      iat: nowSec,
      exp: nowSec + 120,
      challenge,
      environmentId: envId,
      environmentPublicKey: envPublicPem,
      descriptor: {
        environmentId: envId,
        label: "MacBook Pro",
        platform: { os: "darwin", arch: "arm64" },
      },
      endpoint: {
        httpBaseUrl: "http://127.0.0.1:3773",
        wsBaseUrl: "ws://127.0.0.1:3773",
        providerKind: "t3_relay",
      },
      origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
      scopes: ["agent_activity_notifications", "managed_tunnels"],
    });

    const linkRes = await fetch(`${baseUrl}/v1/client/environment-links`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${adminLogin.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        proof: linkProof,
        notificationsEnabled: false,
        liveActivitiesEnabled: false,
        managedTunnelsEnabled: true,
      }),
    });
    expect(linkRes.status).toBe(200);
    const linked = (await linkRes.json()) as {
      ok: boolean;
      endpoint: { httpBaseUrl: string; wsBaseUrl: string; providerKind: string };
      endpointRuntime: { providerKind: string; connectorToken: string };
      cloudMintPublicKey: string;
    };
    expect(linked.ok).toBe(true);
    expect(linked.endpoint.providerKind).toBe("t3_relay");
    expect(linked.endpoint.httpBaseUrl).toBe(`${baseUrl}/e/${envId}`);

    // Admin discovers the environment; Bob sees an empty list
    const adminEnvs = (await (
      await fetch(`${baseUrl}/v1/environments`, {
        headers: { authorization: `Bearer ${adminLogin.accessToken}` },
      })
    ).json()) as { environments: Array<{ environmentId: string }> };
    expect(adminEnvs.environments.map((e) => e.environmentId)).toEqual([envId]);

    const bobEnvs = (await (
      await fetch(`${baseUrl}/v1/environments`, {
        headers: { authorization: `Bearer ${bobLogin.accessToken}` },
      })
    ).json()) as { environments: Array<{ environmentId: string }> };
    expect(bobEnvs.environments).toEqual([]);

    // 2. Connect a simulated reverse tunnel that answers HTTP, WS, health, and mint-credential
    const tunnelWs = new NodeWS.WebSocket(`${wsBaseUrl}/v1/tunnel/connect`, {
      headers: {
        authorization: `Bearer ${linked.endpointRuntime.connectorToken}`,
        "x-t4-environment-id": envId,
      },
    });
    cleanups.push(() => {
      tunnelWs.close();
    });
    await new Promise<void>((resolve, reject) => {
      tunnelWs.once("open", () => resolve());
      tunnelWs.once("error", reject);
    });

    const pendingBodies = new Map<number, { head: TunnelHttpReqHead; chunks: Array<Uint8Array> }>();
    tunnelWs.on("message", (raw, isBinary) => {
      if (!isBinary) return;
      const frame = decodeTunnelFrame(
        raw instanceof Uint8Array ? raw : Buffer.from(raw as ArrayBuffer),
      );
      if (!frame) return;
      if (frame.type === TUNNEL_FRAME_TYPE.HTTP_REQ_HEAD) {
        const head = decodeTunnelJsonPayload<TunnelHttpReqHead>(frame.payload)!;
        pendingBodies.set(frame.streamId, { head, chunks: [] });
      } else if (frame.type === TUNNEL_FRAME_TYPE.HTTP_REQ_BODY) {
        pendingBodies.get(frame.streamId)?.chunks.push(frame.payload);
      } else if (frame.type === TUNNEL_FRAME_TYPE.HTTP_REQ_END) {
        const req = pendingBodies.get(frame.streamId);
        pendingBodies.delete(frame.streamId);
        if (!req) return;
        const bodyText = Buffer.concat(req.chunks).toString("utf8");
        if (req.head.path === "/api/hello") {
          const out = Buffer.from(JSON.stringify({ greeting: "hello-via-tunnel", echo: bodyText }));
          tunnelWs.send(
            encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.HTTP_RES_HEAD, frame.streamId, {
              status: 200,
              headers: [["content-type", "application/json"]],
            }),
          );
          tunnelWs.send(encodeTunnelFrame(TUNNEL_FRAME_TYPE.HTTP_RES_BODY, frame.streamId, out));
          tunnelWs.send(encodeTunnelFrame(TUNNEL_FRAME_TYPE.HTTP_RES_END, frame.streamId));
        } else if (req.head.path === "/api/t3-connect/health") {
          const { proof } = JSON.parse(bodyText) as { proof: string };
          const verified = verifyEdDsaJwtWithPem<{ nonce: string; exp?: number; iat?: number }>(
            linked.cloudMintPublicKey,
            proof,
          );
          const now = Math.floor(Date.now() / 1000);
          const descriptor = {
            environmentId: envId,
            label: "MacBook Pro",
            platform: { os: "darwin", arch: "arm64" },
          };
          const checkedAt = new Date().toISOString();
          const respProof = signEdDsaJwt(envKeys.privateKey, RELAY_HEALTH_RESPONSE_TYP, {
            iss: envId,
            aud: baseUrl,
            sub: envId,
            jti: NodeCrypto.randomUUID(),
            iat: now,
            exp: now + 60,
            environmentId: envId,
            requestNonce: verified!.nonce,
            status: "online",
            descriptor,
            checkedAt,
          });
          const out = Buffer.from(
            JSON.stringify({
              environmentId: envId,
              status: "online",
              descriptor,
              checkedAt,
              proof: respProof,
            }),
          );
          tunnelWs.send(
            encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.HTTP_RES_HEAD, frame.streamId, {
              status: 200,
              headers: [["content-type", "application/json"]],
            }),
          );
          tunnelWs.send(encodeTunnelFrame(TUNNEL_FRAME_TYPE.HTTP_RES_BODY, frame.streamId, out));
          tunnelWs.send(encodeTunnelFrame(TUNNEL_FRAME_TYPE.HTTP_RES_END, frame.streamId));
        } else if (req.head.path === "/api/t3-connect/mint-credential") {
          const { proof } = JSON.parse(bodyText) as { proof: string };
          const verified = verifyEdDsaJwtWithPem<{
            nonce: string;
            clientProofKeyThumbprint: string;
            exp?: number;
            iat?: number;
          }>(linked.cloudMintPublicKey, proof);
          const now = Math.floor(Date.now() / 1000);
          const credential = "bootstrap-cred-xyz";
          const expiresAt = new Date(Date.now() + 60_000).toISOString();
          const respProof = signEdDsaJwt(envKeys.privateKey, RELAY_MINT_RESPONSE_TYP, {
            iss: envId,
            aud: baseUrl,
            sub: envId,
            jti: NodeCrypto.randomUUID(),
            iat: now,
            exp: now + 60,
            environmentId: envId,
            clientProofKeyThumbprint: verified!.clientProofKeyThumbprint,
            requestNonce: verified!.nonce,
            credential,
          });
          const out = Buffer.from(JSON.stringify({ credential, expiresAt, proof: respProof }));
          tunnelWs.send(
            encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.HTTP_RES_HEAD, frame.streamId, {
              status: 200,
              headers: [["content-type", "application/json"]],
            }),
          );
          tunnelWs.send(encodeTunnelFrame(TUNNEL_FRAME_TYPE.HTTP_RES_BODY, frame.streamId, out));
          tunnelWs.send(encodeTunnelFrame(TUNNEL_FRAME_TYPE.HTTP_RES_END, frame.streamId));
        }
      } else if (frame.type === TUNNEL_FRAME_TYPE.WS_OPEN) {
        const open = decodeTunnelJsonPayload<TunnelWsOpen>(frame.payload)!;
        if (open.path.startsWith("/ws")) {
          tunnelWs.send(encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.WS_OPEN_OK, frame.streamId, {}));
        }
      } else if (frame.type === TUNNEL_FRAME_TYPE.WS_DATA_TEXT) {
        const text = decodeTunnelTextPayload(frame.payload);
        tunnelWs.send(
          encodeTunnelTextFrame(TUNNEL_FRAME_TYPE.WS_DATA_TEXT, frame.streamId, `echo:${text}`),
        );
      }
    });

    // 3. Test proxied HTTP through /e/:envId/api/hello
    const proxyHttpRes = await fetch(`${linked.endpoint.httpBaseUrl}/api/hello`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "ping-body",
    });
    expect(proxyHttpRes.status).toBe(200);
    expect(await proxyHttpRes.json()).toEqual({
      greeting: "hello-via-tunnel",
      echo: "ping-body",
    });

    // 4. Test proxied WebSocket through /e/:envId/ws
    const clientWs = new NodeWS.WebSocket(`${linked.endpoint.wsBaseUrl}/ws`);
    cleanups.push(() => {
      clientWs.close();
    });
    const wsReply = await new Promise<string>((resolve, reject) => {
      clientWs.once("open", () => clientWs.send("hello-ws"));
      clientWs.once("message", (data) => resolve(data.toString()));
      clientWs.once("error", reject);
    });
    expect(wsReply).toBe("echo:hello-ws");

    // 5. Test full DPoP token exchange + status + connect flow
    const dpop = makeTestDpopSigner();
    const tokenUrl = `${baseUrl}/v1/client/dpop-token`;
    const form = new URLSearchParams({
      grant_type: RelayDpopTokenExchangeGrantType,
      subject_token: adminLogin.accessToken,
      subject_token_type: RelayJwtSubjectTokenType,
      requested_token_type: RelayAccessTokenType,
      resource: baseUrl,
      scope: `${RelayEnvironmentStatusScope} ${RelayEnvironmentConnectScope}`,
      client_id: "t3-web",
    });
    const dpopTokenRes = await fetch(tokenUrl, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        dpop: dpop.signProof("POST", tokenUrl),
      },
      body: form.toString(),
    });
    expect(dpopTokenRes.status).toBe(200);
    const { access_token: dpopAccessToken } = (await dpopTokenRes.json()) as {
      access_token: string;
    };

    const statusUrl = `${baseUrl}/v1/environments/${envId}/status`;
    const statusRes = await fetch(statusUrl, {
      method: "POST",
      headers: {
        authorization: `DPoP ${dpopAccessToken}`,
        dpop: dpop.signProof("POST", statusUrl, dpopAccessToken),
      },
    });
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as { status: string; environmentId: string };
    expect(statusJson.status).toBe("online");
    expect(statusJson.environmentId).toBe(envId);

    const connectUrl = `${baseUrl}/v1/environments/${envId}/connect`;
    const connectRes = await fetch(connectUrl, {
      method: "POST",
      headers: {
        authorization: `DPoP ${dpopAccessToken}`,
        dpop: dpop.signProof("POST", connectUrl, dpopAccessToken),
        "content-type": "application/json",
      },
      body: JSON.stringify({ clientProofKeyThumbprint: dpop.thumbprint }),
    });
    expect(connectRes.status).toBe(200);
    const connectJson = (await connectRes.json()) as {
      credential: string;
      endpoint: { httpBaseUrl: string };
    };
    expect(connectJson.credential).toBe("bootstrap-cred-xyz");
    expect(connectJson.endpoint.httpBaseUrl).toBe(`${baseUrl}/e/${envId}`);
  });

  it("serves the built-in admin WebUI and supports overview, settings, user updates, and session management", async () => {
    const relay = createRelayServer(
      loadRelayServerConfig({
        T4_RELAY_HOST: "127.0.0.1",
        T4_RELAY_PORT: "0",
        T4_RELAY_DB_PATH: ":memory:",
        T4_RELAY_ADMIN_USER: "root",
        T4_RELAY_ADMIN_PASSWORD: "root-password-123",
        T4_RELAY_REGISTRATION_MODE: "closed",
      }),
    );
    const { url: baseUrl } = await relay.start();
    cleanups.push(() => relay.stop());

    // 1. Admin WebUI served at / and /admin with security headers
    for (const path of ["/", "/admin"]) {
      const uiRes = await fetch(`${baseUrl}${path}`);
      expect(uiRes.status).toBe(200);
      expect(uiRes.headers.get("content-type")).toContain("text/html");
      expect(uiRes.headers.get("x-frame-options")).toBe("DENY");
      const html = await uiRes.text();
      expect(html).toContain("T4 Relay Console");
    }

    // 2. Admin login & overview
    const adminLogin = (await (
      await fetch(`${baseUrl}/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          username: "root",
          password: "root-password-123",
          deviceLabel: "Admin Browser",
        }),
      })
    ).json()) as { accessToken: string; user: { id: string } };

    const overviewRes = await fetch(`${baseUrl}/v1/admin/overview`, {
      headers: { authorization: `Bearer ${adminLogin.accessToken}` },
    });
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as {
      registrationMode: string;
      totalUsers: number;
      activeSessions: number;
      onlineTunnels: number;
    };
    expect(overview.registrationMode).toBe("closed");
    expect(overview.totalUsers).toBe(1);
    expect(overview.activeSessions).toBe(1);
    expect(overview.onlineTunnels).toBe(0);

    // 3. Toggle registration mode via PATCH /v1/admin/settings
    const closedRegRes = await fetch(`${baseUrl}/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "carol", password: "carol-password" }),
    });
    expect(closedRegRes.status).toBe(403);

    const openSettingRes = await fetch(`${baseUrl}/v1/admin/settings`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${adminLogin.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ registrationMode: "open" }),
    });
    expect(openSettingRes.status).toBe(200);

    const carolRegRes = await fetch(`${baseUrl}/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        username: "carol",
        password: "carol-password",
        deviceLabel: "Carol Laptop",
      }),
    });
    expect(carolRegRes.status).toBe(201);
    const carolAuth = (await carolRegRes.json()) as {
      accessToken: string;
      refreshToken: string;
      user: { id: string; role: string };
    };

    // 4. Non-admin cannot access /v1/admin/*
    const forbiddenOverview = await fetch(`${baseUrl}/v1/admin/overview`, {
      headers: { authorization: `Bearer ${carolAuth.accessToken}` },
    });
    expect(forbiddenOverview.status).toBe(403);

    // 5. Non-admin can inspect and revoke own sessions via /v1/auth/sessions
    const carolSessions = (await (
      await fetch(`${baseUrl}/v1/auth/sessions`, {
        headers: { authorization: `Bearer ${carolAuth.accessToken}` },
      })
    ).json()) as { sessions: Array<{ id: string; deviceLabel: string | null }> };
    expect(carolSessions.sessions).toHaveLength(1);
    expect(carolSessions.sessions[0]?.deviceLabel).toBe("Carol Laptop");

    // 6. Admin disables carol -> revokes sessions & blocks login; re-enabling + password reset works
    const disableRes = await fetch(`${baseUrl}/v1/admin/users/${carolAuth.user.id}`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${adminLogin.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ disabled: true }),
    });
    expect(disableRes.status).toBe(200);

    const disabledLogin = await fetch(`${baseUrl}/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "carol", password: "carol-password" }),
    });
    expect(disabledLogin.status).toBe(401);

    const resetAndEnable = await fetch(`${baseUrl}/v1/admin/users/${carolAuth.user.id}`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${adminLogin.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ disabled: false, password: "carol-new-password", role: "admin" }),
    });
    expect(resetAndEnable.status).toBe(200);
    const updatedCarol = (await resetAndEnable.json()) as {
      user: { role: string; disabled: boolean };
    };
    expect(updatedCarol.user.role).toBe("admin");
    expect(updatedCarol.user.disabled).toBe(false);

    const carolNewLogin = await fetch(`${baseUrl}/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "carol", password: "carol-new-password" }),
    });
    expect(carolNewLogin.status).toBe(200);

    // 7. Admin cannot disable or demote self
    const selfDisable = await fetch(`${baseUrl}/v1/admin/users/${adminLogin.user.id}`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${adminLogin.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ disabled: true }),
    });
    expect(selfDisable.status).toBe(400);

    // 8. Admin lists and revokes sessions
    const allSessions = (await (
      await fetch(`${baseUrl}/v1/admin/sessions`, {
        headers: { authorization: `Bearer ${adminLogin.accessToken}` },
      })
    ).json()) as { sessions: Array<{ id: string; username: string }> };
    expect(allSessions.sessions.length).toBeGreaterThanOrEqual(2);
    const carolSession = allSessions.sessions.find((s) => s.username === "carol");
    expect(carolSession).toBeDefined();
    const revokeRes = await fetch(`${baseUrl}/v1/admin/sessions/${carolSession!.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${adminLogin.accessToken}` },
    });
    expect(revokeRes.status).toBe(200);
  });

  it("registers mobile devices, aggregates agent activity, and delivers real-time push events without Firebase", async () => {
    const relay = createRelayServer(
      loadRelayServerConfig({
        T4_RELAY_HOST: "127.0.0.1",
        T4_RELAY_PORT: "0",
        T4_RELAY_DB_PATH: ":memory:",
        T4_RELAY_ADMIN_USER: "alice",
        T4_RELAY_ADMIN_PASSWORD: "alice-password-123",
      }),
    );
    servers.push(relay);
    const { url: baseUrl } = await relay.start();

    const loginRes = await fetch(`${baseUrl}/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "alice", password: "alice-password-123" }),
    });
    expect(loginRes.status).toBe(200);
    const login = (await loginRes.json()) as {
      user: { id: string };
      accessToken: string;
    };

    // 1. Exchange DPoP token with mobile registration scope and register an Android device (no FCM token)
    const dpop = makeTestDpopSigner();
    const dpopUrl = `${baseUrl}/v1/client/dpop-token`;
    const dpopRes = await fetch(dpopUrl, {
      method: "POST",
      headers: {
        dpop: dpop.signProof("POST", dpopUrl),
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: RelayDpopTokenExchangeGrantType,
        subject_token: login.accessToken,
        subject_token_type: RelayJwtSubjectTokenType,
        requested_token_type: RelayAccessTokenType,
        scope: RelayMobileRegistrationScope,
      }).toString(),
    });
    expect(dpopRes.status).toBe(200);
    const { access_token: dpopToken } = (await dpopRes.json()) as { access_token: string };

    const deviceId = "dev-android-01";
    const registerUrl = `${baseUrl}/v1/mobile/devices`;
    const registerRes = await fetch(registerUrl, {
      method: "POST",
      headers: {
        authorization: `DPoP ${dpopToken}`,
        dpop: dpop.signProof("POST", registerUrl, dpopToken),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        deviceId,
        label: "Pixel 9",
        platform: "android",
        androidApiLevel: 35,
        appVersion: "2.4.0.2",
        bundleId: "com.example.t4code",
        preferences: {
          liveActivitiesEnabled: true,
          notificationsEnabled: true,
          notifyOnApproval: true,
          notifyOnInput: true,
          notifyOnCompletion: true,
          notifyOnFailure: true,
        },
      }),
    });
    expect(registerRes.status).toBe(200);
    expect(await registerRes.json()).toEqual({ ok: true });

    // Verify /v2/client/devices lists the registered Android device
    const listDevicesRes = await fetch(`${baseUrl}/v2/client/devices`, {
      headers: { authorization: `Bearer ${login.accessToken}` },
    });
    expect(listDevicesRes.status).toBe(200);
    const listedDevices = (await listDevicesRes.json()) as {
      devices: Array<{ deviceId: string; platform: string; notifications: { enabled: boolean } }>;
    };
    expect(listedDevices.devices).toHaveLength(1);
    expect(listedDevices.devices[0]?.deviceId).toBe(deviceId);
    expect(listedDevices.devices[0]?.notifications.enabled).toBe(true);

    // 2. Connect real-time mobile notification WebSocket (/v1/mobile/events)
    const wsUrl = `${baseUrl.replace(/^http/u, "ws")}/v1/mobile/events?deviceId=${deviceId}`;
    const mobileWs = new NodeWS.WebSocket(wsUrl);
    const receivedMessages: Array<Record<string, unknown>> = [];
    const messageWaiters: Array<(msg: Record<string, unknown>) => void> = [];
    mobileWs.on("message", (raw) => {
      const parsed = JSON.parse(String(raw)) as Record<string, unknown>;
      const waiter = messageWaiters.shift();
      if (waiter) {
        waiter(parsed);
      } else {
        receivedMessages.push(parsed);
      }
    });
    const nextMessage = (): Promise<Record<string, unknown>> =>
      new Promise((resolve) => {
        const queued = receivedMessages.shift();
        if (queued) {
          resolve(queued);
          return;
        }
        messageWaiters.push(resolve);
      });

    await new Promise<void>((resolve, reject) => {
      mobileWs.once("open", resolve);
      mobileWs.once("error", reject);
    });
    mobileWs.send(JSON.stringify({ type: "auth", token: login.accessToken, deviceId }));
    const readyMsg = await nextMessage();
    expect(readyMsg).toMatchObject({
      type: "ready",
      userId: login.user.id,
      deviceId,
      fcmEnabled: false,
      heartbeat: true,
    });
    mobileWs.send(JSON.stringify({ type: "ping" }));
    expect(await nextMessage()).toEqual({ type: "pong" });

    // 3. Link a host environment
    const challengeRes = await fetch(`${baseUrl}/v1/client/environment-link-challenges`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${login.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        notificationsEnabled: true,
        liveActivitiesEnabled: true,
        managedTunnelsEnabled: true,
      }),
    });
    expect(challengeRes.status).toBe(200);
    const { challenge } = (await challengeRes.json()) as { challenge: string };
    const envKeys = NodeCrypto.generateKeyPairSync("ed25519");
    const envPublicKeyPem = envKeys.publicKey
      .export({ type: "spki", format: "pem" })
      .toString("utf8");
    const envId = "env-notify-host";
    const nowSec = Math.floor(Date.now() / 1000);
    const linkProof = signEdDsaJwt(envKeys.privateKey, RELAY_LINK_PROOF_TYP, {
      iss: envId,
      aud: baseUrl,
      sub: envId,
      jti: NodeCrypto.randomUUID(),
      iat: nowSec,
      exp: nowSec + 300,
      challenge,
      environmentId: envId,
      environmentPublicKey: envPublicKeyPem,
      descriptor: {
        environmentId: envId,
        label: "Linux Workstation",
        platform: { os: "linux", arch: "x64" },
      },
      endpoint: {
        httpBaseUrl: "http://127.0.0.1:3773",
        wsBaseUrl: "ws://127.0.0.1:3773",
        providerKind: "t3_relay",
      },
      origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
      scopes: ["agent_activity_notifications", "managed_tunnels"],
    });
    const linkRes = await fetch(`${baseUrl}/v1/client/environment-links`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${login.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        proof: linkProof,
        notificationsEnabled: true,
        liveActivitiesEnabled: true,
        managedTunnelsEnabled: true,
      }),
    });
    expect(linkRes.status).toBe(200);
    const linked = (await linkRes.json()) as { environmentCredential: string };

    // 4. Publish running -> waiting_for_approval activity from host and verify real-time push
    const publishState = async (
      phase: "running" | "waiting_for_approval" | "completed",
      updatedAt: string,
    ) => {
      const state = {
        environmentId: envId,
        threadId: "thread-42",
        projectTitle: "t4code",
        threadTitle: "Add mobile notifications",
        modelTitle: "Gemini",
        phase,
        updatedAt,
        deepLink: `/env-notify-host/thread-42`,
      };
      const proof = signEdDsaJwt(envKeys.privateKey, RELAY_ACTIVITY_PUBLISH_TYP, {
        iss: envId,
        aud: baseUrl,
        sub: envId,
        jti: NodeCrypto.randomUUID(),
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 120,
        environmentId: envId,
        threadId: "thread-42",
        state,
      });
      const res = await fetch(
        `${baseUrl}/v1/environments/${envId}/threads/thread-42/agent-activity`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${linked.environmentCredential}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ state, proof }),
        },
      );
      expect(res.status).toBe(200);
      return (await res.json()) as { ok: boolean; deliveries: Array<{ ok: boolean }> };
    };

    const t1 = new Date().toISOString();
    const runningRes = await publishState("running", t1);
    expect(runningRes.ok).toBe(true);
    expect(runningRes.deliveries[0]?.ok).toBe(true);
    const runningEvent = await nextMessage();
    expect(runningEvent.type).toBe("agent_activity");

    const t2 = new Date(Date.now() + 1000).toISOString();
    const approvalRes = await publishState("waiting_for_approval", t2);
    expect(approvalRes.ok).toBe(true);
    expect(approvalRes.deliveries[0]?.ok).toBe(true);

    const approvalEvent = (await nextMessage()) as {
      type: string;
      deviceId: string;
      data: Record<string, string>;
      alert: { title: string; body: string; path: string } | null;
    };
    const expectedHash = NodeCrypto.createHash("sha256")
      .update(`${login.user.id}:${deviceId}`)
      .digest("hex");
    expect(approvalEvent.type).toBe("agent_activity");
    expect(approvalEvent.data.t3_kind).toBe("agent_activity");
    expect(approvalEvent.data.device_id).toBe(deviceId);
    expect(approvalEvent.data.user_hash).toBe(expectedHash);
    expect(approvalEvent.alert).toMatchObject({
      title: "Add mobile notifications",
      body: "Approval: t4code",
      path: "/env-notify-host/thread-42",
    });

    // 5. GET /v1/mobile/agent-activity returns current aggregate
    const snapUrl = `${baseUrl}/v1/mobile/agent-activity`;
    const snapRes = await fetch(snapUrl, {
      method: "GET",
      headers: {
        authorization: `DPoP ${dpopToken}`,
        dpop: dpop.signProof("GET", snapUrl, dpopToken),
      },
    });
    expect(snapRes.status).toBe(200);
    const snap = (await snapRes.json()) as {
      aggregate: { activeCount: number; activities: Array<{ phase: string }> } | null;
    };
    expect(snap.aggregate?.activeCount).toBe(1);
    expect(snap.aggregate?.activities[0]?.phase).toBe("waiting_for_approval");

    // 6. Unregister device and close WebSocket
    const deleteUrl = `${baseUrl}/v1/mobile/devices/${deviceId}`;
    const deleteRes = await fetch(deleteUrl, {
      method: "DELETE",
      headers: {
        authorization: `DPoP ${dpopToken}`,
        dpop: dpop.signProof("DELETE", deleteUrl, dpopToken),
      },
    });
    expect(deleteRes.status).toBe(200);
    mobileWs.close();
  });

  it("accepts DPoP proofs signed for the reverse-proxy host even when T4_RELAY_PUBLIC_URL differs", async () => {
    const relay = createRelayServer(
      loadRelayServerConfig({
        T4_RELAY_HOST: "127.0.0.1",
        T4_RELAY_PORT: "0",
        T4_RELAY_DB_PATH: ":memory:",
        T4_RELAY_PUBLIC_URL: "http://203.0.113.10:8787",
        T4_RELAY_ADMIN_USER: "alice",
        T4_RELAY_ADMIN_PASSWORD: "alice-password-123",
      }),
    );
    servers.push(relay);
    const { port } = await relay.start();
    const localUrl = `http://127.0.0.1:${port}`;
    const proxyOrigin = "https://relay.example.com";

    const loginRes = await fetch(`${localUrl}/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "alice", password: "alice-password-123" }),
    });
    expect(loginRes.status).toBe(200);
    const login = (await loginRes.json()) as { accessToken: string };

    const dpop = makeTestDpopSigner();
    const dpopRes = await fetch(`${localUrl}/v1/client/dpop-token`, {
      method: "POST",
      headers: {
        "x-forwarded-proto": "https",
        "x-forwarded-host": "relay.example.com",
        dpop: dpop.signProof("POST", `${proxyOrigin}/v1/client/dpop-token`),
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: RelayDpopTokenExchangeGrantType,
        subject_token: login.accessToken,
        subject_token_type: RelayJwtSubjectTokenType,
        requested_token_type: RelayAccessTokenType,
        scope: RelayMobileRegistrationScope,
      }).toString(),
    });
    expect(dpopRes.status).toBe(200);
    const { access_token: dpopToken } = (await dpopRes.json()) as { access_token: string };

    const registerRes = await fetch(`${localUrl}/v1/mobile/devices`, {
      method: "POST",
      headers: {
        "x-forwarded-proto": "https",
        "x-forwarded-host": "relay.example.com",
        authorization: `DPoP ${dpopToken}`,
        dpop: dpop.signProof("POST", `${proxyOrigin}/v1/mobile/devices`, dpopToken),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        deviceId: "dev-proxy-android",
        label: "Proxy Phone",
        platform: "android",
        androidApiLevel: 35,
        appVersion: "2.4.0.3",
        preferences: {
          liveActivitiesEnabled: true,
          notificationsEnabled: true,
          notifyOnApproval: true,
          notifyOnInput: true,
          notifyOnCompletion: true,
          notifyOnFailure: true,
        },
      }),
    });
    expect(registerRes.status).toBe(200);
    expect(await registerRes.json()).toEqual({ ok: true });
  });

  it("lets a signed-in account approve a host request that then links exactly once", async () => {
    const { baseUrl } = await startTestRelay();

    const login = async (username: string, password: string) =>
      (
        (await (
          await fetch(`${baseUrl}/v1/auth/login`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ username, password }),
          })
        ).json()) as { user: { id: string }; accessToken: string }
      ).accessToken;
    const adminToken = await login("admin", "admin-password-123");
    await fetch(`${baseUrl}/v1/admin/users`, {
      method: "POST",
      headers: { authorization: `Bearer ${adminToken}`, "content-type": "application/json" },
      body: JSON.stringify({ username: "bob", password: "bob-password-123" }),
    });
    const bobToken = await login("bob", "bob-password-123");

    const envKeys = NodeCrypto.generateKeyPairSync("ed25519");
    const envPublicPem = envKeys.publicKey.export({ type: "spki", format: "pem" }).toString();
    const envId = "env-headless-1";
    const thumbprint = hostKeyThumbprint(envPublicPem)!;
    const hostProof = (claims: Record<string, unknown>) => {
      const nowSec = Math.floor(Date.now() / 1000);
      return signEdDsaJwt(envKeys.privateKey, RELAY_HOST_REQUEST_TYP, {
        iss: `t3-env:${envId}`,
        aud: baseUrl,
        sub: envId,
        jti: NodeCrypto.randomUUID(),
        iat: nowSec,
        exp: nowSec + 300,
        environmentId: envId,
        environmentPublicKey: envPublicPem.trim(),
        ...claims,
      });
    };
    const postHost = (path: string, proof: string) =>
      fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ proof }),
      });
    const client = (token: string, path: string, body?: unknown) =>
      fetch(`${baseUrl}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const createClaims = {
      action: "create",
      address: "Admin",
      managedTunnelsEnabled: true,
      reported: { hostName: "nas", platform: "linux", arch: "x64", version: "0.1.15" },
    };

    // The host files a request addressed to the admin username, case-insensitively.
    const createRes = await postHost("/v1/host-requests", hostProof(createClaims));
    expect(createRes.status).toBe(200);
    const created = decodeHostView(await createRes.json());
    expect(created).toMatchObject({ status: "pending", challenge: null });

    // A retry with the same inputs reuses the request; a replayed proof is refused.
    const retryProof = hostProof(createClaims);
    const retry = decodeHostView(await (await postHost("/v1/host-requests", retryProof)).json());
    expect(retry.requestId).toBe(created.requestId);
    const replay = await postHost("/v1/host-requests", retryProof);
    expect(replay.status).toBe(400);
    expect(decodeError(await replay.json())).toMatchObject({
      _tag: "RelayHostRequestInvalidError",
      reason: "invalid_proof",
    });

    // Only the addressed account sees it; another account gets "not found" for every action.
    const adminList = decodeHostRequestList(
      await (await client(adminToken, "/v1/client/host-requests")).json(),
    );
    expect(adminList.requests).toHaveLength(1);
    expect(adminList.requests[0]).toMatchObject({
      requestId: created.requestId,
      hostKeyThumbprint: thumbprint,
      reported: { hostName: "nas" },
      observed: null,
    });
    const bobList = (await (await client(bobToken, "/v1/client/host-requests")).json()) as {
      requests: unknown[];
    };
    expect(bobList.requests).toEqual([]);
    const bobApprove = await client(
      bobToken,
      `/v1/client/host-requests/${created.requestId}/approve`,
      { hostKeyThumbprint: thumbprint },
    );
    expect(bobApprove.status).toBe(404);
    expect(decodeError(await bobApprove.json())._tag).toBe("RelayHostRequestNotFoundError");

    // Approval names the exact key; a different thumbprint is refused.
    const wrongKey = await client(
      adminToken,
      `/v1/client/host-requests/${created.requestId}/approve`,
      { hostKeyThumbprint: "not-the-key" },
    );
    expect(wrongKey.status).toBe(400);
    const pendingPoll = decodeHostView(
      await (
        await postHost(
          `/v1/host-requests/${created.requestId}/poll`,
          hostProof({ action: "poll", requestId: created.requestId }),
        )
      ).json(),
    );
    expect(pendingPoll).toMatchObject({ status: "pending", challenge: null });

    const approveRes = await client(
      adminToken,
      `/v1/client/host-requests/${created.requestId}/approve`,
      { hostKeyThumbprint: thumbprint },
    );
    expect(approveRes.status).toBe(200);
    expect(await approveRes.json()).toMatchObject({ status: "approved" });
    const approveAgain = await client(
      adminToken,
      `/v1/client/host-requests/${created.requestId}/approve`,
      { hostKeyThumbprint: thumbprint },
    );
    expect(approveAgain.status).toBe(409);
    expect(decodeError(await approveAgain.json())).toMatchObject({
      _tag: "RelayHostRequestConflictError",
      status: "approved",
    });

    // The approved host's poll carries a link challenge, the same one until it nears expiry.
    const pollApproved = () =>
      postHost(
        `/v1/host-requests/${created.requestId}/poll`,
        hostProof({ action: "poll", requestId: created.requestId }),
      ).then(async (res) => decodeHostView(await res.json()));
    const approvedPoll = await pollApproved();
    expect(approvedPoll.status).toBe("approved");
    expect(approvedPoll.challenge).toEqual(expect.any(String));
    expect((await pollApproved()).challenge).toBe(approvedPoll.challenge);

    const linkProof = (signer: NodeCrypto.KeyObject, publicPem: string, challenge: string) => {
      const nowSec = Math.floor(Date.now() / 1000);
      return signEdDsaJwt(signer, RELAY_LINK_PROOF_TYP, {
        iss: `t3-env:${envId}`,
        aud: baseUrl,
        sub: envId,
        jti: NodeCrypto.randomUUID(),
        iat: nowSec,
        exp: nowSec + 120,
        challenge,
        environmentId: envId,
        environmentPublicKey: publicPem.trim(),
        descriptor: {
          environmentId: envId,
          label: "NAS",
          platform: { os: "linux", arch: "x64" },
        },
        endpoint: {
          httpBaseUrl: "http://127.0.0.1:3773",
          wsBaseUrl: "ws://127.0.0.1:3773",
          providerKind: "t3_relay",
        },
        origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
        scopes: ["agent_activity_notifications", "managed_tunnels"],
      });
    };

    // Someone else's key cannot spend the approval.
    const intruder = NodeCrypto.generateKeyPairSync("ed25519");
    const intruderPem = intruder.publicKey.export({ type: "spki", format: "pem" }).toString();
    const hijack = await postHost(
      `/v1/host-requests/${created.requestId}/link`,
      linkProof(intruder.privateKey, intruderPem, approvedPoll.challenge!),
    );
    expect(hijack.status).toBe(400);
    expect(decodeError(await hijack.json())).toMatchObject({ reason: "key_mismatch" });

    const linkRes = await postHost(
      `/v1/host-requests/${created.requestId}/link`,
      linkProof(envKeys.privateKey, envPublicPem, approvedPoll.challenge!),
    );
    expect(linkRes.status).toBe(200);
    const linked = decodeLinkResponse(await linkRes.json());
    expect(linked.environmentId).toBe(envId);
    expect(linked.endpoint.httpBaseUrl).toBe(`${baseUrl}/e/${envId}`);
    const adminEnvs = (await (await client(adminToken, "/v1/environments")).json()) as {
      environments: Array<{ environmentId: string }>;
    };
    expect(adminEnvs.environments.map((env) => env.environmentId)).toContain(envId);

    // The approval is spent: linking again conflicts, the poll reports `linked`, the list is empty.
    const relink = await postHost(
      `/v1/host-requests/${created.requestId}/link`,
      linkProof(envKeys.privateKey, envPublicPem, approvedPoll.challenge!),
    );
    expect(relink.status).toBe(409);
    expect(await pollApproved()).toMatchObject({ status: "linked", challenge: null });
    expect(
      (
        (await (await client(adminToken, "/v1/client/host-requests")).json()) as {
          requests: unknown[];
        }
      ).requests,
    ).toEqual([]);

    // A new request can be rejected, and a cancelled one cannot be approved.
    const second = decodeHostView(
      await (await postHost("/v1/host-requests", hostProof(createClaims))).json(),
    );
    expect(second.requestId).not.toBe(created.requestId);
    const rejectRes = await client(
      adminToken,
      `/v1/client/host-requests/${second.requestId}/reject`,
      {},
    );
    expect(await rejectRes.json()).toMatchObject({ status: "rejected" });
    const third = decodeHostView(
      await (await postHost("/v1/host-requests", hostProof(createClaims))).json(),
    );
    const cancelled = decodeHostView(
      await (
        await postHost(
          `/v1/host-requests/${third.requestId}/cancel`,
          hostProof({ action: "cancel", requestId: third.requestId }),
        )
      ).json(),
    );
    expect(cancelled.status).toBe("cancelled");
    const lateApprove = await client(
      adminToken,
      `/v1/client/host-requests/${third.requestId}/approve`,
      { hostKeyThumbprint: thumbprint },
    );
    expect(lateApprove.status).toBe(409);

    // A proof for another relay is refused.
    const nowSec = Math.floor(Date.now() / 1000);
    const foreign = signEdDsaJwt(envKeys.privateKey, RELAY_HOST_REQUEST_TYP, {
      iss: `t3-env:${envId}`,
      aud: "https://other-relay.example",
      sub: envId,
      jti: NodeCrypto.randomUUID(),
      iat: nowSec,
      exp: nowSec + 300,
      environmentId: envId,
      environmentPublicKey: envPublicPem.trim(),
      ...createClaims,
    });
    expect((await postHost("/v1/host-requests", foreign)).status).toBe(400);
  });
});
