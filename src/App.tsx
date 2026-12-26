import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Archive,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  CloudUpload,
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
  advance,
  fileKind,
  findDuplicates,
  formatBytes,
  storagePercent,
  transition,
  validateDestination,
  type DriveAccount,
  type FileKind,
  type PickedFile,
  type QueueItem,
} from "./lib/core";

type Page = "send" | "drives" | "activity" | "organize" | "settings";
type ThemeChoice = "system" | "light" | "dark";

const GB = 1024 ** 3;

// Sample accounts so the app can be explored before real sign-in is set up.
// Every sample is labelled "Demo" in the interface.
const SAMPLE_ACCOUNTS: DriveAccount[] = [
  {
    id: "personal",
    label: "Personal Drive",
    provider: "google",
    email: "you@gmail.com",
    usedBytes: 9.4 * GB,
    totalBytes: 15 * GB,
    demo: true,
    folders: ["Documents", "Photos", "Family", "Backups"],
  },
  {
    id: "university",
    label: "University Drive",
    provider: "google",
    email: "you@university.edu.pk",
    usedBytes: 22.1 * GB,
    totalBytes: 30 * GB,
    demo: true,
    folders: ["Semester 3", "Assignments", "Lectures", "Projects"],
  },
  {
    id: "onedrive",
    label: "OneDrive",
    provider: "microsoft",
    email: "you@outlook.com",
    usedBytes: 3.2 * GB,
    totalBytes: 5 * GB,
    demo: true,
    folders: ["Documents", "Pictures", "Desktop"],
  },
];

const SAMPLE_FILES: PickedFile[] = [
  { id: "s1", name: "Assignment 3 - Final.docx", size: 248_000, kind: "document" },
  { id: "s2", name: "Class presentation.mp4", size: 186 * 1024 ** 2, kind: "video" },
  { id: "s3", name: "Team photo.jpg", size: 4.6 * 1024 ** 2, kind: "image", duplicate: true },
];

const SAMPLE_QUEUE: QueueItem[] = [
  {
    id: "q-done",
    fileName: "Semester notes.pdf",
    size: 8.2 * 1024 ** 2,
    destination: "University Drive · Semester 3",
    status: "done",
    progress: 1,
  },
  {
    id: "q-failed",
    fileName: "Lecture recording.mp4",
    size: 412 * 1024 ** 2,
    destination: "Personal Drive · Backups",
    status: "failed",
    progress: 0.63,
    error: "Connection was lost. You can try again — it will continue where it stopped.",
  },
];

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
    // Running in a plain browser (preview) — window controls are decorative.
  }
}

