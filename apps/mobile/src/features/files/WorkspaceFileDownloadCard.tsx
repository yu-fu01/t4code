import { useGT } from "gt-react-native";
import { Platform, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import {
  formatDownloadByteSize,
  type WorkspaceFileDownloadState,
} from "./useWorkspaceFileDownload";

function progressSummary(state: WorkspaceFileDownloadState): {
  readonly percent: number | null;
  readonly label: string;
} {
  const written = formatDownloadByteSize(state.bytesWritten);
  if (state.totalBytes > 0) {
    const ratio = Math.max(0, Math.min(1, state.bytesWritten / state.totalBytes));
    const percent = Math.round(ratio * 100);
    const total = formatDownloadByteSize(state.totalBytes);
    return {
      percent,
      label: `${percent}% · ${written} / ${total}`,
    };
  }
  return {
    percent: null,
    label: state.bytesWritten > 0 ? written : "",
  };
}

export function WorkspaceFileDownloadCard(props: {
  readonly fileName: string;
  readonly relativePath: string;
  readonly fileSizeBytes: number | null;
  readonly isApk: boolean;
  readonly detail?: string | null;
  readonly state: WorkspaceFileDownloadState;
  readonly onDownload: (options?: { readonly openAfterDownload?: boolean }) => void;
  readonly onCancel: () => void;
  readonly onOpen: () => void;
  readonly onShare: () => void;
}) {
  const gt = useGT();
  const isAndroid = Platform.OS === "android";
  const isDownloading = props.state.phase === "downloading";
  const isCompleted = props.state.phase === "completed";
  const sizeLabel =
    props.fileSizeBytes !== null && props.fileSizeBytes > 0
      ? formatDownloadByteSize(props.fileSizeBytes)
      : null;
  const progress = progressSummary(props.state);

  return (
    <View className="flex-1 items-center justify-center bg-sheet px-6">
      <View className="w-full max-w-[380px] items-center gap-4 rounded-[24px] bg-grouped-card px-6 py-7">
        <View className="h-14 w-14 items-center justify-center rounded-2xl bg-subtle">
          <SymbolView
            name={isCompleted ? "checkmark.circle.fill" : "tray.and.arrow.down"}
            size={28}
            tintColorClassName={isCompleted ? "accent-success" : "accent-primary"}
          />
        </View>

        <View className="w-full items-center gap-1.5">
          <Text
            className="text-center text-base font-t3-bold text-foreground"
            numberOfLines={2}
            selectable
          >
            {props.fileName}
          </Text>
          {sizeLabel ? (
            <Text className="text-xs font-t3-medium text-foreground-muted">{sizeLabel}</Text>
          ) : null}
          <Text className="text-center text-xs text-foreground-muted" numberOfLines={2} selectable>
            {props.relativePath}
          </Text>
        </View>

        {isDownloading ? (
          <View className="w-full gap-2.5 pt-1">
            <View className="h-2 w-full overflow-hidden rounded-full bg-subtle-strong">
              <View
                className="h-full rounded-full bg-primary"
                style={{ width: `${progress.percent ?? 15}%` }}
              />
            </View>
            <View className="flex-row items-center justify-center gap-2">
              <AppActivityIndicator size="small" />
              <Text className="text-xs text-foreground-muted">
                {progress.label
                  ? gt`Downloading ${{ progress: progress.label }}`
                  : gt`Downloading file...`}
              </Text>
            </View>
            <Button label={gt`Cancel`} tone="secondary" fullWidth onPress={props.onCancel} />
          </View>
        ) : isCompleted ? (
          <View className="w-full gap-2.5 pt-1">
            <Text className="text-center text-xs text-foreground-muted">
              {props.state.savedToDownloads
                ? gt`Saved to Downloads/T4 Code`
                : gt`File downloaded and ready.`}
            </Text>
            {isAndroid ? (
              <Button
                label={props.isApk ? gt`Install APK` : gt`Open file`}
                icon="arrow.up.left.and.arrow.down.right"
                tone="primary"
                fullWidth
                onPress={props.onOpen}
              />
            ) : null}
            <Button
              label={isAndroid ? gt`Share file` : gt`Save or share`}
              icon="square.and.arrow.up"
              tone={isAndroid ? "secondary" : "primary"}
              fullWidth
              onPress={props.onShare}
            />
            <Button
              label={gt`Download again`}
              icon="tray.and.arrow.down"
              tone="text"
              size="compact"
              fullWidth
              onPress={() => props.onDownload({ openAfterDownload: false })}
            />
          </View>
        ) : (
          <View className="w-full gap-2.5 pt-1">
            <Text className="text-center text-xs leading-5 text-foreground-muted">
              {props.state.error ??
                props.detail ??
                (props.isApk && isAndroid
                  ? gt`Download this APK to your phone and launch the system installer.`
                  : gt`This file cannot be previewed directly. Download it to your device.`)}
            </Text>
            {props.isApk && isAndroid ? (
              <>
                <Button
                  label={gt`Download & Install`}
                  icon="tray.and.arrow.down"
                  tone="primary"
                  fullWidth
                  onPress={() => props.onDownload({ openAfterDownload: true })}
                />
                <Button
                  label={gt`Download to Downloads`}
                  tone="secondary"
                  fullWidth
                  onPress={() => props.onDownload({ openAfterDownload: false })}
                />
              </>
            ) : (
              <Button
                label={isAndroid ? gt`Download to device` : gt`Download & Save`}
                icon="tray.and.arrow.down"
                tone="primary"
                fullWidth
                onPress={() => props.onDownload({ openAfterDownload: false })}
              />
            )}
          </View>
        )}
      </View>
    </View>
  );
}

export function WorkspaceFileDownloadBanner(props: {
  readonly isApk: boolean;
  readonly state: WorkspaceFileDownloadState;
  readonly onCancel: () => void;
  readonly onOpen: () => void;
  readonly onShare: () => void;
  readonly topInset?: number;
}) {
  const gt = useGT();
  const isAndroid = Platform.OS === "android";
  if (props.state.phase === "idle") return null;

  const progress = progressSummary(props.state);

  return (
    <View
      className="border-b border-border bg-grouped-card px-4 py-2.5"
      style={props.topInset ? { marginTop: props.topInset } : undefined}
    >
      {props.state.phase === "downloading" ? (
        <View className="gap-2">
          <View className="flex-row items-center justify-between gap-2">
            <View className="min-w-0 flex-1 flex-row items-center gap-2">
              <AppActivityIndicator size="small" />
              <Text className="min-w-0 flex-1 text-xs text-foreground" numberOfLines={1}>
                {progress.label
                  ? gt`Downloading ${{ progress: progress.label }}`
                  : gt`Downloading file...`}
              </Text>
            </View>
            <Button label={gt`Cancel`} tone="text" size="compact" onPress={props.onCancel} />
          </View>
          <View className="h-1.5 w-full overflow-hidden rounded-full bg-subtle-strong">
            <View
              className="h-full rounded-full bg-primary"
              style={{ width: `${progress.percent ?? 15}%` }}
            />
          </View>
        </View>
      ) : props.state.phase === "completed" ? (
        <View className="flex-row items-center justify-between gap-2">
          <Text className="min-w-0 flex-1 text-xs text-foreground" numberOfLines={1}>
            {props.state.savedToDownloads ? gt`Saved to Downloads/T4 Code` : gt`Download complete`}
          </Text>
          <View className="flex-row items-center gap-1">
            {isAndroid ? (
              <Button
                label={props.isApk ? gt`Install` : gt`Open`}
                tone="primary"
                size="compact"
                onPress={props.onOpen}
              />
            ) : null}
            <Button label={gt`Share`} tone="secondary" size="compact" onPress={props.onShare} />
          </View>
        </View>
      ) : (
        <Text className="text-xs text-danger" numberOfLines={2}>
          {props.state.error ?? gt`Could not download the file.`}
        </Text>
      )}
    </View>
  );
}
