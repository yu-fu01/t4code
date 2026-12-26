import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import { parseChecksums } from "@t3tools/shared/cliRelease";
import * as Application from "expo-application";
import Constants from "expo-constants";
import * as Linking from "expo-linking";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { getMessages, msg } from "gt-react-native";
import { AppState, Platform } from "react-native";

import { beginForegroundHandoff } from "../../lib/foreground-handoff";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";

export const DEFAULT_ANDROID_RELEASE_REPOSITORY = "yu-fu01/t4code";
const ANDROID_UPDATE_CACHE_DIRECTORY = "t4-app-updates";
const ANDROID_APK_MIME_TYPE = "application/vnd.android.package-archive";
const AUTO_CHECK_STARTUP_DELAY_MS = 15_000;
const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const GITHUB_REPOSITORY_PATTERN = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i;

export interface AndroidReleaseInfo {
  readonly tag: string;
  readonly releaseVersion: string;
  readonly version: string | null;
  readonly versionCode: number | null;
  readonly apkFileName: string;
  readonly apkUrl: string;
  readonly releaseUrl: string;
  readonly sha256: string | null;
  readonly size: number | null;
  readonly publishedAt: string | null;
  readonly notes: string | null;
}

export interface LocalAndroidAppInfo {
  readonly repository: string;
  readonly version: string;
  readonly versionCode: number | null;
  readonly releaseVersion: string | null;
}

export type AndroidReleaseUpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "up-to-date"
  | "downloading"
  | "verifying"
  | "installing"
  | "error";

export interface AndroidReleaseUpdateState {
  readonly status: AndroidReleaseUpdateStatus;
  readonly availableRelease: AndroidReleaseInfo | null;
  readonly downloadPercent: number | null;
  readonly checkedAt: number | null;
  readonly error: string | null;
}

const INITIAL_UPDATE_STATE: AndroidReleaseUpdateState = {
  status: "idle",
  availableRelease: null,
  downloadPercent: null,
  checkedAt: null,
  error: null,
};

export const androidReleaseUpdateAtom = Atom.make<AndroidReleaseUpdateState>(
  INITIAL_UPDATE_STATE,
).pipe(Atom.keepAlive, Atom.withLabel("mobile:android-release-update"));

function normalizeRepository(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? "";
  return GITHUB_REPOSITORY_PATTERN.test(trimmed) ? trimmed : DEFAULT_ANDROID_RELEASE_REPOSITORY;
}

function isSafeHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

export function getLocalAndroidAppInfo(): LocalAndroidAppInfo {
  const extra = Constants.expoConfig?.extra as
    | {
        readonly release?: {
          readonly repository?: string;
          readonly releaseVersion?: string;
        };
      }
    | undefined;
  const rawBuild = Application.nativeBuildVersion;
  const parsedBuild = rawBuild ? Number.parseInt(rawBuild, 10) : Number.NaN;
  return {
    repository: normalizeRepository(extra?.release?.repository),
    version: Constants.expoConfig?.version ?? "0.0.0",
    versionCode: Number.isInteger(parsedBuild) && parsedBuild > 0 ? parsedBuild : null,
    releaseVersion: extra?.release?.releaseVersion?.trim() || null,
  };
}

function parseDottedNumbers(value: string): ReadonlyArray<number> | null {
  const normalized = value.trim().replace(/^v/, "").split(/[+-]/, 1)[0] ?? "";
  if (!/^\d+(?:\.\d+)*$/.test(normalized)) return null;
  return normalized.split(".").map((part) => Number.parseInt(part, 10));
}

/**
 * Compares 3-part semver strings (including `-t4.N` prerelease suffixes) and
 * 4-part mobile versions like `2.5.0.1` vs `2.5.0.10`.
 */
export function compareReleaseVersions(left: string, right: string): number {
  const leftSemver = parseSemver(left);
  const rightSemver = parseSemver(right);
  if (leftSemver && rightSemver) {
    return compareSemverVersions(left, right);
  }
  const leftNums = parseDottedNumbers(left);
  const rightNums = parseDottedNumbers(right);
  if (leftNums && rightNums) {
    const length = Math.max(leftNums.length, rightNums.length);
    for (let index = 0; index < length; index += 1) {
      const a = leftNums[index] ?? 0;
      const b = rightNums[index] ?? 0;
      if (a !== b) return a - b;
    }
    return 0;
  }
  return compareSemverVersions(left, right);
}