export default function App() {
  const { choice: themeChoice, setChoice: setThemeChoice } = useTheme();
  const [page, setPage] = useState<Page>("send");
  const [accounts] = useState<DriveAccount[]>(SAMPLE_ACCOUNTS);
  const [accountId, setAccountId] = useState("university");
  const [folder, setFolder] = useState("Semester 3");
  const [files, setFiles] = useState<PickedFile[]>(SAMPLE_FILES);
  const [queue, setQueue] = useState<QueueItem[]>(SAMPLE_QUEUE);
  const [dragging, setDragging] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const account = accounts.find((a) => a.id === accountId);
  const totalBytes = useMemo(() => files.reduce((sum, f) => sum + f.size, 0), [files]);
  const check = validateDestination(account, folder, totalBytes);
  const hasDuplicates = files.some((f) => f.duplicate);
  const activeCount = queue.filter(
    (q) => q.status === "sending" || q.status === "waiting" || q.status === "paused",
  ).length;

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4200);
  }, []);

  // Demo transfer engine: advances sending items until they complete.
  // Replaced by the real upload engine once accounts are connected.
  useEffect(() => {
    if (!queue.some((q) => q.status === "sending")) return;
    const timer = window.setInterval(() => {
      setQueue((current) =>
        current.map((q) => advance(q, 0.02 + Math.random() * 0.05)),
      );
    }, 240);
    return () => window.clearInterval(timer);
  }, [queue]);

  const addFiles = useCallback(
    (incoming: FileList | File[]) => {
      const list = Array.from(incoming);
      if (list.length === 0) return;
      setFiles((current) => {
        const duplicates = findDuplicates(
          list.map((f) => f.name),
          current.map((f) => f.name),
        );
        const added: PickedFile[] = list.map((f, i) => ({
          id: `f-${Date.now()}-${i}`,
          name: f.name,
          size: f.size,
          kind: fileKind(f.name),
          duplicate: duplicates.has(f.name),
        }));
        return [...current, ...added];
      });
    },
    [],
  );

  const chooseAccount = (next: DriveAccount) => {
    setAccountId(next.id);
    setFolder(next.folders[0] ?? "");
  };

  const sendFiles = () => {
    if (!account || !check.ok) return;
    const items: QueueItem[] = files.map((f, i) => ({
      id: `q-${Date.now()}-${i}`,
      fileName: f.name,
      size: f.size,
      destination: `${account.label} · ${folder}`,
      status: "sending",
      progress: 0,
    }));
    setQueue((current) => [...items, ...current]);
    setFiles([]);
    setPage("activity");
    showToast(
      account.demo
        ? "Demo mode: showing how sending will look. Connect a real account to send for real."
        : `Sending ${items.length} file${items.length === 1 ? "" : "s"} to ${account.label}.`,
    );
  };

  const queueAction = (id: string, action: "pause" | "resume" | "cancel" | "retry") => {
    setQueue((current) =>
      current.map((q) => {
        if (q.id !== id) return q;
        if (action === "pause") return transition(q, "paused");
        if (action === "resume") return transition(q, "sending");
        if (action === "cancel") return transition(q, "cancelled");
        return transition(transition(q, "waiting"), "sending");
      }),
    );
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
        <span className="badge">Demo mode</span>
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
            <div className="avatar" aria-hidden="true">A</div>
            <div className="who">
              <b>Your drives</b>
              <span>{accounts.length} connected (demo)</span>
            </div>
          </div>
        </nav>

        <main className="content">
          {page === "send" && (
            <SendPage
              accounts={accounts}
              account={account}
              folder={folder}
              files={files}
              totalBytes={totalBytes}
              check={check}
              hasDuplicates={hasDuplicates}
              dragging={dragging}
              setDragging={setDragging}
              onChooseAccount={chooseAccount}
              onChooseFolder={setFolder}
              onAddFiles={addFiles}
              onRemoveFile={(id) => setFiles((c) => c.filter((f) => f.id !== id))}
              onBrowse={() => fileInput.current?.click()}
              onSend={sendFiles}
            />
          )}
          {page === "drives" && (
            <DrivesPage accounts={accounts} onToast={showToast} />
          )}
          {page === "activity" && (
            <ActivityPage queue={queue} onAction={queueAction} onGoSend={() => setPage("send")} />
          )}
          {page === "organize" && <OrganizePage account={account} onToast={showToast} />}
          {page === "settings" && (
            <SettingsPage themeChoice={themeChoice} onTheme={setThemeChoice} onToast={showToast} />
          )}
        </main>
      </div>

      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files) addFiles(e.target.files);
          e.target.value = "";
        }}
      />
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
  const percent = storagePercent(account);
  return (
    <div className="storage">
      <div className="bar">
        <div
          className={`fill${percent >= 90 ? " full" : ""}`}
          style={{ width: `${percent}%` }}
        />
      </div>
      <div className="caption">
        {formatBytes(account.usedBytes)} of {formatBytes(account.totalBytes)} used
      </div>
    </div>
  );
}

interface SendPageProps {
  accounts: DriveAccount[];
  account: DriveAccount | undefined;
  folder: string;
  files: PickedFile[];
  totalBytes: number;
  check: { ok: boolean; reason?: string };
  hasDuplicates: boolean;
  dragging: boolean;
  setDragging: (v: boolean) => void;
  onChooseAccount: (a: DriveAccount) => void;
  onChooseFolder: (f: string) => void;
  onAddFiles: (files: FileList | File[]) => void;
  onRemoveFile: (id: string) => void;
  onBrowse: () => void;
  onSend: () => void;
}

