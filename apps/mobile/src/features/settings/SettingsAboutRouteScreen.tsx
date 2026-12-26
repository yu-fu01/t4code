import { useAtomValue } from "@effect/atom-react";
import { storeReviewUrl } from "@t3tools/client-runtime/app-store";
import { T, useGT } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import * as Application from "expo-application";
import Constants from "expo-constants";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ListActionRow as SettingsActionRow } from "../../components/ui/ListActionRow";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useDeadlinePassed } from "../../lib/clock";
import { mobilePreferencesAtom } from "../../state/preferences";
import { openStorePage, storePlatform, storeUpdateAtom } from "../app-store/storeUpdate";
import {
  androidReleaseDisplayVersion,
  androidReleaseUpdateAtom,
  androidReleaseVersionKey,
  checkAndroidReleaseUpdate,
  clearSkippedAndroidReleaseVersion,
  downloadAndInstallAndroidRelease,
  getLocalAndroidAppInfo,
  isAndroidReleaseUpdateSupported,
  openAndroidReleasePage,
  skipAndroidReleaseVersion,
} from "../updates/android-release-updates";
import {
  type AppUpdateCheckState,
  isAppUpdateCheckAvailable,
  registerHiddenUpdateTap,
  runAppUpdateCheck,
} from "../updates/app-updates";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsScreen } from "./components/SettingsScreen";

export function SettingsAboutRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();

  return (
    <SettingsScreen title={gt`About`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {isAndroidReleaseUpdateSupported() ? <AndroidReleaseUpdateSection /> : null}
        <AppSettingsSection />
      </ScrollView>
    </SettingsScreen>
  );
}

function AppSettingsSection() {
  const gt = useGT();
  const [checkState, setCheckState] = useState<{
    readonly state: AppUpdateCheckState;
    // "Up to date" is a confirmation that fades back to idle.
    readonly settledUntil: number | null;
  }>({ state: "idle", settledUntil: null });
  const confirmationExpired = useDeadlinePassed(checkState.settledUntil);
  const updateState =
    checkState.state === "current" && confirmationExpired ? "idle" : checkState.state;
  const storeUpdate = useAtomValue(storeUpdateAtom);
  const updateInFlight = useRef(false);
  const hiddenUpdateTapCount = useRef(0);

  const version = Constants.expoConfig?.version ?? "0.0.0";
  // Match app.config.ts's production fallback to avoid mislabeling builds as development.
  const variant = (Constants.expoConfig?.extra?.appVariant as string | undefined) ?? "production";
  const variantLabel = variant === "production" ? "" : capitalize(variant);
  // EAS assigns build numbers remotely; only the installed binary knows its own.
  const build = Application.nativeBuildVersion;
  const versionWithBuild = build ? `${version} (${build})` : version;
  const versionLabel = variantLabel ? `${versionWithBuild} · ${variantLabel}` : versionWithBuild;
  const updateCheckAvailable = isAppUpdateCheckAvailable();
  const busy =
    updateState === "checking" || updateState === "downloading" || updateState === "restarting";

  async function checkForUpdate() {
    // disabled updates next render; the ref blocks same-frame double taps.
    if (updateInFlight.current) return;
    updateInFlight.current = true;
    // Failures arrive through onFailure; the settled result only matters for unlocking.
    await settlePromise(() =>
      runAppUpdateCheck({
        applyMode: "immediate",
        onFailure: (message) => Dialog.alert(gt`Update failed`, message),
        onStateChange: (state) =>
          setCheckState({
            state,
            settledUntil: state === "current" ? Date.now() + 3000 : null,
          }),
      }),
    );
    updateInFlight.current = false;
  }

  function handleVersionPress() {
    if (!updateCheckAvailable || updateInFlight.current) return;
    const tap = registerHiddenUpdateTap(hiddenUpdateTapCount.current);
    hiddenUpdateTapCount.current = tap.nextCount;
    if (tap.shouldCheck) {
      void checkForUpdate();
    }
  }

  const statusLabel =
    updateState === "checking"
      ? gt`Checking…`
      : updateState === "downloading"
        ? gt`Downloading…`
        : updateState === "ready"
          ? gt`Update ready`
          : updateState === "restarting"
            ? gt`Restarting…`
            : updateState === "current" && storeUpdate === null
              ? gt`Up to date`
              : null;

  const versionRow = (
    <View className="flex-row items-center gap-4 p-4">
      <SymbolView
        name="info.circle"
        size={22}
        tintColorClassName="accent-icon"
        type="monochrome"
        weight="regular"
      />
      <Text className="flex-1 text-lg text-foreground">
        <T>Version</T>
      </Text>
      <View className="items-end">
        <Text className="text-lg text-foreground-muted">{versionLabel}</Text>
        {statusLabel ? (
          <Text className="text-xs text-foreground-muted/70">{statusLabel}</Text>
        ) : null}
      </View>
    </View>
  );

  return (
    <SettingsSection title={gt({ context: "settings section about this mobile app" })`App`}>
      {storeUpdate === null ? null : (
        <SettingsRow
          icon="arrow.down.circle"
          label={gt`Update available`}
          onPress={openStorePage}
        />
      )}
      <SettingsRow
        icon="star"
        label={gt`Rate T4 Code`}
        onPress={() => void tryOpenExternalUrl(storeReviewUrl(storePlatform))}
      />
      <SettingsRow icon="internaldrive" label={gt`Client Storage`} target="SettingsClientStorage" />
      <SettingsRow icon="stethoscope" label={gt`Diagnostics`} target="SettingsDiagnostics" />
      <SettingsRow
        icon="doc.on.doc"
        label={gt`Open source licenses`}
        target="SettingsOpenSourceLicenses"
      />
      <SettingsRow icon="doc.text" label={gt`Legal`} fullScreenTarget="SettingsLegal" />
      {updateCheckAvailable ? (
        <Pressable
          accessibilityLabel={gt`Version ${{ version: versionLabel }}`}
          accessibilityRole="text"
          disabled={busy}
          onPress={handleVersionPress}
        >
          {versionRow}
        </Pressable>
      ) : (
        versionRow
      )}
    </SettingsSection>
  );
}