export function isNewerAndroidRelease(
  remote: Pick<AndroidReleaseInfo, "releaseVersion" | "version" | "versionCode">,
  local: Pick<LocalAndroidAppInfo, "releaseVersion" | "version" | "versionCode">,
): boolean {
  if (remote.versionCode !== null && local.versionCode !== null) {
    if (remote.versionCode > local.versionCode) return true;
    if (remote.versionCode < local.versionCode) return false;
  }
  if (remote.version && compareReleaseVersions(remote.version, local.version) > 0) {
    return true;
  }
  if (
    local.releaseVersion &&
    compareReleaseVersions(remote.releaseVersion, local.releaseVersion) > 0
  ) {
    return true;
  }
  return false;
}

export function androidReleaseVersionKey(
  release: Pick<AndroidReleaseInfo, "tag" | "releaseVersion" | "versionCode">,
): string {
  return release.versionCode !== null
    ? `${release.tag}#${release.versionCode}`
    : release.tag || release.releaseVersion;
}

export function androidReleaseDisplayVersion(
  release: Pick<AndroidReleaseInfo, "releaseVersion" | "version" | "versionCode">,
): string {
  if (release.version && release.version !== release.releaseVersion) {
    return `${release.releaseVersion} (${release.version})`;
  }
  return release.releaseVersion;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asPositiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function normalizeSha256(value: unknown): string | null {
  const str = asNonEmptyString(value);
  return str && SHA256_HEX_PATTERN.test(str) ? str.toLowerCase() : null;
}

const ANDROID_ABI =
  Constants.expoConfig?.extra?.release?.androidAbi === "x86_64" ? "x86_64" : "arm64-v8a";
const ANDROID_MANIFEST =
  ANDROID_ABI === "x86_64" ? "android-latest-x86_64.json" : "android-latest.json";

function matchesAndroidAbi(name: string): boolean {
  return name.endsWith(`-${ANDROID_ABI}.apk`) || /-(universal|arm64-v8a-x86_64)\.apk$/i.test(name);
}

export function parseAndroidLatestManifest(
  raw: unknown,
  repository: string,
): AndroidReleaseInfo | null {
  if (typeof raw !== "object" || raw === null) return null;
  const data = raw as Record<string, unknown>;
  const tag = asNonEmptyString(data.tag);
  const apkFileName = asNonEmptyString(data.apkFileName);
  const releaseVersion = asNonEmptyString(data.releaseVersion) ?? tag?.replace(/^v/, "") ?? null;
  if (!tag || !apkFileName || !releaseVersion) return null;
  if (!matchesAndroidAbi(apkFileName)) return null;

  const fallbackApkUrl = `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(apkFileName)}`;
  const fallbackReleaseUrl = `https://github.com/${repository}/releases/tag/${encodeURIComponent(tag)}`;
  const apkUrl = asNonEmptyString(data.apkUrl) ?? fallbackApkUrl;
  const releaseUrl = asNonEmptyString(data.releaseUrl) ?? fallbackReleaseUrl;
  if (!isSafeHttpsUrl(apkUrl) || !isSafeHttpsUrl(releaseUrl)) return null;

  return {
    tag,
    releaseVersion,
    version: asNonEmptyString(data.version),
    versionCode: asPositiveInteger(data.versionCode),
    apkFileName,
    apkUrl,
    releaseUrl,
    sha256: normalizeSha256(data.sha256),
    size: asPositiveInteger(data.size),
    publishedAt: asNonEmptyString(data.publishedAt),
    notes: asNonEmptyString(data.notes),
  };
}

interface GitHubReleaseAsset {
  readonly name?: unknown;
  readonly browser_download_url?: unknown;
  readonly size?: unknown;
}

interface GitHubReleaseEntry {
  readonly tag_name?: unknown;
  readonly draft?: unknown;
  readonly prerelease?: unknown;
  readonly html_url?: unknown;
  readonly body?: unknown;
  readonly published_at?: unknown;
  readonly assets?: unknown;
}

function selectPreferredApkAsset(
  assets: ReadonlyArray<GitHubReleaseAsset>,
): { readonly name: string; readonly url: string; readonly size: number | null } | null {
  const apks = assets.flatMap((asset) => {
    const name = asNonEmptyString(asset.name);
    const url = asNonEmptyString(asset.browser_download_url);
    if (!name || !url || !name.toLowerCase().endsWith(".apk") || !isSafeHttpsUrl(url)) return [];
    return [{ name, url, size: asPositiveInteger(asset.size) }];
  });
  return (
    apks.find((asset) => asset.name.endsWith(`-${ANDROID_ABI}.apk`)) ??
    apks.find((asset) => matchesAndroidAbi(asset.name)) ??
    null
  );
}

export async function fetchLatestAndroidRelease(
  repository: string,
  options: {
    readonly fetchImpl?: typeof fetch;
    readonly signal?: AbortSignal;
  } = {},
): Promise<AndroidReleaseInfo | null> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const repo = normalizeRepository(repository);

  // Fast path: public redirect avoids GitHub's anonymous REST API rate limit.
  const manifestUrl = `https://github.com/${repo}/releases/latest/download/${ANDROID_MANIFEST}`;
  const manifestResponse = await fetchImpl(manifestUrl, {
    signal: options.signal,
    headers: { Accept: "application/json" },
  });
  if (manifestResponse.ok) {
    const parsed = parseAndroidLatestManifest(await manifestResponse.json(), repo);
    if (parsed) {
      const notes =
        parsed.notes ??
        (await fetchReleaseNotesQuietly(repo, parsed.tag, fetchImpl, options.signal));
      return notes ? { ...parsed, notes } : parsed;
    }
  } else if (manifestResponse.status !== 404) {
    throw new Error(
      (await getMessages())(
        msg`Could not check releases (${{ status: manifestResponse.status }}). Try again.`,
      ),
    );
  }

  // Fallback: scan recent non-draft, non-prerelease releases so desktop-only releases do not hide the latest APK.
  const apiUrl = `https://api.github.com/repos/${repo}/releases?per_page=10`;
  const apiResponse = await fetchImpl(apiUrl, {
    signal: options.signal,
    headers: { Accept: "application/vnd.github+json" },
  });
  if (!apiResponse.ok) {
    throw new Error(
      (await getMessages())(
        msg`Could not check releases (${{ status: apiResponse.status }}). Try again.`,
      ),
    );
  }
  const releases = (await apiResponse.json()) as unknown;
  if (!Array.isArray(releases)) return null;

  for (const entry of releases as ReadonlyArray<GitHubReleaseEntry>) {
    if (entry.draft === true || entry.prerelease === true) continue;
    const tag = asNonEmptyString(entry.tag_name);
    if (!tag) continue;
    const assets = Array.isArray(entry.assets)
      ? (entry.assets as ReadonlyArray<GitHubReleaseAsset>)
      : [];

    const manifestAsset = assets.find((asset) => asNonEmptyString(asset.name) === ANDROID_MANIFEST);
    const manifestAssetUrl = asNonEmptyString(manifestAsset?.browser_download_url);
    if (manifestAssetUrl && isSafeHttpsUrl(manifestAssetUrl)) {
      const assetRes = await fetchImpl(manifestAssetUrl, {
        signal: options.signal,
        headers: { Accept: "application/json" },
      }).catch(() => null);
      if (assetRes?.ok) {
        const parsed = parseAndroidLatestManifest(await assetRes.json(), repo);
        if (parsed) {
          const bodyNotes = asNonEmptyString(entry.body);
          return bodyNotes && !parsed.notes ? { ...parsed, notes: bodyNotes } : parsed;
        }
      }
    }

    const apk = selectPreferredApkAsset(assets);
    if (!apk) continue;

    let sha256: string | null = null;
    const checksumAsset = assets.find((asset) => asNonEmptyString(asset.name) === "SHA256SUMS");
    const checksumUrl = asNonEmptyString(checksumAsset?.browser_download_url);
    if (checksumUrl && isSafeHttpsUrl(checksumUrl)) {
      const checksumRes = await fetchImpl(checksumUrl, { signal: options.signal }).catch(
        () => null,
      );
      if (checksumRes?.ok) {
        sha256 = parseChecksums(await checksumRes.text()).get(apk.name) ?? null;
      }
    }

    const releaseUrl =
      asNonEmptyString(entry.html_url) ??
      `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`;
    if (!isSafeHttpsUrl(releaseUrl)) continue;

    return {
      tag,
      releaseVersion: tag.replace(/^v/, ""),
      version: null,
      versionCode: null,
      apkFileName: apk.name,
      apkUrl: apk.url,
      releaseUrl,
      sha256,
      size: apk.size,
      publishedAt: asNonEmptyString(entry.published_at),
      notes: asNonEmptyString(entry.body),
    };
  }

  return null;
}

