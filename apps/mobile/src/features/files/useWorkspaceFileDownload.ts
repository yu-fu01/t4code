import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { useGT, useMessages } from "gt-react-native";
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useEffect,
  useRef,
  useState,
} from "react";
import { Platform } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import {
  type DownloadedWorkspaceFile,
  downloadMimeTypeFromFilename,
  downloadWorkspaceFile,
  isAndroidPackageFile,
  nativeViewerErrorMessage,
} from "../../lib/attachmentDownload";
import { assetEnvironment } from "../../state/assets";
import { usePreparedConnection } from "../../state/session";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { basename, resolveWorkspaceFilePath } from "./filePath";

export type WorkspaceFileDownloadPhase = "idle" | "downloading" | "completed" | "error";

export interface WorkspaceFileDownloadState {
  readonly phase: WorkspaceFileDownloadPhase;
  readonly bytesWritten: number;
  readonly totalBytes: number;
  readonly savedToDownloads: boolean;
  readonly error: string | null;
}

const INITIAL_STATE: WorkspaceFileDownloadState = {
  phase: "idle",
  bytesWritten: 0,
  totalBytes: -1,
  savedToDownloads: false,
  error: null,
};

export function formatDownloadByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export function buildWorkspaceDownloadResource(input: {
  readonly cwd: string | null;
  readonly relativePath: string | null;
  readonly threadId: ThreadId | null;
}): AssetResource | null {
  if (input.relativePath === null) return null;
  if (input.threadId !== null) {
    const path =
      input.cwd !== null
        ? resolveWorkspaceFilePath(input.cwd, input.relativePath)
        : input.relativePath;
    return {
      _tag: "media-file",
      threadId: input.threadId,
      path,
      disposition: "attachment",
    };
  }
  if (input.cwd === null) return null;
  return {
    _tag: "draft-workspace-file",
    cwd: input.cwd,
    path: input.relativePath,
    disposition: "attachment",
  };
}

type KeyedWorkspaceFileDownloadState = WorkspaceFileDownloadState & { readonly fileKey: string };

async function runWorkspaceFileDownload(
  gt: ReturnType<typeof useGT>,
  params: {
    readonly environmentId: EnvironmentId;
    readonly resource: AssetResource;
    readonly fileName: string;
    readonly fileKey: string;
    readonly isApk: boolean;
    readonly httpBaseUrl: string | null;
    readonly controller: AbortController;
    readonly openAfterDownload: boolean;
    readonly createUrl: (
      args: {
        readonly environmentId: EnvironmentId;
        readonly input: { readonly resource: AssetResource };
      },
      options: { readonly signal: AbortSignal },
    ) => Promise<
      | { readonly _tag: "Success"; readonly value: { readonly relativeUrl: string } }
      | { readonly _tag: string }
    >;
    readonly m: ReturnType<typeof useMessages>;
    readonly setRawState: Dispatch<SetStateAction<KeyedWorkspaceFileDownloadState>>;
    readonly fileRef: RefObject<DownloadedWorkspaceFile | null>;
    readonly savedUriRef: RefObject<string | null>;
    readonly abortRef: RefObject<AbortController | null>;
  },
): Promise<void> {
  const {
    environmentId,
    resource,
    fileName,
    fileKey,
    isApk,
    httpBaseUrl,
    controller,
    openAfterDownload,
    createUrl,
    m,
    setRawState,
    fileRef,
    savedUriRef,
    abortRef,
  } = params;
  try {
    if (httpBaseUrl === null) {
      throw new Error(gt`Reconnect to the environment and try again.`);
    }
    const result = await createUrl(
      { environmentId, input: { resource } },
      { signal: controller.signal },
    );
    if (controller.signal.aborted) return;
    const url =
      result._tag === "Success" && "value" in result
        ? resolveAssetUrl(httpBaseUrl, result.value.relativeUrl)
        : null;
    if (url === null) {
      throw new Error(gt`The file could not be loaded. Reconnect and try again.`);
    }

    const downloaded = await downloadWorkspaceFile({
      url,
      name: fileName,
      mimeType: downloadMimeTypeFromFilename(fileName),
      signal: controller.signal,
      onProgress: ({ bytesWritten, totalBytes }) => {
        if (controller.signal.aborted) return;
        setRawState((prev) => ({
          ...prev,
          fileKey,
          bytesWritten,
          totalBytes: totalBytes > 0 ? totalBytes : prev.totalBytes,
        }));
      },
    });
    if (controller.signal.aborted || downloaded === null) return;

    fileRef.current = downloaded;
    let savedToDownloads = false;
    if (Platform.OS === "android") {
      try {
        const savedUri = await downloaded.saveToDownloads();
        if (savedUri) {
          savedUriRef.current = savedUri;
          savedToDownloads = true;
        }
      } catch {
        // Keep the cached file usable for immediate install/open/share even if Downloads copy fails.
        savedToDownloads = false;
      }
    }

    setRawState((prev) => ({
      fileKey,
      phase: "completed",
      bytesWritten: prev.totalBytes > 0 ? prev.totalBytes : prev.bytesWritten,
      totalBytes: prev.totalBytes,
      savedToDownloads,
      error: null,
    }));

    if (Platform.OS === "ios") {
      await downloaded.share(controller.signal);
    } else if (openAfterDownload) {
      try {
        await downloaded.openInSystemApp(savedUriRef.current);
      } catch (error: unknown) {
        Dialog.alert(
          isApk ? gt`Could not start installer` : gt`Could not open file`,
          nativeViewerErrorMessage(error, m),
        );
      }
    }
  } catch (error: unknown) {
    if (controller.signal.aborted) return;
    const message = errorDisplayMessage(error, m) ?? gt`Could not download the file.`;
    setRawState((prev) => ({
      ...prev,
      fileKey,
      phase: "error",
      error: message,
    }));
  } finally {
    if (abortRef.current === controller) {
      abortRef.current = null;
    }
  }
}

