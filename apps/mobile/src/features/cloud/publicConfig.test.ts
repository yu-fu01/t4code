import { describe, expect, it, vi } from "vite-plus/test";

import { resolveCloudPublicConfig } from "./publicConfig";

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      extra: {},
    },
  },
}));

const activeServerUrl = vi.hoisted(() => ({ current: null as string | null }));

vi.mock("./selfHostedAuth", () => ({
  mobileSelfHostedSessionManager: {
    getActiveServerUrl: () => activeServerUrl.current,
  },
}));

describe("resolveCloudPublicConfig", () => {
  it("accepts HTTP/HTTPS self-hosted relay URLs and rejects invalid schemes", () => {
    activeServerUrl.current = null;
    expect(
      resolveCloudPublicConfig({
        clerk: { publishableKey: "pk_test_example", jwtTemplate: "t3-relay" },
        relay: { url: "http://relay.example.test:8787/" },
      }),
    ).toEqual({
      clerk: {
        publishableKey: "pk_test_example",
        jwtTemplate: "t3-relay",
      },
      relay: {
        url: "http://relay.example.test:8787",
      },
      observability: {
        tracesUrl: null,
        tracesDataset: null,
        tracesToken: null,
      },
    });

    expect(
      resolveCloudPublicConfig({
        relay: { url: "ftp://relay.example.test" },
      }).relay.url,
    ).toBeNull();

    activeServerUrl.current = "http://198.51.100.20:8787";
    expect(resolveCloudPublicConfig({}).relay.url).toBe("http://198.51.100.20:8787");
    activeServerUrl.current = null;
  });
});
