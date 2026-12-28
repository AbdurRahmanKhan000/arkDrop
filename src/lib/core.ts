// Core, framework-free logic for arkDrop. Kept pure so it can be unit
// tested without the UI, and mirrored by the Rust core in src-tauri.

export interface DriveAccount {
  id: string;
  name: string;
  email: string;
  usedBytes: number;
  totalBytes: number; // 0 = no limit reported by Google
  needsReconnect: boolean;
}

export interface DriveFolder {
  id: string;
  name: string;
  /** "app" = created by arkDrop, "existing" = added via Google Picker, "root" = My Drive. */
  source?: "app" | "existing" | "root";
}

/** Merge folder lists, de-duplicated by ID (first occurrence wins). */
export function mergeFolders(...lists: DriveFolder[][]): DriveFolder[] {
  const seen = new Set<string>();
  const out: DriveFolder[] = [];
  for (const list of lists) {
    for (const folder of list) {
      if (!seen.has(folder.id)) {
        seen.add(folder.id);
        out.push(folder);
      }
    }
  }
  return out;
}

/** Plain storage line for a destination card. */
export function storageLabel(account: DriveAccount): string {
  if (account.totalBytes > 0) {
    return `${formatBytes(account.usedBytes)} of ${formatBytes(account.totalBytes)} used`;
  }
  return `${formatBytes(account.usedBytes)} used`;
}

export interface PickedFile {
  id: string;
  path: string;
  name: string;
  size: number;
  kind: FileKind;
  duplicate?: boolean;
}

export type FileKind =
  | "document"
  | "image"
  | "video"
  | "audio"
  | "archive"
  | "spreadsheet"
  | "presentation"
  | "other";

export type QueueStatus =
  | "waiting"
  | "sending"
  | "paused"
  | "done"
  | "failed"
  | "cancelled";

export interface QueueItem {
  id: string;
  fileName: string;
  size: number;
  destination: string;
  status: QueueStatus;
  progress: number; // 0..1
  error?: string;
  /** Live sending speed in bytes/second, while sending. */
  speedBps?: number;
  /** Plain-words time remaining, while sending. */
  etaLabel?: string;
}

/** One progress reading, for speed estimation. */
export interface SpeedSample {
  atMs: number;
  sentBytes: number;
}

/**
 * Add a progress reading and estimate the current speed from the last
 * few seconds, so the number is steady instead of jumping with every
 * chunk. Returns the pruned samples plus bytes/second (null until
 * there is enough movement to judge).
 */
export function estimateSpeed(
  samples: SpeedSample[],
  sample: SpeedSample,
  windowMs = 8000,
): { samples: SpeedSample[]; bytesPerSecond: number | null } {
  const kept = samples.filter((s) => sample.atMs - s.atMs <= windowMs);
  // Keep one older reading as the window's starting point.
  const older = samples.filter((s) => sample.atMs - s.atMs > windowMs);
  const base = older.length > 0 ? [older[older.length - 1]] : [];
  const next = [...base, ...kept, sample].filter(
    (s, i, all) => i === 0 || s.atMs > all[i - 1].atMs,
  );
  const first = next[0];
  const last = next[next.length - 1];
  const elapsedMs = last.atMs - first.atMs;
  const moved = last.sentBytes - first.sentBytes;
  if (next.length < 2 || elapsedMs < 1000 || moved <= 0) {
    return { samples: next, bytesPerSecond: null };
  }
  return { samples: next, bytesPerSecond: (moved / elapsedMs) * 1000 };
}

/** "2.4 MB/s", "850 KB/s" — plain speed for the Activity list. */
export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return "";
  return `${formatBytes(bytesPerSecond)}/s`;
}

/** Plain-words time remaining: "about 2 min left". */
export function formatEta(remainingBytes: number, bytesPerSecond: number): string {
  if (
    !Number.isFinite(remainingBytes) ||
    !Number.isFinite(bytesPerSecond) ||
    remainingBytes <= 0 ||
    bytesPerSecond <= 0
  ) {
    return "";
  }
  const seconds = remainingBytes / bytesPerSecond;
  if (seconds < 10) return "a few seconds left";
  if (seconds < 60) return `about ${Math.max(10, Math.round(seconds / 5) * 5)} seconds left`;
  if (seconds < 3600) {
    const minutes = Math.round(seconds / 60);
    return `about ${minutes} min left`;
  }
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  return minutes > 0
    ? `about ${hours} hr ${minutes} min left`
    : `about ${hours} hr left`;
}