function SendPage(props: SendPageProps) {
  const { account, files } = props;
  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>Send files</h1>
          <p className="subtitle">
            Pick your files, choose where they go, and send — no need to open Drive in a browser.
          </p>
        </div>
        <span className="badge accent">Demo accounts</span>
      </div>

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
              <b>{a.label}</b>
              {account?.id === a.id && <Check className="check" size={17} />}
            </span>
            <span className="email">
              {a.provider === "google" ? "Google Drive" : "OneDrive"} · {a.email}
            </span>
            <StorageBar account={a} />
          </button>
        ))}
      </div>

      {account && (
        <>
          <h2 className="section-title">Folder in {account.label}</h2>
          <div className="folder-row">
            {account.folders.map((f) => (
              <button
                key={f}
                className={`chip${props.folder === f ? " selected" : ""}`}
                onClick={() => props.onChooseFolder(f)}
                aria-pressed={props.folder === f}
              >
                <Folder size={15} />
                {f}
              </button>
            ))}
            <button className="chip" disabled title="Available when a real account is connected">
              <Plus size={15} /> New folder
            </button>
          </div>
        </>
      )}

      <h2 className="section-title">2. Which files?</h2>
      <div
        className={`dropzone${props.dragging ? " dragging" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          props.setDragging(true);
        }}
        onDragLeave={() => props.setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          props.setDragging(false);
          props.onAddFiles(e.dataTransfer.files);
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
            Sending will keep both — the new one gets a number added, so nothing is overwritten.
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
              ? `To ${account.label} · ${props.folder}${account.demo ? " (demo)" : ""}`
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
    </div>
  );
}

function DrivesPage({
  accounts,
  onToast,
}: {
  accounts: DriveAccount[];
  onToast: (m: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>My drives</h1>
          <p className="subtitle">
            Connect all your Google Drive and OneDrive accounts in one place.
          </p>
        </div>
        <button className="btn primary" onClick={() => setAdding((v) => !v)}>
          <Plus size={16} /> Add a drive
        </button>
      </div>

      {adding && (
        <div className="card" style={{ padding: 18, marginBottom: 16 }}>
          <b style={{ display: "block", marginBottom: 6 }}>Connect an account</b>
          <p style={{ color: "var(--text-secondary)", fontSize: 13.5, marginBottom: 14 }}>
            You will sign in on Google&apos;s or Microsoft&apos;s own page — arkDrop never
            sees your password. Real sign-in switches on once the app is registered
            with Google and Microsoft; until then these accounts are demos.
          </p>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button
              className="btn"
              onClick={() => onToast("Google sign-in will open here once registration is complete.")}
            >
              Connect Google Drive
            </button>
            <button
              className="btn"
              onClick={() => onToast("Microsoft sign-in will open here once registration is complete.")}
            >
              Connect OneDrive
            </button>
            <button className="btn subtle" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="card list-card">
        {accounts.map((a) => (
          <div className="list-row" key={a.id}>
            <div className={`provider-mark ${a.provider}`} aria-hidden="true">
              {a.provider === "google" ? "G" : "O"}
            </div>
            <div className="grow">
              <div className="title">
                {a.label}
                {a.demo && <span className="badge">Demo</span>}
              </div>
              <div className="sub">
                {a.provider === "google" ? "Google Drive" : "OneDrive"} · {a.email}
              </div>
            </div>
            <StorageBar account={a} />
            <button
              className="btn subtle small"
              onClick={() => onToast(`${a.label} is a demo account, so there is nothing to disconnect yet.`)}
            >
              Disconnect
            </button>
          </div>
        ))}
      </div>

      <p style={{ color: "var(--text-secondary)", fontSize: 13, marginTop: 16 }}>
        Tip: give each drive a friendly name like “University” or “Family photos”
        so you always send to the right place.
      </p>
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
        <span className="badge accent">Demo transfers</span>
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
        <div className="card list-card">
          {queue.map((q) => (
            <div className="list-row" key={q.id}>
              <div className="file-icon">{kindIcon(fileKind(q.fileName))}</div>
              <div className="grow">
                <div className="title">{q.fileName}</div>
                <div className="sub">
                  {formatBytes(q.size)} · To {q.destination}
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
                {q.status === "sending" && ` · ${Math.round(q.progress * 100)}%`}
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
            How should {account?.label ?? "your drive"} be organized?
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
                onToast("Demo: plan applied. In version 2 this tidies the real drive, with Undo.");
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
                onToast("Demo: everything put back the way it was.");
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
            <h3>{applied ? "Done (demo)" : "After — preview"}</h3>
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
  themeChoice,
  onTheme,
  onToast,
}: {
  themeChoice: ThemeChoice;
  onTheme: (t: ThemeChoice) => void;
  onToast: (m: string) => void;
}) {
  const [googleClientId, setGoogleClientId] = useState(
    () => localStorage.getItem("arkdrop-google-client-id") ?? "",
  );
  const [microsoftClientId, setMicrosoftClientId] = useState(
    () => localStorage.getItem("arkdrop-microsoft-client-id") ?? "",
  );

  const save = () => {
    localStorage.setItem("arkdrop-google-client-id", googleClientId.trim());
    localStorage.setItem("arkdrop-microsoft-client-id", microsoftClientId.trim());
    onToast("Settings saved on this computer.");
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

      <h2 className="section-title">Connecting real accounts</h2>
      <div className="card list-card">
        <div className="setting-row">
          <div className="grow">
            <div className="title">Google app ID</div>
            <div className="sub">
              From your Google Cloud registration. This is a public ID, not a password.
            </div>
          </div>
          <div className="field">
            <input
              className="text-input"
              value={googleClientId}
              onChange={(e) => setGoogleClientId(e.target.value)}
              placeholder="1234567890-abc….apps.googleusercontent.com"
              aria-label="Google app ID"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </div>
        <div className="setting-row">
          <div className="grow">
            <div className="title">Microsoft app ID</div>
            <div className="sub">
              From your Microsoft app registration. Also a public ID, not a password.
            </div>
          </div>
          <div className="field">
            <input
              className="text-input"
              value={microsoftClientId}
              onChange={(e) => setMicrosoftClientId(e.target.value)}
              placeholder="00000000-0000-0000-0000-000000000000"
              aria-label="Microsoft app ID"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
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

      <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
        <button className="btn primary" onClick={save}>
          Save settings
        </button>
      </div>

      <h2 className="section-title">About</h2>
      <div className="card list-card">
        <div className="setting-row">
          <img src="/logo.svg" alt="" width={36} height={36} style={{ borderRadius: 8 }} />
          <div className="grow">
            <div className="title">arkDrop 0.1.0</div>
            <div className="sub">
              Send files to any of your drives in one click. Part of the ARK Ecosystem.
            </div>
          </div>
          <ChevronRight size={17} color="var(--text-tertiary)" />
        </div>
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