export function useWorkspaceFileDownload(input: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly cwd: string | null;
  readonly relativePath: string | null;
  readonly expectedBytes?: number | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const connection = usePreparedConnection(input.environmentId);
  const httpBaseUrl = Option.isSome(connection) ? connection.value.httpBaseUrl : null;
  const createUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    refresh: true,
    reportFailure: false,
  });

  const fileKey = `${input.environmentId ?? ""}:${input.threadId ?? ""}:${input.cwd ?? ""}:${input.relativePath ?? ""}`;
  const fileName = input.relativePath !== null ? basename(input.relativePath) : "";
  const isApk = isAndroidPackageFile(fileName);
  const resource = buildWorkspaceDownloadResource({
    cwd: input.cwd,
    relativePath: input.relativePath,
    threadId: input.threadId,
  });

  const [rawState, setRawState] = useState<
    WorkspaceFileDownloadState & { readonly fileKey: string }
  >({ ...INITIAL_STATE, fileKey });
  const state: WorkspaceFileDownloadState = rawState.fileKey === fileKey ? rawState : INITIAL_STATE;
  const abortRef = useRef<AbortController | null>(null);
  const fileRef = useRef<DownloadedWorkspaceFile | null>(null);
  const savedUriRef = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts any active download and disposes cached files when navigating to a different file or unmounting
  useEffect(() => {
    const activeKey = fileKey;
    return () => {
      if (activeKey === fileKey) {
        abortRef.current?.abort();
        abortRef.current = null;
        fileRef.current?.dispose();
        fileRef.current = null;
        savedUriRef.current = null;
      }
    };
  }, [fileKey]);

  const cancelDownload = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setRawState({ ...INITIAL_STATE, fileKey });
  };

  const openDownloadedFile = async () => {
    const downloaded = fileRef.current;
    if (!downloaded) return;
    try {
      await downloaded.openInSystemApp(savedUriRef.current);
    } catch (error: unknown) {
      Dialog.alert(
        isApk && Platform.OS === "android"
          ? gt`Could not start installer`
          : gt`Could not open file`,
        nativeViewerErrorMessage(error, m),
      );
    }
  };

  const shareDownloadedFile = async () => {
    const downloaded = fileRef.current;
    if (!downloaded) return;
    const controller = new AbortController();
    try {
      await downloaded.share(controller.signal);
    } catch (error: unknown) {
      if (!controller.signal.aborted) {
        Dialog.alert(gt`Could not share file`, errorDisplayMessage(error, m) ?? gt`Try again.`);
      }
    }
  };

  const startDownload = async (options?: { readonly openAfterDownload?: boolean }) => {
    if (input.environmentId === null || resource === null || !fileName) return;
    if (abortRef.current) return;

    const controller = new AbortController();
    abortRef.current = controller;
    fileRef.current?.dispose();
    fileRef.current = null;
    savedUriRef.current = null;

    const expectedBytes =
      typeof input.expectedBytes === "number" && input.expectedBytes > 0 ? input.expectedBytes : -1;
    setRawState({
      fileKey,
      phase: "downloading",
      bytesWritten: 0,
      totalBytes: expectedBytes,
      savedToDownloads: false,
      error: null,
    });

    await runWorkspaceFileDownload(gt, {
      environmentId: input.environmentId,
      resource,
      fileName,
      fileKey,
      isApk,
      httpBaseUrl,
      controller,
      openAfterDownload: Boolean(options?.openAfterDownload),
      createUrl,
      m,
      setRawState,
      fileRef,
      savedUriRef,
      abortRef,
    });
  };

  return {
    canDownload: input.environmentId !== null && resource !== null,
    isApk,
    fileName,
    state,
    startDownload,
    cancelDownload,
    openDownloadedFile,
    shareDownloadedFile,
  };
}
