import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  Archive,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  CloudUpload,
  ExternalLink,
  Globe,
  Mail,
  File,
  FileAudio,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
  HardDrive,
  Monitor,
  Moon,
  Pause,
  Play,
  Plus,
  Presentation,
  RefreshCw,
  RotateCcw,
  Send,
  Settings as SettingsIcon,
  Sparkles,
  Sun,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import {
  accountInitial,
  batchSummary,
  estimateSpeed,
  fileKind,
  formatEta,
  formatSpeed,
  findDuplicates,
  formatBytes,
  mergeFolders,
  storageLabel,
  storagePercent,
  transition,
  validateDestination,
  type DriveAccount,
  type DriveFolder,
  type FileKind,
  type PickedFile,
  type QueueItem,
  type SpeedSample,
} from "./lib/core";
import { api, errorText, type SettingsView } from "./lib/api";
import {
  checkForUpdate,
  friendlyUpdateError,
  restartApp,
  INITIAL_UPDATE_STATE,
  type AvailableUpdate,
  type UpdateState,
} from "./lib/update";

export const APP_VERSION = "0.5.3";

type Page = "send" | "drives" | "activity" | "organize" | "settings" | "about";
type ThemeChoice = "system" | "light" | "dark";

const ROOT_FOLDER: DriveFolder = { id: "root", name: "My Drive (main folder)", source: "root" };

function kindIcon(kind: FileKind) {
  const props = { size: 18, strokeWidth: 1.8 };
  switch (kind) {
    case "document": return <FileText {...props} />;
    case "image": return <FileImage {...props} />;
    case "video": return <FileVideo {...props} />;
    case "audio": return <FileAudio {...props} />;
    case "archive": return <Archive {...props} />;
    case "spreadsheet": return <FileSpreadsheet {...props} />;
    case "presentation": return <Presentation {...props} />;
    default: return <File {...props} />;
  }
}

function useTheme() {
  const [choice, setChoice] = useState<ThemeChoice>(() => {
    const saved = localStorage.getItem("arkdrop-theme");
    return saved === "light" || saved === "dark" ? saved : "system";
  });
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  const resolved = choice === "system" ? (systemDark ? "dark" : "light") : choice;
  useEffect(() => {
    document.documentElement.dataset.theme = resolved;
    localStorage.setItem("arkdrop-theme", choice);
  }, [choice, resolved]);
  return { choice, setChoice, resolved };
}

async function windowAction(action: "minimize" | "toggleMaximize" | "close") {
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const win = getCurrentWindow();
    if (action === "minimize") await win.minimize();
    else if (action === "close") await win.close();
    else await win.toggleMaximize();
  } catch {
    // Plain-browser preview: window controls are decorative.
  }
}

