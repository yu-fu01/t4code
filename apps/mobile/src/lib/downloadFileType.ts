import { hostPreviewMimeTypeFromExtension } from "@t3tools/shared/filePreview";

const EXTRA_DOWNLOAD_MIME_TYPES: Readonly<Record<string, string>> = {
  ".apk": "application/vnd.android.package-archive",
  ".aab": "application/octet-stream",
  ".ipa": "application/octet-stream",
  ".deb": "application/vnd.debian.binary-package",
  ".rpm": "application/x-rpm",
  ".dmg": "application/x-apple-diskimage",
  ".pkg": "application/octet-stream",
  ".exe": "application/vnd.microsoft.portable-executable",
  ".msi": "application/x-msi",
  ".appimage": "application/octet-stream",
  ".7z": "application/x-7z-compressed",
  ".rar": "application/vnd.rar",
  ".bz2": "application/x-bzip2",
  ".xz": "application/x-xz",
  ".iso": "application/x-iso9660-image",
};

const BINARY_DOWNLOAD_ONLY_EXTENSIONS = new Set([
  ".apk",
  ".aab",
  ".ipa",
  ".deb",
  ".rpm",
  ".dmg",
  ".pkg",
  ".msi",
  ".exe",
  ".appimage",
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".xz",
  ".bz2",
  ".7z",
  ".rar",
  ".so",
  ".dylib",
  ".dll",
  ".wasm",
  ".bin",
  ".iso",
]);

function filenameExtension(name: string): string {
  const base = name.split(/[\\/]/).at(-1) ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
}

export function isAndroidPackageFile(name: string): boolean {
  return filenameExtension(name) === ".apk";
}

export function isBinaryDownloadOnlyFile(name: string): boolean {
  return BINARY_DOWNLOAD_ONLY_EXTENSIONS.has(filenameExtension(name));
}

export function downloadMimeTypeFromFilename(name: string): string {
  const ext = filenameExtension(name);
  if (!ext) return "application/octet-stream";
  return (
    EXTRA_DOWNLOAD_MIME_TYPES[ext] ??
    hostPreviewMimeTypeFromExtension(ext) ??
    "application/octet-stream"
  );
}