async function fetchReleaseNotesQuietly(
  repository: string,
  tag: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const res = await fetchImpl(
      `https://api.github.com/repos/${repository}/releases/tags/${encodeURIComponent(tag)}`,
      { signal, headers: { Accept: "application/vnd.github+json" } },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { readonly body?: unknown };
    return asNonEmptyString(json.body);
  } catch {
    return null;
  }
}

export function getSkippedAndroidUpdateVersion(): string | null {
  const result = appAtomRegistry.get(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(result)) return null;
  const skipped = result.value.skippedAndroidUpdateVersion?.trim();
  return skipped ? skipped : null;
}

export async function skipAndroidReleaseVersion(versionKey: string): Promise<void> {
  await runAtomCommand(
    appAtomRegistry,
    saveMobilePreferences,
    { skippedAndroidUpdateVersion: versionKey },
    { reportFailure: false },
  );
}

export async function clearSkippedAndroidReleaseVersion(): Promise<void> {
  await runAtomCommand(
    appAtomRegistry,
    saveMobilePreferences,
    { skippedAndroidUpdateVersion: "" },
    { reportFailure: false },
  );
}

export function isAndroidReleaseSkipped(release: AndroidReleaseInfo | null): boolean {
  if (!release) return false;
  const skipped = getSkippedAndroidUpdateVersion();
  return skipped !== null && skipped === androidReleaseVersionKey(release);
}

