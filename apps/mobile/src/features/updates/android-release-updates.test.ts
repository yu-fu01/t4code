import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../../state/atom-registry";
import {
  androidReleaseUpdateAtom,
  checkAndroidReleaseUpdate,
  compareReleaseVersions,
  downloadAndInstallAndroidRelease,
  fetchLatestAndroidRelease,
  isNewerAndroidRelease,
  parseAndroidLatestManifest,
  type AndroidReleaseInfo,
} from "./android-release-updates";

vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  AppState: {
    currentState: "active",
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
  },
}));

vi.mock("expo-application", () => ({
  nativeBuildVersion: "7",
}));

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      version: "2.5.0.1",
      extra: {
        release: {
          repository: "yu-fu01/t4code",
          releaseVersion: "0.1.15-t4.1",
        },
      },
    },
  },
}));

vi.mock("expo-linking", () => ({
  openURL: vi.fn(async () => {}),
}));

vi.mock("../../state/preferences", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    mobilePreferencesAtom: Atom.make({ _tag: "Initial", waiting: false }),
    saveMobilePreferences: { label: "mock" },
  };
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("android release version comparison", () => {
  it("compares -t4.N prerelease suffixes numerically", () => {
    expect(compareReleaseVersions("0.1.15-t4.2", "0.1.15-t4.1")).toBeGreaterThan(0);
    expect(compareReleaseVersions("0.1.15-t4.10", "0.1.15-t4.2")).toBeGreaterThan(0);
    expect(compareReleaseVersions("0.1.16-t4.1", "0.1.15-t4.9")).toBeGreaterThan(0);
    expect(compareReleaseVersions("0.1.15-t4.1", "0.1.15-t4.1")).toBe(0);
  });

  it("compares 4-part mobile version strings numerically", () => {
    expect(compareReleaseVersions("2.5.0.2", "2.5.0.1")).toBeGreaterThan(0);
    expect(compareReleaseVersions("2.5.0.10", "2.5.0.2")).toBeGreaterThan(0);
    expect(compareReleaseVersions("2.5.0.1", "2.5.0.1")).toBe(0);
  });

  it("determines whether a remote Android release is newer than local", () => {
    const local = { version: "2.5.0.1", versionCode: 7, releaseVersion: "0.1.15-t4.1" };
    // Higher versionCode always wins.
    expect(
      isNewerAndroidRelease(
        { version: "2.5.0.1", versionCode: 8, releaseVersion: "0.1.15-t4.1" },
        local,
      ),
    ).toBe(true);
    // Lower versionCode never downgrades.
    expect(
      isNewerAndroidRelease(
        { version: "2.6.0.0", versionCode: 6, releaseVersion: "0.1.16-t4.1" },
        local,
      ),
    ).toBe(false);
    // Same versionCode falls back to mobile version or T4 releaseVersion.
    expect(
      isNewerAndroidRelease(
        { version: "2.5.0.1", versionCode: 7, releaseVersion: "0.1.15-t4.2" },
        local,
      ),
    ).toBe(true);
    expect(
      isNewerAndroidRelease(
        { version: "2.5.0.1", versionCode: 7, releaseVersion: "0.1.15-t4.1" },
        local,
      ),
    ).toBe(false);
  });
});

describe("parseAndroidLatestManifest", () => {
  it("parses valid android-latest.json and rejects unsafe URLs", () => {
    const valid = parseAndroidLatestManifest(
      {
        tag: "v0.1.15-t4.2",
        releaseVersion: "0.1.15-t4.2",
        version: "2.5.0.2",
        versionCode: 8,
        apkFileName: "T4-Code-0.1.15-t4.2-arm64-v8a.apk",
        apkUrl:
          "https://github.com/yu-fu01/t4code/releases/download/v0.1.15-t4.2/T4-Code-0.1.15-t4.2-arm64-v8a.apk",
        releaseUrl: "https://github.com/yu-fu01/t4code/releases/tag/v0.1.15-t4.2",
        sha256: "a".repeat(64),
        size: 80_000_000,
      },
      "yu-fu01/t4code",
    );
    expect(valid).toMatchObject({
      tag: "v0.1.15-t4.2",
      releaseVersion: "0.1.15-t4.2",
      version: "2.5.0.2",
      versionCode: 8,
      sha256: "a".repeat(64),
    });

    const unsafe = parseAndroidLatestManifest(
      {
        tag: "v0.1.15-t4.2",
        apkFileName: "app.apk",
        apkUrl: "http://evil.example/app.apk",
      },
      "yu-fu01/t4code",
    );
    expect(unsafe).toBeNull();
  });
});

