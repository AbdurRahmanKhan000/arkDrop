// Core, framework-free logic for arkDrop. Kept pure so it can be unit
// tested without the UI, and mirrored by the Rust core in src-tauri.

export type Provider = "google" | "microsoft";

export interface DriveAccount {
  id: string;
  label: string;
  provider: Provider;
  email: string;
  usedBytes: number;
  totalBytes: number;
  demo: boolean;
  folders: string[];
}

export interface PickedFile {
  id: string;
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

/** A destination is usable only with an account, a folder, and room to spare. */
export function validateDestination(
  account: DriveAccount | undefined,
  folder: string,
  totalFileBytes: number,
): DestinationCheck {
  if (!account) return { ok: false, reason: "Choose a drive first." };
  if (!folder.trim()) return { ok: false, reason: "Choose a folder first." };
  if (totalFileBytes <= 0) return { ok: false, reason: "Add at least one file." };
  const free = account.totalBytes - account.usedBytes;
  if (totalFileBytes > free) {
    return {
      ok: false,
      reason: `Not enough space on ${account.label}. ${formatBytes(free)} free, ${formatBytes(totalFileBytes)} needed.`,
    };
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
    failed: ["waiting", "cancelled"],
    cancelled: ["waiting"],
  };
  if (!allowed[item.status].includes(next)) return item;
  const progress =
    next === "done" ? 1 : next === "waiting" ? 0 : item.progress;
  return { ...item, status: next, progress, error: next === "waiting" ? undefined : item.error };
}

/** Advance a sending item by a fraction; reaching 1 completes it. */
export function advance(item: QueueItem, fraction: number): QueueItem {
  if (item.status !== "sending") return item;
  const progress = Math.min(1, Math.max(0, item.progress + fraction));
  return progress >= 1
    ? { ...item, progress: 1, status: "done" }
    : { ...item, progress };
}

export function storagePercent(account: DriveAccount): number {
  if (account.totalBytes <= 0) return 0;
  return Math.min(100, Math.round((account.usedBytes / account.totalBytes) * 100));
}
