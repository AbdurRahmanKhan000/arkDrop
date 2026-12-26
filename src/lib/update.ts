// In-app updates via Tauri's updater plugin. Updates are served from
// GitHub Releases (latest.json) and verified against the public key in
// tauri.conf.json before anything is installed. Nothing downloads or
// installs without the user clicking "Update now".

export type UpdatePhase =
  | "idle" // not checked yet, or dismissed
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "ready" // downloaded + installed, waiting for restart
  | "error";

export interface UpdateState {
  phase: UpdatePhase;
  /** Version offered by the update server, when one is available. */
  version?: string;
  /** Download progress 0–100 while downloading. */
  percent?: number;
  /** Plain-words result for Settings ("You're up to date", …). */
  message?: string;
}

export const INITIAL_UPDATE_STATE: UpdateState = { phase: "idle" };

/** Download percent from byte counts; undefined when size is unknown. */
export function downloadPercent(
  downloadedBytes: number,
  totalBytes: number | undefined,
): number | undefined {
  if (!totalBytes || totalBytes <= 0) return undefined;
  return Math.min(100, Math.round((downloadedBytes / totalBytes) * 100));
}

/** Plain-words message for any updater failure — never a raw error. */
export function friendlyUpdateError(kind: "check" | "install"): string {
  return kind === "check"
    ? "Could not check for updates. Please check your internet connection and try again."
    : "The update could not be installed. Your current version still works — please try again later.";
}

export interface AvailableUpdate {
  version: string;
  /** Download + install, reporting percent (undefined = unknown size). */
  downloadAndInstall: (
    onPercent: (percent: number | undefined) => void,
  ) => Promise<void>;
  close: () => Promise<void>;
}

/**
 * Ask GitHub Releases whether a newer arkDrop exists.
 * Resolves to null when already up to date. Throws on failure —
 * callers turn that into friendlyUpdateError("check").
 */
export async function checkForUpdate(): Promise<AvailableUpdate | null> {
  const { check } = await import("@tauri-apps/plugin-updater");
  const update = await check();
  if (!update) return null;
  return {
    version: update.version,
    close: () => update.close(),
    downloadAndInstall: async (onPercent) => {
      let downloaded = 0;
      let total: number | undefined;
      await update.download((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength;
          onPercent(downloadPercent(0, total));
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          onPercent(downloadPercent(downloaded, total));
        } else if (event.event === "Finished") {
          onPercent(100);
        }
      });
      // Install only after the download finished and its signature
      // verified. The user restarts from our "Restart now" button.
      await update.install({ restartAfterInstall: false });
    },
  };
}

/** Restart arkDrop so an installed update takes effect. */
export async function restartApp(): Promise<void> {
  const { relaunch } = await import("@tauri-apps/plugin-process");
  await relaunch();
}