describe("fetchLatestAndroidRelease", () => {
  it("uses android-latest.json fast path and fetches release notes", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/releases/latest/download/android-latest.json")) {
        return jsonResponse({
          tag: "v0.1.15-t4.2",
          releaseVersion: "0.1.15-t4.2",
          version: "2.5.0.2",
          versionCode: 8,
          apkFileName: "T4-Code-0.1.15-t4.2-arm64-v8a.apk",
          sha256: "b".repeat(64),
        });
      }
      if (url.includes("/releases/tags/v0.1.15-t4.2")) {
        return jsonResponse({ body: "Fixed Android updates" });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const release = await fetchLatestAndroidRelease("yu-fu01/t4code", { fetchImpl });
    expect(release).toMatchObject({
      tag: "v0.1.15-t4.2",
      versionCode: 8,
      sha256: "b".repeat(64),
      notes: "Fixed Android updates",
    });
  });

  it("falls back to scanning recent releases when the latest release is desktop-only", async () => {
    const checksum = "c".repeat(64);
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/releases/latest/download/android-latest.json")) {
        return new Response("not found", { status: 404 });
      }
      if (url.includes("/repos/yu-fu01/t4code/releases?per_page=10")) {
        return jsonResponse([
          {
            tag_name: "v0.1.15-t4.3",
            draft: false,
            prerelease: false,
            assets: [
              {
                name: "T4-Code-0.1.15-t4.3-x64.exe",
                browser_download_url:
                  "https://github.com/yu-fu01/t4code/releases/download/v0.1.15-t4.3/T4-Code-0.1.15-t4.3-x64.exe",
              },
            ],
          },
          {
            tag_name: "v0.1.15-t4.2",
            draft: false,
            prerelease: false,
            html_url: "https://github.com/yu-fu01/t4code/releases/tag/v0.1.15-t4.2",
            body: "Android release notes",
            assets: [
              {
                name: "T4-Code-0.1.15-t4.2-arm64-v8a.apk",
                browser_download_url:
                  "https://github.com/yu-fu01/t4code/releases/download/v0.1.15-t4.2/T4-Code-0.1.15-t4.2-arm64-v8a.apk",
                size: 75_000_000,
              },
              {
                name: "SHA256SUMS",
                browser_download_url:
                  "https://github.com/yu-fu01/t4code/releases/download/v0.1.15-t4.2/SHA256SUMS",
              },
            ],
          },
        ]);
      }
      if (url.endsWith("/SHA256SUMS")) {
        return new Response(`${checksum}  T4-Code-0.1.15-t4.2-arm64-v8a.apk\n`, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const release = await fetchLatestAndroidRelease("yu-fu01/t4code", { fetchImpl });
    expect(release).toMatchObject({
      tag: "v0.1.15-t4.2",
      releaseVersion: "0.1.15-t4.2",
      apkFileName: "T4-Code-0.1.15-t4.2-arm64-v8a.apk",
      sha256: checksum,
      notes: "Android release notes",
    });
  });
});

describe("downloadAndInstallAndroidRelease", () => {
  const sampleRelease: AndroidReleaseInfo = {
    tag: "v0.1.15-t4.2",
    releaseVersion: "0.1.15-t4.2",
    version: "2.5.0.2",
    versionCode: 8,
    apkFileName: "T4-Code-0.1.15-t4.2-arm64-v8a.apk",
    apkUrl:
      "https://github.com/yu-fu01/t4code/releases/download/v0.1.15-t4.2/T4-Code-0.1.15-t4.2-arm64-v8a.apk",
    releaseUrl: "https://github.com/yu-fu01/t4code/releases/tag/v0.1.15-t4.2",
    sha256: "d".repeat(64),
    size: 50_000_000,
    publishedAt: null,
    notes: null,
  };

  beforeEach(() => {
    appAtomRegistry.set(androidReleaseUpdateAtom, {
      status: "idle",
      availableRelease: null,
      downloadPercent: null,
      checkedAt: null,
      error: null,
    });
  });

  it("verifies SHA-256 and opens the APK installer when hash matches", async () => {
    const remove = vi.fn();
    const openApkInstaller = vi.fn(async () => {});
    const ok = await downloadAndInstallAndroidRelease(sampleRelease, {
      downloadApk: async (_url, _name, onProgress) => {
        onProgress(50);
        onProgress(100);
        return { uri: "file:///cache/app.apk", remove };
      },
      sha256File: async () => "d".repeat(64),
      openApkInstaller,
    });

    expect(ok).toBe(true);
    expect(remove).not.toHaveBeenCalled();
    expect(openApkInstaller).toHaveBeenCalledWith("file:///cache/app.apk");
  });

  it("deletes the downloaded APK and refuses to install on SHA-256 mismatch", async () => {
    const remove = vi.fn();
    const openApkInstaller = vi.fn(async () => {});
    const ok = await downloadAndInstallAndroidRelease(sampleRelease, {
      downloadApk: async () => ({ uri: "file:///cache/corrupt.apk", remove }),
      sha256File: async () => "e".repeat(64),
      openApkInstaller,
    });

    expect(ok).toBe(false);
    expect(remove).toHaveBeenCalledOnce();
    expect(openApkInstaller).not.toHaveBeenCalled();
    expect(appAtomRegistry.get(androidReleaseUpdateAtom).status).toBe("error");
    expect(appAtomRegistry.get(androidReleaseUpdateAtom).error).toContain("SHA-256");
  });

  it("fails silently in background checks without setting error status", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("network offline");
    }) as unknown as typeof fetch;

    const state = await checkAndroidReleaseUpdate({ silent: true, fetchImpl });
    expect(state.status).toBe("idle");
    expect(state.error).toBeNull();
  });
});