function AndroidReleaseUpdateSection() {
  const gt = useGT();
  const state = useAtomValue(androidReleaseUpdateAtom);
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const local = getLocalAndroidAppInfo();
  const available = state.availableRelease;
  const skippedVersion = AsyncResult.isSuccess(preferencesResult)
    ? (preferencesResult.value.skippedAndroidUpdateVersion ?? null)
    : null;
  const isSkipped = available !== null && skippedVersion === androidReleaseVersionKey(available);

  const checking = state.status === "checking";
  const installingFlow =
    state.status === "downloading" || state.status === "verifying" || state.status === "installing";
  const busy = checking || installingFlow;

  const currentSummary = local.releaseVersion
    ? gt`Version ${{ version: local.version }} · ${{ release: local.releaseVersion }}`
    : gt`Version ${{ version: local.version }}`;

  const statusText =
    state.status === "checking"
      ? gt`Checking for updates…`
      : state.status === "downloading"
        ? typeof state.downloadPercent === "number"
          ? gt`Downloading update (${{ percent: state.downloadPercent }}%)…`
          : gt`Downloading update…`
        : state.status === "verifying"
          ? gt`Verifying SHA-256 checksum…`
          : state.status === "installing"
            ? gt`Opening Android installer…`
            : available !== null
              ? isSkipped
                ? gt`Version ${{ version: androidReleaseDisplayVersion(available) }} is available (skipped).`
                : gt`Version ${{ version: androidReleaseDisplayVersion(available) }} is available.`
              : state.status === "up-to-date"
                ? gt`You're up to date.`
                : gt`Check GitHub Releases for a newer Android APK.`;

  const notesPreview = available?.notes
    ? available.notes.replace(/\r\n/g, "\n").trim().slice(0, 400)
    : null;

  return (
    <SettingsSection title={gt`App updates`}>
      <View className="gap-1.5 p-4">
        <Text className="text-base text-foreground">{currentSummary}</Text>
        <Text className="text-sm text-foreground-muted">{statusText}</Text>
        {notesPreview ? (
          <Text className="mt-1 text-xs leading-5 text-foreground-muted/85">{notesPreview}</Text>
        ) : null}
        {state.error ? (
          <Text selectable accessibilityRole="alert" className="text-sm text-danger-foreground">
            {state.error}
          </Text>
        ) : null}
      </View>
      <SettingsActionRow
        icon="arrow.clockwise"
        label={gt`Check for updates`}
        disabled={busy}
        loading={checking}
        onPress={() => {
          void checkAndroidReleaseUpdate({ silent: false });
        }}
      />
      {available ? (
        <>
          <SettingsActionRow
            icon="arrow.down.circle"
            label={
              state.status === "error"
                ? gt`Retry download`
                : gt`Download & install ${{ version: available.releaseVersion }}`
            }
            disabled={busy}
            loading={installingFlow}
            onPress={() => {
              void downloadAndInstallAndroidRelease(available);
            }}
          />
          <SettingsActionRow
            icon={isSkipped ? "arrow.uturn.forward" : "xmark.circle"}
            label={isSkipped ? gt`Unskip this version` : gt`Skip this version`}
            disabled={busy}
            onPress={() => {
              if (isSkipped) {
                void clearSkippedAndroidReleaseVersion();
              } else {
                void skipAndroidReleaseVersion(androidReleaseVersionKey(available));
              }
            }}
          />
          <SettingsActionRow
            icon="arrow.up.right"
            label={gt`View release on GitHub`}
            disabled={busy}
            onPress={() => {
              void openAndroidReleasePage(available.releaseUrl);
            }}
          />
        </>
      ) : null}
    </SettingsSection>
  );
}

function capitalize(value: string): string {
  return value.length > 0 ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}
