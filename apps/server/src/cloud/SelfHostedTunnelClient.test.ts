// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-fetch -- Self-hosted relay/auth module runs directly on standard Node/Web APIs outside Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { RELAY_LINK_PROOF_TYP } from "@t3tools/shared/relayJwt";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { loadRelayServerConfig } from "../../../relay/src/config.ts";
import { signEdDsaJwt } from "../../../relay/src/crypto.ts";
import { createRelayServer, type RunningRelayServer } from "../../../relay/src/server.ts";
import { SelfHostedTunnelClient } from "./SelfHostedTunnelClient.ts";

describe("SelfHostedTunnelClient end-to-end with t4-relay", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn();
    }
  });

  it("tunnels HTTP and WebSocket traffic from relay /e/:envId/* to local server", async () => {
    // 1. Start a local target HTTP + WS server simulating apps/server
    const localServer = NodeHttp.createServer((req, res) => {
      const chunks: Array<Buffer> = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json", "x-local": "yes" });
        res.end(
          JSON.stringify({
            method: req.method,
            url: req.url,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      });
    });
    const localWss = new NodeWS.WebSocketServer({ server: localServer, path: "/ws" });
    localWss.on("connection", (ws, req) => {
      ws.on("message", (data, isBinary) => {
        if (isBinary) {
          ws.send(data, { binary: true });
        } else {
          ws.send(`local:${req.url}:${data.toString()}`);
        }
      });
    });
    await new Promise<void>((resolve) => localServer.listen(0, "127.0.0.1", () => resolve()));
    const localPort = (localServer.address() as NodeNet.AddressInfo).port;
    cleanups.push(async () => {
      localServer.closeAllConnections();
      await new Promise<void>((resolve) =>
        localWss.close(() => localServer.close(() => resolve())),
      );
    });

    // 2. Start real self-hosted relay
    const relay: RunningRelayServer = createRelayServer(
      loadRelayServerConfig({
        T4_RELAY_HOST: "127.0.0.1",
        T4_RELAY_PORT: "0",
        T4_RELAY_DB_PATH: ":memory:",
        T4_RELAY_ADMIN_USER: "dev",
        T4_RELAY_ADMIN_PASSWORD: "password123",
      }),
    );
    const { url: relayUrl } = await relay.start();
    cleanups.push(() => relay.stop());

    // 3. Authenticate and link the environment
    const login = (await (
      await fetch(`${relayUrl}/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "dev", password: "password123" }),
      })
    ).json()) as { accessToken: string };

    const { challenge } = (await (
      await fetch(`${relayUrl}/v1/client/environment-link-challenges`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${login.accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          notificationsEnabled: false,
          liveActivitiesEnabled: false,
          managedTunnelsEnabled: true,
        }),
      })
    ).json()) as { challenge: string };

    const envKeys = NodeCrypto.generateKeyPairSync("ed25519");
    const envId = "env-tunnel-e2e";
    // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- live relay JWT verification requires current epoch seconds
    const now = Math.floor(Date.now() / 1000);
    const proof = signEdDsaJwt(envKeys.privateKey, RELAY_LINK_PROOF_TYP, {
      iss: envId,
      aud: relayUrl,
      sub: envId,
      jti: NodeCrypto.randomUUID(),
      iat: now,
      exp: now + 120,
      challenge,
      environmentId: envId,
      environmentPublicKey: envKeys.publicKey.export({ type: "spki", format: "pem" }).toString(),
      descriptor: {
        environmentId: envId,
        label: "Dev Workstation",
        platform: { os: "linux", arch: "x64" },
      },
      endpoint: {
        httpBaseUrl: `http://127.0.0.1:${localPort}`,
        wsBaseUrl: `ws://127.0.0.1:${localPort}`,
        providerKind: "t3_relay",
      },
      origin: { localHttpHost: "127.0.0.1", localHttpPort: localPort },
      scopes: ["agent_activity_notifications", "managed_tunnels"],
    });

    const linked = (await (
      await fetch(`${relayUrl}/v1/client/environment-links`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${login.accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          proof,
          notificationsEnabled: false,
          liveActivitiesEnabled: false,
          managedTunnelsEnabled: true,
        }),
      })
    ).json()) as {
      endpoint: { httpBaseUrl: string; wsBaseUrl: string };
      endpointRuntime: { connectorToken: string };
    };

    // 4. Start the real SelfHostedTunnelClient
    let resolveConnected!: () => void;
    const connectedPromise = new Promise<void>((resolve) => {
      resolveConnected = resolve;
    });
    const client = new SelfHostedTunnelClient({
      relayUrl,
      environmentId: envId,
      connectorToken: linked.endpointRuntime.connectorToken,
      localHttpHost: "127.0.0.1",
      localHttpPort: localPort,
      onConnected: () => resolveConnected(),
    });
    cleanups.push(() => client.stop());
    client.start();
    await connectedPromise;
    expect(client.isConnected).toBe(true);

    // 5. Verify HTTP POST + query string through the relay tunnel
    const httpRes = await fetch(`${linked.endpoint.httpBaseUrl}/api/echo?foo=bar`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "hello from remote client",
    });
    expect(httpRes.status).toBe(200);
    expect(httpRes.headers.get("x-local")).toBe("yes");
    expect(await httpRes.json()).toEqual({
      method: "POST",
      url: "/api/echo?foo=bar",
      body: "hello from remote client",
    });

    // 6. Verify WebSocket text + binary frames through the relay tunnel
    const ws = new NodeWS.WebSocket(`${linked.endpoint.wsBaseUrl}/ws?ticket=abc`);
    cleanups.push(() => ws.close());
    const textMsg = await new Promise<string>((resolve, reject) => {
      ws.once("open", () => ws.send("ping-text"));
      ws.once("message", (data) => resolve(data.toString()));
      ws.once("error", reject);
    });
    expect(textMsg).toBe("local:/ws?ticket=abc:ping-text");

    const binPayload = Buffer.from([1, 2, 3, 250, 255]);
    const binReply = await new Promise<Buffer>((resolve, reject) => {
      ws.once("message", (data) => resolve(Buffer.from(data as Buffer)));
      ws.once("error", reject);
      ws.send(binPayload, { binary: true });
    });
    expect(binReply.equals(binPayload)).toBe(true);
  });

  it("keeps reconnecting after the relay rejects a tunnel handshake", async () => {
    const wss = new NodeWS.WebSocketServer({ noServer: true });
    let attempts = 0;
    const relay = NodeHttp.createServer();
    relay.on("upgrade", (req, socket, head) => {
      attempts += 1;
      if (attempts === 1) {
        socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
        return;
      }
      wss.handleUpgrade(req, socket, head, () => {});
    });
    await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", () => resolve()));
    const port = (relay.address() as NodeNet.AddressInfo).port;
    cleanups.push(async () => {
      for (const client of wss.clients) client.terminate();
      relay.closeAllConnections();
      await new Promise<void>((resolve) => wss.close(() => relay.close(() => resolve())));
    });

    const connected = Promise.withResolvers<void>();
    const client = new SelfHostedTunnelClient({
      relayUrl: `http://127.0.0.1:${port}`,
      environmentId: "env-1",
      connectorToken: "token",
      localHttpHost: "127.0.0.1",
      localHttpPort: 1,
      onConnected: () => connected.resolve(),
    });
    cleanups.push(() => client.stop());
    client.start();

    await connected.promise;
    expect(attempts).toBe(2);
  });
});
