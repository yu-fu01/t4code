// oxlint-disable effecttsgo/node-builtin-import -- Self-hosted relay/auth module runs directly on standard Node/Web APIs outside Effect runtime.
import * as NodeCrypto from "node:crypto";
import { describe, expect, it } from "vite-plus/test";
import { createFcmSender } from "./fcm.ts";

describe("FCM HTTP v1 sender", () => {
  it("reports disabled cleanly when no service account is configured", async () => {
    const sender = createFcmSender(null);
    expect(sender.enabled).toBe(false);
    const result = await sender.send({
      token: "fcm-tok",
      packageName: "com.example.t4code",
      data: { t3_kind: "agent_activity" },
      alert: true,
    });
    expect(result).toEqual({
      ok: false,
      unregistered: false,
      status: null,
      reason: "fcm_not_configured",
    });
  });

  it("exchanges RS256 OAuth assertion, caches access token, and flags UNREGISTERED tokens", async () => {
    const rsa = NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const privateKeyPem = rsa.privateKey.export({ type: "pkcs8", format: "pem" }).toString("utf8");

    const calls: Array<{ url: string; body: string }> = [];
    let fcmAttempts = 0;
    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const body = typeof init?.body === "string" ? init.body : "";
      calls.push({ url, body });
      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: "ya29.test-token" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      fcmAttempts++;
      if (fcmAttempts === 1) {
        return new Response(JSON.stringify({ name: "projects/t4-demo/messages/1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          error: {
            status: "NOT_FOUND",
            details: [{ errorCode: "UNREGISTERED" }],
          },
        }),
        { status: 404, headers: { "content-type": "application/json" } },
      );
    };

    const sender = createFcmSender(
      {
        projectId: "t4-demo",
        clientEmail: "relay@t4-demo.iam.gserviceaccount.com",
        privateKey: privateKeyPem,
      },
      mockFetch,
    );
    expect(sender.enabled).toBe(true);

    const first = await sender.send({
      token: "fcm-device-token",
      packageName: "com.example.t4code",
      data: { t3_kind: "agent_activity", alert_title: "Done" },
      alert: true,
    });
    expect(first).toEqual({ ok: true, unregistered: false, status: 200, reason: null });

    const second = await sender.send({
      token: "stale-fcm-token",
      packageName: "com.example.t4code",
      data: { t3_kind: "agent_activity" },
      alert: false,
    });
    expect(second).toEqual({ ok: false, unregistered: true, status: 404, reason: "unregistered" });

    // OAuth token was requested once and reused for the second send
    expect(calls.filter((c) => c.url === "https://oauth2.googleapis.com/token")).toHaveLength(1);
    expect(calls.filter((c) => c.url.includes("fcm.googleapis.com"))).toHaveLength(2);
  });
});
