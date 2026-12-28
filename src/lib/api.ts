// Bridge to the Rust core. Every call is a Tauri command; secrets never
// pass through here except the one-time paste in Settings, which goes
// straight into Windows Credential Manager and is never returned.

import type { DriveAccount, DriveFolder } from "./core";

export interface SettingsView {
  googleClientId: string;
  googleSecretSaved: boolean;
  /** Production build: Google sign-in is ready, no secret setup needed. */
  googleSecretEmbedded: boolean;
}

export interface FileInfo {
  path: string;
  name: string;
  size: number;
}

export interface UploadEvent {
  id: string;
  status: string;
  sentBytes: number;
  totalBytes: number;
  error: string | null;
}

async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke: tauriInvoke } = await import("@tauri-apps/api/core");
  return tauriInvoke<T>(command, args);
}

function mapFolder(raw: Record<string, unknown>): DriveFolder {
  return {
    id: String(raw.id),
    name: String(raw.name ?? ""),
    source: raw.source === "existing" ? "existing" : "app",
  };
}

function mapAccount(raw: Record<string, unknown>): DriveAccount {
  return {
    id: String(raw.id),
    name: String(raw.name ?? ""),
    email: String(raw.email ?? ""),
    usedBytes: Number(raw.used_bytes ?? 0),
    totalBytes: Number(raw.total_bytes ?? 0),
    needsReconnect: Boolean(raw.needs_reconnect),
  };
}

export const api = {
  async getSettings(): Promise<SettingsView> {
    const raw = await invoke<Record<string, unknown>>("get_settings");
    return {
      googleClientId: String(raw.google_client_id ?? ""),
      googleSecretSaved: Boolean(raw.google_secret_saved),
      googleSecretEmbedded: Boolean(raw.google_secret_embedded),
    };
  },
  saveGoogleClientId: (clientId: string) =>
    invoke<void>("save_google_client_id", { clientId }),
  openExternalLink: (url: string) =>
    invoke<void>("open_external_link", { url }),
  saveGoogleSecret: (secret: string) =>
    invoke<void>("save_google_secret", { secret }),
  clearGoogleSecret: () => invoke<void>("clear_google_secret"),
  importGoogleJson: (path: string) =>
    invoke<string>("import_google_json", { path }),

  async connectGoogleAccount(): Promise<DriveAccount> {
    return mapAccount(await invoke("connect_google_account"));
  },
  cancelConnect: () => invoke<void>("cancel_connect"),
  async listAccounts(): Promise<DriveAccount[]> {
    const raw = await invoke<Record<string, unknown>[]>("list_accounts");
    return raw.map(mapAccount);
  },
  disconnectAccount: (accountId: string) =>
    invoke<void>("disconnect_account", { accountId }),

  async listFolders(accountId: string): Promise<DriveFolder[]> {
    const raw = await invoke<Record<string, unknown>[]>("list_folders", { accountId });
    return raw.map(mapFolder);
  },
  async pickExistingFolders(accountId: string): Promise<DriveFolder[]> {
    const raw = await invoke<Record<string, unknown>[]>("pick_existing_folders", {
      accountId,
    });
    return raw.map(mapFolder);
  },
  removeGrantedFolder: (accountId: string, folderId: string) =>
    invoke<void>("remove_granted_folder", { accountId, folderId }),
  listFolderFiles: (accountId: string, folderId: string) =>
    invoke<string[]>("list_folder_files", { accountId, folderId }),
  async createFolder(accountId: string, name: string): Promise<DriveFolder> {
    return mapFolder(
      await invoke<Record<string, unknown>>("create_folder", { accountId, name }),
    );
  },

  statFiles: (paths: string[]) => invoke<FileInfo[]>("stat_files", { paths }),
  /** Paths Explorer handed to this launch ("Send with arkDrop"). */
  takePendingPaths: () => invoke<string[]>("take_pending_paths"),
  /** Paths forwarded from a later Explorer right-click while running. */
  async onOpenPaths(handler: (paths: string[]) => void): Promise<() => void> {
    const { listen } = await import("@tauri-apps/api/event");
    return listen<string[]>("open-paths", (event) => handler(event.payload));
  },
  startUploads: (accountId: string, folderId: string, paths: string[]) =>
    invoke<string[]>("start_uploads", { accountId, folderId, paths }),
  uploadControl: (id: string, action: string) =>
    invoke<void>("upload_control", { id, action }),

  async pickFiles(): Promise<string[]> {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({ multiple: true, directory: false });
    if (!selected) return [];
    return Array.isArray(selected) ? selected : [selected];
  },
  async pickJsonFile(): Promise<string | null> {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      multiple: false,
      directory: false,
      filters: [{ name: "Google JSON", extensions: ["json"] }],
    });
    return typeof selected === "string" ? selected : null;
  },
  async onUploadProgress(handler: (event: UploadEvent) => void): Promise<() => void> {
    const { listen } = await import("@tauri-apps/api/event");
    const unlisten = await listen<Record<string, unknown>>(
      "upload-progress",
      (event) => {
        handler({
          id: String(event.payload.id),
          status: String(event.payload.status),
          sentBytes: Number(event.payload.sent_bytes ?? 0),
          totalBytes: Number(event.payload.total_bytes ?? 0),
          error: (event.payload.error as string | null) ?? null,
        });
      },
    );
    return unlisten;
  },
  async onFileDrop(handler: (paths: string[]) => void): Promise<() => void> {
    const { getCurrentWebview } = await import("@tauri-apps/api/webview");
    const unlisten = await getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type === "drop") handler(event.payload.paths);
    });
    return unlisten;
  },
};

export function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return "Something went wrong. Please try again.";
}
