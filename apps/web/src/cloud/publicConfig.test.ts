import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { hasCloudPublicConfig, resolveCloudPublicConfig } from "./publicConfig.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("self-hosted cloud publicConfig", () => {
  it("always enables self-hosted relay login without build-time Clerk keys", () => {
    expect(hasCloudPublicConfig()).toBe(true);
  });

  it("accepts both https domains and explicit http IP relay URLs from env", () => {
    vi.stubEnv("VITE_T3CODE_RELAY_URL", "http://203.0.113.10:8787/");
    expect(resolveCloudPublicConfig().relayUrl).toBe("http://203.0.113.10:8787");

    vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://relay.example.test/");
    expect(resolveCloudPublicConfig().relayUrl).toBe("https://relay.example.test");
  });
});