let inFlightCheck: Promise<AndroidReleaseUpdateState> | null = null;
let lastPromptedVersionKey: string | null = null;
let downloadInFlight = false;

export async function checkAndroidReleaseUpdate(
  options: {
    readonly silent?: boolean;
    readonly fetchImpl?: typeof fetch;
    readonly localInfo?: LocalAndroidAppInfo;
    readonly promptOnAvailable?: boolean;
  } = {},
): Promise<AndroidReleaseUpdateState> {
  if (Platform.OS !== "android") {
    return appAtomRegistry.get(androidReleaseUpdateAtom);
  }
  if (inFlightCheck) return inFlightCheck;

  const current = appAtomRegistry.get(androidReleaseUpdateAtom);
  if (
    current.status === "downloading" ||
    current.status === "verifying" ||
    current.status === "installing"
  ) {
    return current;
  }

  const run = (async (): Promise<AndroidReleaseUpdateState> => {
    const previous = appAtomRegistry.get(androidReleaseUpdateAtom);
    appAtomRegistry.set(androidReleaseUpdateAtom, {
      ...previous,
      status: "checking",
      error: null,
    });
    try {
      const local = options.localInfo ?? getLocalAndroidAppInfo();
      const remote = await fetchLatestAndroidRelease(local.repository, {
        fetchImpl: options.fetchImpl,
      });
      const checkedAt = Date.now();
      if (remote && isNewerAndroidRelease(remote, local)) {
        const next: AndroidReleaseUpdateState = {
          status: "available",
          availableRelease: remote,
          downloadPercent: null,
          checkedAt,
          error: null,
        };
        appAtomRegistry.set(androidReleaseUpdateAtom, next);
        if (options.promptOnAvailable && !isAndroidReleaseSkipped(remote)) {
          const versionKey = androidReleaseVersionKey(remote);
          if (lastPromptedVersionKey !== versionKey) {
            lastPromptedVersionKey = versionKey;
            void promptAndroidReleaseUpdate(remote);
          }
        }
        return next;
      }

      const next: AndroidReleaseUpdateState = {
        status: "up-to-date",
        availableRelease: null,
        downloadPercent: null,
        checkedAt,
        error: null,
      };
      appAtomRegistry.set(androidReleaseUpdateAtom, next);
      return next;
    } catch (cause) {
      const checkedAt = Date.now();
      if (options.silent) {
        const next: AndroidReleaseUpdateState =
          previous.availableRelease !== null
            ? { ...previous, status: "available", checkedAt, error: null }
            : { ...previous, status: "idle", checkedAt, error: null };
        appAtomRegistry.set(androidReleaseUpdateAtom, next);
        return next;
      }
      const message =
        cause instanceof Error && cause.message.trim().length > 0
          ? cause.message
          : (await getMessages())(
              msg("Could not check for updates. Check your connection and try again."),
            );
      const next: AndroidReleaseUpdateState = {
        ...previous,
        status: "error",
        checkedAt,
        error: message,
      };
      appAtomRegistry.set(androidReleaseUpdateAtom, next);
      return next;
    }
  })();

  inFlightCheck = run;
  try {
    return await run;
  } finally {
    if (inFlightCheck === run) inFlightCheck = null;
  }
}