/** Batch summary for Activity: how many sent, overall percent. */
export function batchSummary(queue: QueueItem[]): {
  sent: number;
  total: number;
  percent: number;
} {
  const totalBytes = queue.reduce((sum, q) => sum + q.size, 0);
  const sentBytes = queue.reduce(
    (sum, q) => sum + q.size * Math.min(1, Math.max(0, q.progress)),
    0,
  );
  return {
    sent: queue.filter((q) => q.status === "done").length,
    total: queue.length,
    percent: totalBytes > 0 ? Math.round((sentBytes / totalBytes) * 100) : 0,
  };
}

/** Human-readable file size, e.g. 1536 -> "1.5 KB". */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const text = value >= 100 ? value.toFixed(0) : value.toFixed(1).replace(/\.0$/, "");
  return `${text} ${units[unit]}`;
}

const KIND_BY_EXTENSION: Record<string, FileKind> = {
  doc: "document", docx: "document", pdf: "document", txt: "document",
  md: "document", rtf: "document", odt: "document",
  png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image",
  svg: "image", bmp: "image", heic: "image",
  mp4: "video", mov: "video", mkv: "video", webm: "video", avi: "video",
  mp3: "audio", wav: "audio", flac: "audio", m4a: "audio", ogg: "audio",
  zip: "archive", rar: "archive", "7z": "archive", tar: "archive", gz: "archive",
  xls: "spreadsheet", xlsx: "spreadsheet", csv: "spreadsheet", ods: "spreadsheet",
  ppt: "presentation", pptx: "presentation", odp: "presentation",
};

export function fileKind(name: string): FileKind {
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return "other";
  return KIND_BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? "other";
}

/** Names already present (case-insensitive), used for the duplicate warning. */
export function findDuplicates(
  incoming: string[],
  existing: string[],
): Set<string> {
  const seen = new Set(existing.map((n) => n.toLowerCase()));
  const duplicates = new Set<string>();
  for (const name of incoming) {
    const key = name.toLowerCase();
    if (seen.has(key)) duplicates.add(name);
    seen.add(key);
  }
  return duplicates;
}

export interface DestinationCheck {
  ok: boolean;
  reason?: string;
}

/** A destination is usable only with a connected account, a folder, and room. */
export function validateDestination(
  account: DriveAccount | undefined,
  folder: string,
  totalFileBytes: number,
): DestinationCheck {
  if (!account) return { ok: false, reason: "Connect a Google Drive first." };
  if (account.needsReconnect)
    return { ok: false, reason: "This account needs reconnecting first." };
  if (!folder.trim()) return { ok: false, reason: "Choose a folder first." };
  if (totalFileBytes <= 0) return { ok: false, reason: "Add at least one file." };
  if (account.totalBytes > 0) {
    const free = account.totalBytes - account.usedBytes;
    if (totalFileBytes > free) {
      return {
        ok: false,
        reason: `Not enough space on ${account.name}. ${formatBytes(free)} free, ${formatBytes(totalFileBytes)} needed.`,
      };
    }
  }
  return { ok: true };
}

/** Queue state machine. Illegal transitions return the item unchanged. */
export function transition(item: QueueItem, next: QueueStatus): QueueItem {
  const allowed: Record<QueueStatus, QueueStatus[]> = {
    waiting: ["sending", "cancelled"],
    sending: ["paused", "done", "failed", "cancelled"],
    paused: ["sending", "cancelled"],
    done: [],
    failed: ["waiting", "sending", "cancelled"],
    cancelled: ["waiting", "sending"],
  };
  if (!allowed[item.status].includes(next)) return item;
  const progress = next === "done" ? 1 : item.progress;
  return {
    ...item,
    status: next,
    progress,
    error: next === "sending" || next === "waiting" ? undefined : item.error,
  };
}

export function storagePercent(account: DriveAccount): number {
  if (account.totalBytes <= 0) return 0;
  return Math.min(100, Math.round((account.usedBytes / account.totalBytes) * 100));
}

export function accountInitial(account: DriveAccount): string {
  const source = account.name.trim() || account.email.trim();
  return source ? source[0].toUpperCase() : "G";
}
