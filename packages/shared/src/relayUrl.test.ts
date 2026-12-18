import { describe, expect, it } from "vite-plus/test";
import {
  extractRelayEnvironmentBasePath,
  isPlainHttpNonLocalUrl,
  isSelfHostedRelayUrl,
  joinBaseUrlPath,
  joinWsBaseUrlPath,
  normalizeEndpointBaseUrl,
  normalizePeerBaseUrl,
  normalizeSelfHostedRelayUrl,
  parseRelayServerUrlInput,
} from "./relayUrl.ts";

describe("relayUrl self-hosted helpers", () => {
  it("normalizes https, http, IP, custom port, and path prefixes", () => {
    expect(normalizeSelfHostedRelayUrl("https://relay.example.com/")).toBe(
      "https://relay.example.com",
    );
    expect(normalizeSelfHostedRelayUrl("http://203.0.113.10:8787/")).toBe(
      "http://203.0.113.10:8787",
    );
    expect(normalizeSelfHostedRelayUrl("https://example.com/t4-relay///")).toBe(
      "https://example.com/t4-relay",
    );
    expect(isSelfHostedRelayUrl("http://127.0.0.1:8787")).toBe(true);
    expect(normalizeSelfHostedRelayUrl("ftp://example.com")).toBeNull();
    expect(normalizeSelfHostedRelayUrl("https://user:pass@example.com")).toBeNull();
    expect(normalizeSelfHostedRelayUrl("https://example.com/?foo=1")).toBeNull();
  });

  it("parses user-entered relay server addresses with sensible default schemes", () => {
    expect(parseRelayServerUrlInput("relay.example.com")).toBe("https://relay.example.com");
    expect(parseRelayServerUrlInput("203.0.113.10:8787")).toBe("http://203.0.113.10:8787");
    expect(parseRelayServerUrlInput("https://203.0.113.10:8443")).toBe("https://203.0.113.10:8443");
    expect(parseRelayServerUrlInput("localhost:8787")).toBe("http://localhost:8787");
    expect(parseRelayServerUrlInput("")).toBeNull();
  });

  it("flags plain HTTP on public hosts while allowing loopback and private LAN", () => {
    expect(isPlainHttpNonLocalUrl("http://203.0.113.10:8787")).toBe(true);
    expect(isPlainHttpNonLocalUrl("https://203.0.113.10:8443")).toBe(false);
    expect(isPlainHttpNonLocalUrl("http://127.0.0.1:8787")).toBe(false);
    expect(isPlainHttpNonLocalUrl("http://192.168.1.20:8787")).toBe(false);
  });

  it("joins HTTP and WS base URLs while preserving path prefixes", () => {
    expect(joinBaseUrlPath("https://203.0.113.10:8443/e/env-1", "/api/auth/token")).toBe(
      "https://203.0.113.10:8443/e/env-1/api/auth/token",
    );
    expect(joinBaseUrlPath("https://host.example.com", "/api/descriptor")).toBe(
      "https://host.example.com/api/descriptor",
    );
    expect(normalizeEndpointBaseUrl("https://203.0.113.10:8443/e/env-1/")).toBe(
      "https://203.0.113.10:8443/e/env-1",
    );
    expect(joinWsBaseUrlPath("wss://203.0.113.10:8443/e/env-1").toString()).toBe(
      "wss://203.0.113.10:8443/e/env-1/ws",
    );
    expect(joinWsBaseUrlPath("wss://203.0.113.10:8443/e/env-1/ws").toString()).toBe(
      "wss://203.0.113.10:8443/e/env-1/ws",
    );
  });

  it("extracts relay environment base paths and normalizes peer base URLs", () => {
    expect(extractRelayEnvironmentBasePath("/e/env-1")).toBe("/e/env-1");
    expect(extractRelayEnvironmentBasePath("/e/env-1/mcp")).toBe("/e/env-1");
    expect(extractRelayEnvironmentBasePath("/t4-relay/e/env-1/oauth/mcp/token")).toBe(
      "/t4-relay/e/env-1",
    );
    expect(extractRelayEnvironmentBasePath("/e/env-1/e/env-2")).toBe("/e/env-1");
    expect(extractRelayEnvironmentBasePath("/e/")).toBe("");
    expect(extractRelayEnvironmentBasePath("/mcp")).toBe("");

    expect(normalizePeerBaseUrl("https://relay.example:443/e/env-1/")).toBe(
      "https://relay.example/e/env-1",
    );
    expect(normalizePeerBaseUrl("https://user:pass@relay.example/t4/e/env-1/mcp?a=1#b")).toBe(
      "https://relay.example/t4/e/env-1",
    );
    expect(normalizePeerBaseUrl("https://BOX.t3connect.example:443/mcp")).toBe(
      "https://box.t3connect.example",
    );
    expect(normalizePeerBaseUrl("https://box.example@other.example/x")).toBe(
      "https://other.example",
    );
    expect(normalizePeerBaseUrl("blob:https://relay.example/e/env-1")).toBeNull();
  });
});