async function promptAndroidReleaseUpdate(release: AndroidReleaseInfo): Promise<void> {
  const m = await getMessages();
  const Dialog = await import("../../components/ui/Dialog");
  const version = androidReleaseDisplayVersion(release);
  const summary = release.notes ? release.notes.replace(/\s+/g, " ").trim().slice(0, 220) : null;
  const detail = summary
    ? m(msg`Version ${{ version }} is available.\n\n${{ notes: summary }}`)
    : m(msg`Version ${{ version }} is available. Download and install the APK now?`);

  Dialog.alert(
    m(msg("Update available")),
    detail,
    [
      {
        text: m(msg("Skip this version")),
        style: "destructive",
        onPress: () => {
          void skipAndroidReleaseVersion(androidReleaseVersionKey(release));
        },
      },
      {
        text: m(msg("Later")),
        style: "cancel",
      },
      {
        text: m(msg("Update now")),
        onPress: () => {
          void downloadAndInstallAndroidRelease(release);
        },
      },
    ],
    { cancelable: true },
  );
}

export interface AndroidApkInstallerDeps {
  readonly downloadApk?: (
    url: string,
    fileName: string,
    onProgress: (percent: number) => void,
  ) => Promise<{ readonly uri: string; readonly remove: () => void }>;
  readonly sha256File?: (uri: string) => Promise<string | null>;
  readonly openApkInstaller?: (uri: string) => Promise<void>;
}

async function defaultDownloadApk(
  url: string,
  fileName: string,
  onProgress: (percent: number) => void,
): Promise<{ readonly uri: string; readonly remove: () => void }> {
  const { Directory, File, Paths } = await import("expo-file-system");
  const cacheDir = new Directory(Paths.cache, ANDROID_UPDATE_CACHE_DIRECTORY);
  cacheDir.create({ idempotent: true, intermediates: true });

  // Clean previous cached APKs so repeated updates never accumulate disk usage.
  try {
    for (const entry of cacheDir.list()) {
      entry.delete();
    }
  } catch {
    // Ignore stale cache cleanup failures.
  }

  const safeName = fileName.replace(/[^A-Za-z0-9._-]/g, "_");
  const destination = new File(cacheDir, safeName.endsWith(".apk") ? safeName : `${safeName}.apk`);
  let lastPercent = -1;
  await File.downloadFileAsync(url, destination, {
    idempotent: true,
    onProgress: ({ bytesWritten, totalBytes }) => {
      if (totalBytes <= 0) return;
      const percent = Math.min(100, Math.max(0, Math.floor((bytesWritten / totalBytes) * 100)));
      if (percent !== lastPercent) {
        lastPercent = percent;
        onProgress(percent);
      }
    },
  });
  return {
    uri: destination.uri,
    remove: () => {
      try {
        if (destination.exists) destination.delete();
      } catch {
        // Ignore cleanup failures.
      }
    },
  };
}

async function defaultSha256File(uri: string): Promise<string | null> {
  const { requireOptionalNativeModule } = await import("expo");
  const nativeControls = requireOptionalNativeModule<{
    readonly sha256File?: (fileUri: string) => Promise<string>;
  }>("T3NativeControls");
  if (!nativeControls || typeof nativeControls.sha256File !== "function") {
    return null;
  }
  return await nativeControls.sha256File(uri);
}

async function defaultOpenApkInstaller(uri: string): Promise<void> {
  const { requireNativeModule } = await import("expo");
  const endHandoff = beginForegroundHandoff();
  try {
    await requireNativeModule<{ openFile(fileUri: string, mimeType: string): Promise<void> }>(
      "T3NativeControls",
    ).openFile(uri, ANDROID_APK_MIME_TYPE);
  } finally {
    endHandoff();
  }
}