export default function App() {
  const { choice: themeChoice, setChoice: setThemeChoice } = useTheme();
  const [page, setPage] = useState<Page>("send");
  const [accounts, setAccounts] = useState<DriveAccount[]>([]);
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [accountId, setAccountId] = useState<string>("");
  const [folders, setFolders] = useState<DriveFolder[]>([ROOT_FOLDER]);
  const [folderId, setFolderId] = useState("root");
  const [folderFiles, setFolderFiles] = useState<string[]>([]);
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [update, setUpdate] = useState<UpdateState>(INITIAL_UPDATE_STATE);
  const availableUpdate = useRef<AvailableUpdate | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const speedSamples = useRef(new Map<string, SpeedSample[]>());

  const account = accounts.find((a) => a.id === accountId);
  const folder = folders.find((f) => f.id === folderId) ?? ROOT_FOLDER;
  const totalBytes = useMemo(() => files.reduce((sum, f) => sum + f.size, 0), [files]);
  const check = validateDestination(account, folder.name, totalBytes);
  const activeCount = queue.filter(
    (q) => q.status === "sending" || q.status === "waiting" || q.status === "paused",
  ).length;

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 5200);
  }, []);

  const refreshAccounts = useCallback(async () => {
    try {
      const list = await api.listAccounts();
      setAccounts(list);
      setAccountId((current) =>
        list.some((a) => a.id === current) ? current : (list[0]?.id ?? ""),
      );
    } catch {
      setAccounts([]);
    } finally {
      setAccountsLoaded(true);
    }
  }, []);

  const refreshSettings = useCallback(async () => {
    try {
      setSettings(await api.getSettings());
    } catch {
      setSettings(null);
    }
  }, []);

  useEffect(() => {
    void refreshAccounts();
    void refreshSettings();
  }, [refreshAccounts, refreshSettings]);

  const runUpdateCheck = useCallback(async (silent: boolean) => {
    setUpdate((current) =>
      current.phase === "downloading" || current.phase === "ready"
        ? current
        : { phase: "checking" },
    );
    try {
      const found = await checkForUpdate();
      if (found) {
        await availableUpdate.current?.close().catch(() => undefined);
        availableUpdate.current = found;
        setUpdate({ phase: "available", version: found.version });
      } else {
        setUpdate({ phase: "up-to-date", message: "You're up to date." });
      }
    } catch {
      // A silent startup check never bothers the user; a manual check
      // from Settings explains in plain words.
      setUpdate(
        silent
          ? INITIAL_UPDATE_STATE
          : { phase: "error", message: friendlyUpdateError("check") },
      );
    }
  }, []);

  // Quiet check shortly after startup. Never downloads or installs
  // anything by itself — it only shows the banner below.
  useEffect(() => {
    const timer = window.setTimeout(() => void runUpdateCheck(true), 5000);
    return () => window.clearTimeout(timer);
  }, [runUpdateCheck]);

  const installUpdate = useCallback(async () => {
    const found = availableUpdate.current;
    if (!found) return;
    setUpdate({ phase: "downloading", version: found.version, percent: 0 });
    try {
      await found.downloadAndInstall((percent) =>
        setUpdate({ phase: "downloading", version: found.version, percent }),
      );
      availableUpdate.current = null;
      setUpdate({
        phase: "ready",
        version: found.version,
        message: `arkDrop ${found.version} is installed. Restart to finish.`,
      });
    } catch {
      setUpdate({ phase: "error", message: friendlyUpdateError("install") });
    }
  }, []);

  const dismissUpdate = useCallback(() => {
    void availableUpdate.current?.close().catch(() => undefined);
    availableUpdate.current = null;
    setUpdate(INITIAL_UPDATE_STATE);
  }, []);

  // Real upload progress from the Rust core.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    api
      .onUploadProgress((event) => {
        setQueue((current) =>
          current.map((q) => {
            if (q.id !== event.id) return q;
            const progress =
              event.totalBytes > 0
                ? Math.min(1, event.sentBytes / event.totalBytes)
                : q.progress;
            if (event.status === "done") {
              speedSamples.current.delete(q.id);
              return {
                ...q,
                status: "done" as const,
                progress: 1,
                error: undefined,
                speedBps: undefined,
                etaLabel: undefined,
              };
            }
            if (event.status === "failed") {
              speedSamples.current.delete(q.id);
              return {
                ...q,
                status: "failed" as const,
                progress: Math.max(q.progress, progress),
                error: event.error ?? "Could not send. Please try again.",
                speedBps: undefined,
                etaLabel: undefined,
              };
            }
            if (event.status === "cancelled") {
              speedSamples.current.delete(q.id);
              return { ...q, status: "cancelled" as const, speedBps: undefined, etaLabel: undefined };
            }
            if (q.status === "paused") {
              return { ...q, progress: Math.max(q.progress, progress), speedBps: undefined, etaLabel: undefined };
            }
            const { samples, bytesPerSecond } = estimateSpeed(
              speedSamples.current.get(q.id) ?? [],
              { atMs: Date.now(), sentBytes: event.sentBytes },
            );
            speedSamples.current.set(q.id, samples);
            return {
              ...q,
              status: "sending" as const,
              progress: Math.max(q.progress, progress),
              speedBps: bytesPerSecond ?? q.speedBps,
              etaLabel:
                bytesPerSecond !== null
                  ? formatEta(event.totalBytes - event.sentBytes, bytesPerSecond)
                  : q.etaLabel,
            };
          }),
        );
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => undefined);
    return () => unlisten?.();
  }, []);

  const addPaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      try {
        const infos = await api.statFiles(paths);
        if (infos.length === 0) {
          showToast("Those items could not be read as files.");
          return;
        }
        setFiles((current) => {
          const existing = new Set(current.map((f) => f.path));
          const fresh = infos.filter((info) => !existing.has(info.path));
          const added: PickedFile[] = fresh.map((info) => ({
            id: info.path,
            path: info.path,
            name: info.name,
            size: info.size,
            kind: fileKind(info.name),
          }));
          return [...current, ...added];
        });
      } catch (error) {
        showToast(errorText(error));
      }
    },
    [showToast],
  );

  // Drag and drop from Explorer gives real file paths.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    api
      .onFileDrop((paths) => void addPaths(paths))
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => undefined);
    return () => unlisten?.();
  }, [addPaths]);

  // Explorer right-click "Send with arkDrop": paths from this launch,
  // plus paths forwarded while arkDrop is already open. Files wait on
  // the Send screen even before an account is connected.
  useEffect(() => {
    const receive = (paths: string[]) => {
      if (paths.length === 0) return;
      setPage("send");
      void addPaths(paths);
    };
    api.takePendingPaths().then(receive).catch(() => undefined);
    let unlisten: (() => void) | undefined;
    api
      .onOpenPaths(receive)
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => undefined);
    return () => unlisten?.();
  }, [addPaths]);

  // Load the selected account's arkDrop folders.
  useEffect(() => {
    if (!account || account.needsReconnect) {
      setFolders([ROOT_FOLDER]);
      setFolderId("root");
      return;
    }
    let cancelled = false;
    api
      .listFolders(account.id)
      .then((list) => {
        if (cancelled) return;
        setFolders(mergeFolders([ROOT_FOLDER], list));
        setFolderId((current) =>
          current === "root" || list.some((f) => f.id === current) ? current : "root",
        );
      })
      .catch((error) => {
        if (!cancelled) showToast(errorText(error));
      });
    return () => {
      cancelled = true;
    };
  }, [account, showToast]);

  // Names already in the chosen folder, for the duplicate warning.
  useEffect(() => {
    if (!account || account.needsReconnect) {
      setFolderFiles([]);
      return;
    }
    let cancelled = false;
    api
      .listFolderFiles(account.id, folderId)
      .then((names) => {
        if (!cancelled) setFolderFiles(names);
      })
      .catch(() => {
        if (!cancelled) setFolderFiles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [account, folderId]);

  const filesWithDuplicates = useMemo(() => {
    const duplicates = findDuplicates(
      files.map((f) => f.name),
      folderFiles,
    );
    return files.map((f) => ({ ...f, duplicate: duplicates.has(f.name) }));
  }, [files, folderFiles]);
  const hasDuplicates = filesWithDuplicates.some((f) => f.duplicate);

  const connect = useCallback(async () => {
    if (!settings?.googleSecretSaved && !settings?.googleSecretEmbedded) {
      setPage("settings");
      showToast(
        "One setup step first: add the Google app secret in Settings (paste it once, or import the JSON you downloaded).",
      );
      return;
    }
    setConnecting(true);
    try {
      const connected = await api.connectGoogleAccount();
      await refreshAccounts();
      setAccountId(connected.id);
      showToast(`${connected.email} is connected.`);
    } catch (error) {
      showToast(errorText(error));
    } finally {
      setConnecting(false);
    }
  }, [settings, refreshAccounts, showToast]);

  const sendFiles = async () => {
    if (!account || !check.ok) return;
    try {
      const ids = await api.startUploads(
        account.id,
        folder.id,
        files.map((f) => f.path),
      );
      const items: QueueItem[] = files.map((f, i) => ({
        id: ids[i],
        fileName: f.name,
        size: f.size,
        destination: `${account.name} · ${folder.name}`,
        status: "sending",
        progress: 0,
      }));
      setQueue((current) => [...items, ...current]);
      setFiles([]);
      setPage("activity");
      showToast(
        `Sending ${items.length} file${items.length === 1 ? "" : "s"} to ${account.name}.`,
      );
    } catch (error) {
      showToast(errorText(error));
    }
  };

  const queueAction = async (
    id: string,
    action: "pause" | "resume" | "cancel" | "retry",
  ) => {
    setQueue((current) =>
      current.map((q) => {
        if (q.id !== id) return q;
        if (action === "pause") {
          speedSamples.current.delete(q.id);
          return { ...transition(q, "paused"), speedBps: undefined, etaLabel: undefined };
        }
        if (action === "resume") return transition(q, "sending");
        if (action === "cancel") return transition(q, "cancelled");
        return transition(q, "sending");
      }),
    );
    try {
      await api.uploadControl(id, action);
    } catch (error) {
      showToast(errorText(error));
    }
  };

  const navItems: { page: Page; label: string; icon: React.ReactNode; badge?: string }[] = [
    { page: "send", label: "Send files", icon: <Send size={18} strokeWidth={1.8} /> },
    { page: "drives", label: "My drives", icon: <HardDrive size={18} strokeWidth={1.8} /> },
    {
      page: "activity",
      label: "Activity",
      icon: <Activity size={18} strokeWidth={1.8} />,
      badge: activeCount > 0 ? String(activeCount) : undefined,
    },
    {
      page: "organize",
      label: "Organize",
      icon: <Sparkles size={18} strokeWidth={1.8} />,
      badge: "v2",
    },
  ];

  return (
    <div className="app">
      <header className="titlebar">
        <div className="brand">
          <img src="/logo.svg" alt="" />
          arkDrop
        </div>
        <div className="spacer" data-tauri-drag-region />
        <div className="window-controls">
          <button aria-label="Minimize" onClick={() => windowAction("minimize")}>
            <svg width="11" height="11" viewBox="0 0 11 11"><path d="M1 5.5h9" stroke="currentColor" strokeWidth="1" /></svg>
          </button>
          <button aria-label="Maximize" onClick={() => windowAction("toggleMaximize")}>
            <svg width="11" height="11" viewBox="0 0 11 11"><rect x="1.5" y="1.5" width="8" height="8" fill="none" stroke="currentColor" strokeWidth="1" /></svg>
          </button>
          <button className="close" aria-label="Close" onClick={() => windowAction("close")}>
            <svg width="11" height="11" viewBox="0 0 11 11"><path d="M1.5 1.5l8 8m0-8l-8 8" stroke="currentColor" strokeWidth="1" /></svg>
          </button>
        </div>
      </header>

      <div className="shell">
        <nav className="nav" aria-label="Main">
          {navItems.map((item) => (
            <button
              key={item.page}
              className={`nav-item${page === item.page ? " active" : ""}`}
              onClick={() => setPage(item.page)}
            >
              {item.icon}
              <span>{item.label}</span>
              {item.badge && <span className="badge">{item.badge}</span>}
            </button>
          ))}
          <div className="nav-spacer" />
          <button
            className={`nav-item${page === "settings" ? " active" : ""}`}
            onClick={() => setPage("settings")}
          >
            <SettingsIcon size={18} strokeWidth={1.8} />
            <span>Settings</span>
          </button>
          <div className="nav-account">
            <div className="avatar" aria-hidden="true">
              {account ? accountInitial(account) : "A"}
            </div>
            <div className="who">
              <b>{account ? account.name : "Your drives"}</b>
              <span>
                {accounts.length === 0
                  ? "No drive connected yet"
                  : `${accounts.length} Google Drive${accounts.length === 1 ? "" : "s"} connected`}
              </span>
            </div>
          </div>
        </nav>

        <main className="content">
          {(update.phase === "available" ||
            update.phase === "downloading" ||
            update.phase === "ready") && (
            <div className="update-banner" role="status">
              <RefreshCw size={18} className="update-icon" />
              <div className="grow">
                {update.phase === "available" && (
                  <>
                    <b>arkDrop {update.version} is available</b>
                    <span>A newer version is ready. Your accounts and settings stay as they are.</span>
                  </>
                )}
                {update.phase === "downloading" && (
                  <>
                    <b>
                      Downloading arkDrop {update.version}
                      {update.percent !== undefined ? ` — ${update.percent}%` : "…"}
                    </b>
                    <div className="progress" aria-hidden="true">
                      <div className="fill" style={{ width: `${update.percent ?? 0}%` }} />
                    </div>
                  </>
                )}
                {update.phase === "ready" && (
                  <>
                    <b>arkDrop {update.version} is installed</b>
                    <span>Restart arkDrop to start using the new version.</span>
                  </>
                )}
              </div>
              {update.phase === "available" && (
                <>
                  <button className="btn primary small" onClick={() => void installUpdate()}>
                    Update now
                  </button>
                  <button className="btn subtle small" onClick={dismissUpdate}>
                    Later
                  </button>
                </>
              )}
              {update.phase === "ready" && (
                <button
                  className="btn primary small"
                  onClick={() => void restartApp().catch(() => undefined)}
                >
                  Restart now
                </button>
              )}
            </div>
          )}
          {page === "send" && (
            <SendPage
              accounts={accounts}
              accountsLoaded={accountsLoaded}
              account={account}
              folders={folders}
              folder={folder}
              files={filesWithDuplicates}
              totalBytes={totalBytes}
              check={check}
              hasDuplicates={hasDuplicates}
              connecting={connecting}
              onConnect={connect}
              onCancelConnect={() => void api.cancelConnect()}
              onChooseAccount={(a) => {
                setAccountId(a.id);
                setFolderId("root");
              }}
              onChooseFolder={setFolderId}
              onFoldersChanged={setFolders}
              onBrowse={async () => addPaths(await api.pickFiles())}
              onRemoveFile={(id) => setFiles((c) => c.filter((f) => f.id !== id))}
              onSend={sendFiles}
              onToast={showToast}
            />
          )}
          {page === "drives" && (
            <DrivesPage
              accounts={accounts}
              connecting={connecting}
              onConnect={connect}
              onCancelConnect={() => void api.cancelConnect()}
              onChanged={refreshAccounts}
              onToast={showToast}
            />
          )}
          {page === "activity" && (
            <ActivityPage queue={queue} onAction={queueAction} onGoSend={() => setPage("send")} />
          )}
          {page === "organize" && <OrganizePage account={account} onToast={showToast} />}
          {page === "settings" && (
            <SettingsPage
              update={update}
              onCheckForUpdates={() => void runUpdateCheck(false)}
              onInstallUpdate={() => void installUpdate()}
              themeChoice={themeChoice}
              onTheme={setThemeChoice}
              settings={settings}
              onSettingsChanged={refreshSettings}
              onToast={showToast}
              onAbout={() => setPage("about")}
            />
          )}
          {page === "about" && (
            <AboutPage onBack={() => setPage("settings")} onToast={showToast} />
          )}
        </main>
      </div>

      {toast && (
        <div className="toast" role="status">
          <CheckCircle2 size={17} />
          {toast}
        </div>
      )}
    </div>
  );
}

function StorageBar({ account }: { account: DriveAccount }) {
  if (account.needsReconnect) {
    return (
      <div className="storage">
        <div className="caption warn-text">Sign-in expired — reconnect this account.</div>
      </div>
    );
  }
  if (account.totalBytes <= 0) {
    return (
      <div className="storage">
        <div className="caption">{storageLabel(account)}</div>
      </div>
    );
  }
  const percent = storagePercent(account);
  return (
    <div className="storage">
      <div className="bar">
        <div
          className={`fill${percent >= 90 ? " full" : ""}`}
          style={{ width: `${percent}%` }}
        />
      </div>
      <div className="caption">{storageLabel(account)}</div>
    </div>
  );
}

interface SendPageProps {
  accounts: DriveAccount[];
  accountsLoaded: boolean;
  account: DriveAccount | undefined;
  folders: DriveFolder[];
  folder: DriveFolder;
  files: PickedFile[];
  totalBytes: number;
  check: { ok: boolean; reason?: string };
  hasDuplicates: boolean;
  connecting: boolean;
  onConnect: () => void;
  onCancelConnect: () => void;
  onChooseAccount: (a: DriveAccount) => void;
  onChooseFolder: (id: string) => void;
  onFoldersChanged: (folders: DriveFolder[]) => void;
  onBrowse: () => void;
  onRemoveFile: (id: string) => void;
  onSend: () => void;
  onToast: (m: string) => void;
}

function SendPage(props: SendPageProps) {
  const { account, files } = props;
  const [dragging, setDragging] = useState(false);
  const [newFolderName, setNewFolderName] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [addingExisting, setAddingExisting] = useState(false);

  const createFolder = async () => {
    if (!account || newFolderName === null) return;
    setCreatingFolder(true);
    try {
      const created = await api.createFolder(account.id, newFolderName);
      props.onFoldersChanged(mergeFolders(props.folders, [created]));
      props.onChooseFolder(created.id);
      setNewFolderName(null);
      props.onToast(`Folder "${created.name}" created in ${account.name}.`);
    } catch (error) {
      props.onToast(errorText(error));
    } finally {
      setCreatingFolder(false);
    }
  };

  const addExistingFolder = async () => {
    if (!account) return;
    setAddingExisting(true);
    try {
      const picked = await api.pickExistingFolders(account.id);
      if (picked.length > 0) {
        props.onFoldersChanged(mergeFolders(props.folders, picked));
        props.onChooseFolder(picked[0].id);
        props.onToast(
          picked.length === 1
            ? `Folder "${picked[0].name}" added from ${account.name}.`
            : `${picked.length} folders added from ${account.name}.`,
        );
      }
    } catch (error) {
      props.onToast(errorText(error));
    } finally {
      setAddingExisting(false);
    }
  };

  const removeExistingFolder = async (folder: DriveFolder) => {
    if (!account) return;
    try {
      await api.removeGrantedFolder(account.id, folder.id);
      const remaining = props.folders.filter((f) => f.id !== folder.id);
      props.onFoldersChanged(remaining);
      if (props.folder.id === folder.id) props.onChooseFolder("root");
      props.onToast(
        `"${folder.name}" removed from arkDrop. The folder itself is untouched in Google Drive.`,
      );
    } catch (error) {
      props.onToast(errorText(error));
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>Send files</h1>
          <p className="subtitle">
            Pick your files, choose where they go, and send — no need to open Drive in a browser.
          </p>
        </div>
      </div>

      {props.accountsLoaded && props.accounts.length === 0 ? (
        <div className="card empty">
          <div className="icon"><CloudUpload size={40} strokeWidth={1.5} /></div>
          <b>Connect your Google Drive</b>
          <p>
            Sign in once on Google&apos;s own page, and you can send files here
            in one click. arkDrop never sees your password, and it can only
            touch folders it creates and existing folders you add.
          </p>
          <div style={{ display: "flex", gap: 10, justifyContent: "center", marginTop: 18 }}>
            <button className="btn primary send" onClick={props.onConnect} disabled={props.connecting}>
              {props.connecting ? "Waiting for Google sign-in…" : "Connect Google Drive"}
            </button>
            {props.connecting && (
              <button className="btn" onClick={props.onCancelConnect}>
                Cancel
              </button>
            )}
          </div>
          {files.length > 0 && (
            <>
              <p style={{ marginTop: 18 }}>
                Your {files.length} file{files.length === 1 ? " is" : "s are"} ready
                below — connect your drive first, then press Send.
              </p>
              <div className="card file-list" style={{ textAlign: "left" }}>
                {files.map((f) => (
                  <div className="file-row" key={f.id}>
                    <div className="file-icon">{kindIcon(f.kind)}</div>
                    <div className="meta">
                      <div className="name">{f.name}</div>
                      <div className="detail">
                        <span>{formatBytes(f.size)}</span>
                      </div>
                    </div>
                    <button
                      className="btn subtle icon-only"
                      aria-label={`Remove ${f.name}`}
                      onClick={() => props.onRemoveFile(f.id)}
                    >
                      <X size={16} />
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      ) : (
        <>
          <h2 className="section-title">1. Where should they go?</h2>
          <div className="dest-grid">
            {props.accounts.map((a) => (
              <button
                key={a.id}
                className={`dest-card${account?.id === a.id ? " selected" : ""}`}
                onClick={() => props.onChooseAccount(a)}
                aria-pressed={account?.id === a.id}
              >
                <span className="row">
                  <b>{a.name}</b>
                  {account?.id === a.id && <Check className="check" size={17} />}
                </span>
                <span className="email">Google Drive · {a.email}</span>
                <StorageBar account={a} />
              </button>
            ))}
            <button
              className="dest-card"
              onClick={props.onConnect}
              disabled={props.connecting}
            >
              <span className="row">
                <Plus size={16} />
                <b>{props.connecting ? "Waiting for sign-in…" : "Connect another"}</b>
              </span>
              <span className="email">Add another Google account</span>
            </button>
          </div>
          {props.connecting && (
            <div style={{ marginTop: 10 }}>
              <button className="btn subtle small" onClick={props.onCancelConnect}>
                Cancel sign-in
              </button>
            </div>
          )}

          {account && (
            <>
              <h2 className="section-title">Folder in {account.name}</h2>
              <div className="folder-row">
                {props.folders.map((f) => (
                  <span key={f.id} className="chip-wrap">
                    <button
                      className={`chip${props.folder.id === f.id ? " selected" : ""}`}
                      onClick={() => props.onChooseFolder(f.id)}
                      aria-pressed={props.folder.id === f.id}
                      title={f.source === "existing" ? "Existing folder you added" : undefined}
                    >
                      <Folder size={15} />
                      {f.name}
                      {f.source === "existing" && (
                        <span className="chip-tag">Existing</span>
                      )}
                    </button>
                    {f.source === "existing" && (
                      <button
                        className="chip-remove"
                        aria-label={`Remove ${f.name} from arkDrop`}
                        title="Remove from arkDrop (folder stays in Drive)"
                        onClick={() => void removeExistingFolder(f)}
                      >
                        <X size={13} />
                      </button>
                    )}
                  </span>
                ))}
                {newFolderName === null ? (
                  <button className="chip" onClick={() => setNewFolderName("")}>
                    <Plus size={15} /> New folder
                  </button>
                ) : (
                  <span className="folder-create">
                    <input
                      className="text-input"
                      value={newFolderName}
                      onChange={(e) => setNewFolderName(e.target.value)}
                      placeholder="Folder name"
                      aria-label="New folder name"
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void createFolder();
                        if (e.key === "Escape") setNewFolderName(null);
                      }}
                    />
                    <button
                      className="btn primary small"
                      onClick={createFolder}
                      disabled={creatingFolder || !newFolderName.trim()}
                    >
                      Create
                    </button>
                    <button className="btn subtle small" onClick={() => setNewFolderName(null)}>
                      Cancel
                    </button>
                  </span>
                )}
                <button
                  className="chip"
                  onClick={() => void addExistingFolder()}
                  disabled={addingExisting}
                >
                  <Plus size={15} />
                  {addingExisting ? "Waiting for Google Picker…" : "Add existing folder"}
                </button>
                {addingExisting && (
                  <button className="btn subtle small" onClick={props.onCancelConnect}>
                    Cancel
                  </button>
                )}
              </div>
              <p className="hint" style={{ marginTop: 8 }}>
                For your privacy, arkDrop can only see folders it created itself
                plus existing folders you add here — never your whole Drive.
                New folders and added folders stay in this list.
              </p>
            </>
          )}

          <h2 className="section-title">2. Which files?</h2>
          <div
            className={`dropzone${dragging ? " dragging" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
            }}
          >
            <div className="icon">
              <CloudUpload size={36} strokeWidth={1.5} />
            </div>
            <b>Drag your files here</b>
            <p>Documents, photos, videos — anything on this computer.</p>
            <button className="btn" onClick={props.onBrowse}>
              Choose files
            </button>
          </div>

          {files.length > 0 && (
            <div className="card file-list">
              {files.map((f) => (
                <div className="file-row" key={f.id}>
                  <div className="file-icon">{kindIcon(f.kind)}</div>
                  <div className="meta">
                    <div className="name">{f.name}</div>
                    <div className="detail">
                      <span>{formatBytes(f.size)}</span>
                      {f.duplicate && (
                        <span className="warn-text">A file with this name is already there</span>
                      )}
                    </div>
                  </div>
                  <button
                    className="btn subtle icon-only"
                    aria-label={`Remove ${f.name}`}
                    onClick={() => props.onRemoveFile(f.id)}
                  >
                    <X size={16} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {props.hasDuplicates && (
            <div className="notice" role="note">
              <TriangleAlert size={17} />
              <span>
                One of these files has the same name as a file already in the folder.
                Sending keeps both files — nothing is overwritten.
              </span>
            </div>
          )}

          <div className="card send-bar">
            <div className="summary">
              <b>
                {files.length === 0
                  ? "No files chosen yet"
                  : `${files.length} file${files.length === 1 ? "" : "s"} · ${formatBytes(props.totalBytes)}`}
              </b>
              <span>
                {account
                  ? `To ${account.name} · ${props.folder.name}`
                  : "Choose a drive to continue"}
              </span>
            </div>
            {!props.check.ok && files.length > 0 && (
              <span className="warn-text" style={{ fontSize: 13 }}>{props.check.reason}</span>
            )}
            <button className="btn primary send" disabled={!props.check.ok} onClick={props.onSend}>
              <Send size={17} />
              Send
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function DrivesPage({
  accounts,
  connecting,
  onConnect,
  onCancelConnect,
  onChanged,
  onToast,
}: {
  accounts: DriveAccount[];
  connecting: boolean;
  onConnect: () => void;
  onCancelConnect: () => void;
  onChanged: () => Promise<void>;
  onToast: (m: string) => void;
}) {
  const disconnect = async (account: DriveAccount) => {
    try {
      await api.disconnectAccount(account.id);
      await onChanged();
      onToast(`${account.email} disconnected. Its files stay in Google Drive.`);
    } catch (error) {
      onToast(errorText(error));
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>My drives</h1>
          <p className="subtitle">
            All your Google Drive accounts in one place.
          </p>
        </div>
        <button className="btn primary" onClick={onConnect} disabled={connecting}>
          <Plus size={16} /> {connecting ? "Waiting for sign-in…" : "Connect Google Drive"}
        </button>
        {connecting && (
          <button className="btn" onClick={onCancelConnect}>
            Cancel
          </button>
        )}
      </div>

      {accounts.length === 0 ? (
        <div className="card empty">
          <div className="icon"><HardDrive size={36} strokeWidth={1.5} /></div>
          <b>No drives connected yet</b>
          <p>
            Connect your first Google Drive and it will appear here. You sign in
            on Google&apos;s own page — arkDrop never sees your password.
          </p>
        </div>
      ) : (
        <div className="card list-card">
          {accounts.map((a) => (
            <div className="list-row" key={a.id}>
              <div className="provider-mark google" aria-hidden="true">
                {accountInitial(a)}
              </div>
              <div className="grow">
                <div className="title">{a.name}</div>
                <div className="sub">Google Drive · {a.email}</div>
              </div>
              <StorageBar account={a} />
              {a.needsReconnect && (
                <button className="btn small" onClick={onConnect} disabled={connecting}>
                  <RefreshCw size={14} /> Reconnect
                </button>
              )}
              <button className="btn subtle small" onClick={() => void disconnect(a)}>
                Disconnect
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const STATUS_LABEL: Record<QueueItem["status"], string> = {
  waiting: "Waiting",
  sending: "Sending",
  paused: "Paused",
  done: "Sent",
  failed: "Could not send",
  cancelled: "Cancelled",
};

function ActivityPage({
  queue,
  onAction,
  onGoSend,
}: {
  queue: QueueItem[];
  onAction: (id: string, action: "pause" | "resume" | "cancel" | "retry") => void;
  onGoSend: () => void;
}) {
  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>Activity</h1>
          <p className="subtitle">Everything you have sent, and anything still on its way.</p>
        </div>
      </div>

      {queue.length === 0 ? (
        <div className="card empty">
          <div className="icon"><CloudUpload size={36} strokeWidth={1.5} /></div>
          <b>Nothing here yet</b>
          <p>Files you send will appear here with their progress.</p>
          <button className="btn primary" style={{ marginTop: 16 }} onClick={onGoSend}>
            Send your first file
          </button>
        </div>
      ) : (
        <>
        {(() => {
          const summary = batchSummary(queue);
          const active = queue.some(
            (q) => q.status === "sending" || q.status === "waiting" || q.status === "paused",
          );
          return active || summary.sent > 0 ? (
            <div className="card batch-summary">
              <div className="row">
                <b>
                  {summary.sent} of {summary.total} sent
                </b>
                <span className="sub">{summary.percent}%</span>
              </div>
              <div className="progress" aria-hidden="true">
                <div className="fill" style={{ width: `${summary.percent}%` }} />
              </div>
            </div>
          ) : null;
        })()}
        <div className="card list-card">
          {queue.map((q) => (
            <div className="list-row" key={q.id}>
              <div className="file-icon">{kindIcon(fileKind(q.fileName))}</div>
              <div className="grow">
                <div className="title">{q.fileName}</div>
                <div className="sub">
                  {formatBytes(q.size)} · To {q.destination}
                  {q.status === "sending" && q.speedBps
                    ? ` · ${formatSpeed(q.speedBps)}${q.etaLabel ? ` · ${q.etaLabel}` : ""}`
                    : ""}
                </div>
                {(q.status === "sending" || q.status === "paused" || q.status === "failed") && (
                  <div className="progress" aria-hidden="true">
                    <div className="fill" style={{ width: `${Math.round(q.progress * 100)}%` }} />
                  </div>
                )}
                {q.error && (
                  <div className="sub" style={{ color: "var(--danger)", marginTop: 4 }}>
                    {q.error}
                  </div>
                )}
              </div>
              <span className={`status ${q.status}`}>
                {q.status === "done" && <CheckCircle2 size={15} />}
                {q.status === "failed" && <CircleAlert size={15} />}
                {STATUS_LABEL[q.status]}
                {(q.status === "sending" || q.status === "paused") &&
                  ` · ${Math.round(q.progress * 100)}%`}
              </span>
              <div className="row-actions">
                {q.status === "sending" && (
                  <button className="btn subtle icon-only" aria-label="Pause" onClick={() => onAction(q.id, "pause")}>
                    <Pause size={16} />
                  </button>
                )}
                {q.status === "paused" && (
                  <button className="btn subtle icon-only" aria-label="Resume" onClick={() => onAction(q.id, "resume")}>
                    <Play size={16} />
                  </button>
                )}
                {(q.status === "failed" || q.status === "cancelled") && (
                  <button className="btn subtle icon-only" aria-label="Try again" onClick={() => onAction(q.id, "retry")}>
                    <RotateCcw size={16} />
                  </button>
                )}
                {(q.status === "sending" || q.status === "paused" || q.status === "waiting") && (
                  <button className="btn subtle icon-only" aria-label="Cancel" onClick={() => onAction(q.id, "cancel")}>
                    <X size={16} />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
        </>
      )}
    </div>
  );
}

const ORGANIZE_BEFORE = [
  "IMG_2041.jpg",
  "IMG_2042.jpg",
  "scan001.pdf",
  "document (3).docx",
  "VID_0091.mp4",
  "notes final FINAL.txt",
];

const ORGANIZE_AFTER: { folder: string; files: string[] }[] = [
  { folder: "Family photos · December 2026", files: ["Family photo 1.jpg", "Family photo 2.jpg"] },
  { folder: "Documents", files: ["Electricity bill — December.pdf", "Assignment 3.docx", "Study notes.txt"] },
  { folder: "Videos", files: ["Class presentation.mp4"] },
];

function OrganizePage({
  account,
  onToast,
}: {
  account: DriveAccount | undefined;
  onToast: (m: string) => void;
}) {
  const [prompt, setPrompt] = useState(
    "Group my photos by month, give documents clear names, and put videos in their own folder.",
  );
  const [planReady, setPlanReady] = useState(false);
  const [applied, setApplied] = useState(false);

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>Organize</h1>
          <p className="subtitle">
            Describe how you want a drive tidied, review the plan, and approve it.
            Nothing changes until you say so.
          </p>
        </div>
        <span className="badge accent">Coming in version 2</span>
      </div>

      <div className="card" style={{ padding: 18 }}>
        <div className="field">
          <label htmlFor="organize-prompt">
            How should {account?.name ?? "your drive"} be organized?
          </label>
          <textarea
            id="organize-prompt"
            className="textarea"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <p className="hint">
            Uses your own AI account key (ChatGPT, Claude, or similar), added in
            Settings. Only file names and types are shared — never your files —
            unless you allow it.
          </p>
        </div>
        <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
          <button
            className="btn primary"
            onClick={() => {
              setPlanReady(true);
              setApplied(false);
            }}
          >
            <Sparkles size={16} /> Make a plan
          </button>
          {planReady && !applied && (
            <button
              className="btn"
              onClick={() => {
                setApplied(true);
                onToast("Preview only: in version 2 this tidies the real drive, with Undo.");
              }}
            >
              <Check size={16} /> Approve changes
            </button>
          )}
          {applied && (
            <button
              className="btn"
              onClick={() => {
                setApplied(false);
                onToast("Preview only: everything put back the way it was.");
              }}
            >
              <RotateCcw size={16} /> Undo
            </button>
          )}
        </div>
      </div>

      {planReady && (
        <div className="before-after">
          <div className="card ba-panel">
            <h3>Now</h3>
            <ul>
              {ORGANIZE_BEFORE.map((name) => (
                <li key={name}>
                  {kindIcon(fileKind(name))}
                  <span>{name}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="ba-arrow" aria-hidden="true">
            <ArrowRight size={22} />
          </div>
          <div className="card ba-panel">
            <h3>{applied ? "Done (preview)" : "After — preview"}</h3>
            <ul>
              {ORGANIZE_AFTER.map((group) => (
                <li key={group.folder} style={{ display: "block" }}>
                  <span className="folder-line" style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <Folder size={16} /> {group.folder}
                  </span>
                  <ul style={{ marginLeft: 24, marginTop: 5 }}>
                    {group.files.map((name) => (
                      <li key={name}>
                        {kindIcon(fileKind(name))}
                        <span>{name}</span>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <div className="notice" role="note" style={{ marginTop: 18 }}>
        <TriangleAlert size={17} />
        <span>
          Organize never deletes anything and never moves a file without your
          approval. Every change can be undone.
        </span>
      </div>
    </div>
  );
}

function SettingsPage({
  update,
  onCheckForUpdates,
  onInstallUpdate,
  themeChoice,
  onTheme,
  settings,
  onSettingsChanged,
  onToast,
  onAbout,
}: {
  update: UpdateState;
  onCheckForUpdates: () => void;
  onInstallUpdate: () => void;
  themeChoice: ThemeChoice;
  onTheme: (t: ThemeChoice) => void;
  settings: SettingsView | null;
  onSettingsChanged: () => Promise<void>;
  onToast: (m: string) => void;
  onAbout: () => void;
}) {
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);



  const saveSecret = async () => {
    setBusy(true);
    try {
      await api.saveGoogleSecret(secret);
      setSecret("");
      await onSettingsChanged();
      onToast("App secret saved safely in Windows Credential Manager.");
    } catch (error) {
      onToast(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const importJson = async () => {
    try {
      const path = await api.pickJsonFile();
      if (!path) return;
      setBusy(true);
      await api.importGoogleJson(path);
      await onSettingsChanged();
      onToast("Imported. The secret is saved in Windows Credential Manager.");
    } catch (error) {
      onToast(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const clearSecret = async () => {
    try {
      await api.clearGoogleSecret();
      await onSettingsChanged();
      onToast("App secret removed from this computer.");
    } catch (error) {
      onToast(errorText(error));
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>Settings</h1>
          <p className="subtitle">Make arkDrop feel at home on this computer.</p>
        </div>
      </div>

      <h2 className="section-title">Appearance</h2>
      <div className="card list-card">
        <div className="setting-row">
          <div className="grow">
            <div className="title">Theme</div>
            <div className="sub">Follow Windows, or always use light or dark.</div>
          </div>
          <div className="segmented" role="group" aria-label="Theme">
            <button
              className={themeChoice === "system" ? "active" : ""}
              onClick={() => onTheme("system")}
            >
              <Monitor size={15} /> System
            </button>
            <button
              className={themeChoice === "light" ? "active" : ""}
              onClick={() => onTheme("light")}
            >
              <Sun size={15} /> Light
            </button>
            <button
              className={themeChoice === "dark" ? "active" : ""}
              onClick={() => onTheme("dark")}
            >
              <Moon size={15} /> Dark
            </button>
          </div>
        </div>
      </div>

      <h2 className="section-title">Google Drive connection</h2>
      <div className="card list-card">
        <div className="setting-row">
          <div className="grow">
            <div className="title">Google sign-in</div>
            <div className="sub">
              {settings?.googleSecretEmbedded
                ? "Ready. Just connect your Google account — there is nothing to set up here."
                : settings?.googleSecretSaved
                  ? "Saved in Windows Credential Manager. It is never shown again."
                  : "Paste the app secret once, or import the JSON file downloaded from Google. It is stored only in Windows Credential Manager — never in a file, and never sent anywhere except Google."}
            </div>
          </div>
          {!settings?.googleSecretEmbedded && (
          <div className="field">
            <input
              className="text-input"
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder={settings?.googleSecretSaved ? "Saved — paste to replace" : "Paste app secret"}
              aria-label="Google app secret"
              autoComplete="off"
              spellCheck={false}
            />
            <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
              <button className="btn primary small" onClick={saveSecret} disabled={busy || !secret.trim()}>
                Save secret
              </button>
              <button className="btn small" onClick={importJson} disabled={busy}>
                Import JSON file…
              </button>
              {settings?.googleSecretSaved && (
                <button className="btn subtle small" onClick={clearSecret} disabled={busy}>
                  Remove
                </button>
              )}
            </div>
          </div>
          )}
        </div>
        <div className="setting-row">
          <div className="grow">
            <div className="title">Your AI key (version 2)</div>
            <div className="sub">
              For Organize. Stored safely by Windows, never shown again in full.
            </div>
          </div>
          <div className="field">
            <input
              className="text-input"
              type="password"
              placeholder="••••••••••••••••"
              aria-label="Your AI key"
              autoComplete="off"
              disabled
            />
            <p className="hint">Available when Organize arrives in version 2.</p>
          </div>
        </div>
      </div>

      <h2 className="section-title">Updates</h2>
      <div className="card list-card">
        <div className="setting-row">
          <RefreshCw size={18} color="var(--text-secondary)" />
          <div className="grow">
            <div className="title">arkDrop {APP_VERSION}</div>
            <div className="sub">
              {update.phase === "checking"
                ? "Checking for updates…"
                : update.phase === "available"
                  ? `arkDrop ${update.version} is available.`
                  : update.phase === "downloading"
                    ? `Downloading arkDrop ${update.version}${update.percent !== undefined ? ` — ${update.percent}%` : "…"}`
                    : (update.message ??
                      "arkDrop checks quietly after it starts. Updates install only when you choose.")}
            </div>
          </div>
          {update.phase === "available" ? (
            <button className="btn primary small" onClick={onInstallUpdate}>
              Update now
            </button>
          ) : update.phase === "ready" ? (
            <button
              className="btn primary small"
              onClick={() => void restartApp().catch(() => undefined)}
            >
              Restart now
            </button>
          ) : (
            <button
              className="btn small"
              onClick={onCheckForUpdates}
              disabled={update.phase === "checking" || update.phase === "downloading"}
            >
              Check for updates
            </button>
          )}
        </div>
      </div>

      <h2 className="section-title">About</h2>
      <div className="card list-card">
        <button type="button" className="setting-row row-button" onClick={onAbout}>
          <img src="/logo.svg" alt="" width={36} height={36} style={{ borderRadius: 8 }} />
          <div className="grow">
            <div className="title">arkDrop {APP_VERSION}</div>
            <div className="sub">
              Send files to any of your drives in one click. Part of the ARK Ecosystem.
            </div>
          </div>
          <ChevronRight size={17} color="var(--text-tertiary)" />
        </button>
        <div className="setting-row">
          <Trash2 size={18} color="var(--text-secondary)" />
          <div className="grow">
            <div className="title">Your files stay yours</div>
            <div className="sub">
              arkDrop sends files straight from this computer to your drive.
              There is no arkDrop server in between.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const DEVELOPER_LINKS: { label: string; detail: string; url: string; mail?: boolean }[] = [
  { label: "GitHub", detail: "github.com/AbdurRahmanKhan000", url: "https://github.com/AbdurRahmanKhan000" },
  { label: "LinkedIn", detail: "Connect with me professionally", url: "https://www.linkedin.com/in/abdur-rahman-khan-a51ba33ab/" },
  { label: "Portfolio", detail: "My projects and work", url: "https://portfolio-arkmfk.vercel.app/" },
  { label: "arkDrop website", detail: "abdurrahmankhan000.github.io/arkDrop", url: "https://abdurrahmankhan000.github.io/arkDrop/" },
  { label: "Email", detail: "arkmfk27@gmail.com", url: "mailto:arkmfk27@gmail.com", mail: true },
];

function AboutPage({ onBack, onToast }: { onBack: () => void; onToast: (m: string) => void }) {
  const open = async (url: string) => {
    try {
      await api.openExternalLink(url);
    } catch (error) {
      onToast(errorText(error));
    }
  };
  return (
    <div className="page">
      <button type="button" className="btn subtle small back-button" onClick={onBack}>
        <ArrowLeft size={15} /> Back to Settings
      </button>
      <div className="page-head">
        <img src="/logo.svg" alt="" width={56} height={56} style={{ borderRadius: 12 }} />
        <div className="grow">
          <h1>arkDrop {APP_VERSION}</h1>
          <p className="subtitle">
            Send files to your Google Drive in one click. Part of the ARK Ecosystem.
          </p>
        </div>
      </div>

      <h2 className="section-title">About the developer</h2>
      <div className="card list-card">
        <div className="setting-row">
          <div className="grow">
            <div className="title">Abdur Rahman Khan</div>
            <div className="sub">
              Software Engineering student at the University of Engineering and
              Technology Peshawar, and the developer behind the ARK Ecosystem —
              a family of free tools built to make everyday computer work simpler.
              arkDrop is one of them: your files go straight from your PC to your
              Google Drive, with no server in between.
            </div>
          </div>
        </div>
      </div>

      <h2 className="section-title">Connect</h2>
      <div className="card list-card">
        {DEVELOPER_LINKS.map((link) => (
          <button
            key={link.url}
            type="button"
            className="setting-row row-button"
            onClick={() => void open(link.url)}
          >
            {link.mail ? (
              <Mail size={18} color="var(--text-secondary)" />
            ) : (
              <Globe size={18} color="var(--text-secondary)" />
            )}
            <div className="grow">
              <div className="title">{link.label}</div>
              <div className="sub">{link.detail}</div>
            </div>
            <ExternalLink size={15} color="var(--text-tertiary)" />
          </button>
        ))}
      </div>
    </div>
  );
}