export async function downloadAndInstallAndroidRelease(
  release: AndroidReleaseInfo,
  deps: AndroidApkInstallerDeps = {},
): Promise<boolean> {
  if (Platform.OS !== "android" || downloadInFlight) return false;
  if (!isSafeHttpsUrl(release.apkUrl)) {
    appAtomRegistry.set(androidReleaseUpdateAtom, {
      ...appAtomRegistry.get(androidReleaseUpdateAtom),
      status: "error",
      availableRelease: release,
      downloadPercent: null,
      error: (await getMessages())(msg("The update download URL is invalid.")),
    });
    return false;
  }

  downloadInFlight = true;
  appAtomRegistry.set(androidReleaseUpdateAtom, {
    ...appAtomRegistry.get(androidReleaseUpdateAtom),
    status: "downloading",
    availableRelease: release,
    downloadPercent: 0,
    error: null,
  });

  const downloadApk = deps.downloadApk ?? defaultDownloadApk;
  const sha256File = deps.sha256File ?? defaultSha256File;
  const openApkInstaller = deps.openApkInstaller ?? defaultOpenApkInstaller;

  try {
    const downloaded = await downloadApk(release.apkUrl, release.apkFileName, (percent) => {
      const current = appAtomRegistry.get(androidReleaseUpdateAtom);
      if (current.status === "downloading") {
        appAtomRegistry.set(androidReleaseUpdateAtom, {
          ...current,
          downloadPercent: percent,
        });
      }
    });

    if (release.sha256) {
      appAtomRegistry.set(androidReleaseUpdateAtom, {
        ...appAtomRegistry.get(androidReleaseUpdateAtom),
        status: "verifying",
        downloadPercent: 100,
      });
      const actualHash = await sha256File(downloaded.uri);
      if (actualHash !== null && actualHash.toLowerCase() !== release.sha256.toLowerCase()) {
        downloaded.remove();
        throw new Error(
          (await getMessages())(
            msg("Downloaded APK failed SHA-256 verification. Please try again."),
          ),
        );
      }
    }

    appAtomRegistry.set(androidReleaseUpdateAtom, {
      ...appAtomRegistry.get(androidReleaseUpdateAtom),
      status: "installing",
      downloadPercent: 100,
    });
    await openApkInstaller(downloaded.uri);

    appAtomRegistry.set(androidReleaseUpdateAtom, {
      ...appAtomRegistry.get(androidReleaseUpdateAtom),
      status: "available",
      availableRelease: release,
      downloadPercent: null,
      error: null,
    });
    return true;
  } catch (cause) {
    const message =
      cause instanceof Error && cause.message.trim().length > 0
        ? cause.message
        : (await getMessages())(msg("Could not download or install the update. Try again."));
    appAtomRegistry.set(androidReleaseUpdateAtom, {
      ...appAtomRegistry.get(androidReleaseUpdateAtom),
      status: "error",
      availableRelease: release,
      downloadPercent: null,
      error: message,
    });
    return false;
  } finally {
    downloadInFlight = false;
  }
}

export async function openAndroidReleasePage(releaseUrl?: string | null): Promise<void> {
  const local = getLocalAndroidAppInfo();
  const fallback = `https://github.com/${local.repository}/releases`;
  const target = releaseUrl && isSafeHttpsUrl(releaseUrl) ? releaseUrl : fallback;
  await Linking.openURL(target);
}

export function isAndroidReleaseUpdateSupported(): boolean {
  return Platform.OS === "android";
}

export function installAndroidReleaseUpdateChecks(): () => void {
  if (Platform.OS !== "android" || (typeof __DEV__ !== "undefined" && __DEV__)) {
    return () => undefined;
  }

  let disposed = false;
  const triggerSilentCheck = () => {
    if (disposed) return;
    void checkAndroidReleaseUpdate({ silent: true, promptOnAvailable: true });
  };

  const startupTimer = setTimeout(triggerSilentCheck, AUTO_CHECK_STARTUP_DELAY_MS);
  const pollTimer = setInterval(triggerSilentCheck, AUTO_CHECK_INTERVAL_MS);

  const subscription = AppState.addEventListener("change", (state) => {
    if (state !== "active" || disposed) return;
    const { checkedAt } = appAtomRegistry.get(androidReleaseUpdateAtom);
    if (checkedAt === null || Date.now() - checkedAt >= AUTO_CHECK_INTERVAL_MS) {
      triggerSilentCheck();
    }
  });

  return () => {
    disposed = true;
    clearTimeout(startupTimer);
    clearInterval(pollTimer);
    subscription.remove();
  };
}
