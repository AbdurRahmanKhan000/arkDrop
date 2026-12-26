import { describe, expect, it } from "vitest";
import {
  advance,
  fileKind,
  findDuplicates,
  formatBytes,
  storagePercent,
  transition,
  validateDestination,
  type DriveAccount,
  type QueueItem,
} from "./core";

const account: DriveAccount = {
  id: "a1",
  label: "Personal Drive",
  provider: "google",
  email: "you@example.com",
  usedBytes: 10 * 1024 ** 3,
  totalBytes: 15 * 1024 ** 3,
  demo: true,
  folders: ["Documents"],
};

const item = (status: QueueItem["status"], progress = 0): QueueItem => ({
  id: "q1",
  fileName: "notes.docx",
  size: 1024,
  destination: "Personal Drive",
  status,
  progress,
});

describe("formatBytes", () => {
  it("formats plain bytes and scaled units", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 ** 2)).toBe("5 MB");
    expect(formatBytes(2.4 * 1024 ** 3)).toBe("2.4 GB");
  });
  it("never returns nonsense for bad input", () => {
    expect(formatBytes(-5)).toBe("0 B");
    expect(formatBytes(Number.NaN)).toBe("0 B");
  });
});

describe("fileKind", () => {
  it("classifies by extension, case-insensitively", () => {
    expect(fileKind("Report.DOCX")).toBe("document");
    expect(fileKind("photo.heic")).toBe("image");
    expect(fileKind("lecture.mp4")).toBe("video");
    expect(fileKind("backup.7z")).toBe("archive");
    expect(fileKind("no-extension")).toBe("other");
  });
});

describe("findDuplicates", () => {
  it("flags names already present and repeats in the batch", () => {
    const dupes = findDuplicates(
      ["a.docx", "B.docx", "b.docx", "c.docx"],
      ["A.docx"],
    );
    expect([...dupes].sort()).toEqual(["a.docx", "b.docx"]);
  });
});

describe("validateDestination", () => {
  it("accepts a destination with room", () => {
    expect(validateDestination(account, "Documents", 1024).ok).toBe(true);
  });
  it("rejects missing account, folder, files, and overflow", () => {
    expect(validateDestination(undefined, "Documents", 1).ok).toBe(false);
    expect(validateDestination(account, " ", 1).ok).toBe(false);
    expect(validateDestination(account, "Documents", 0).ok).toBe(false);
    const overflow = validateDestination(account, "Documents", 6 * 1024 ** 3);
    expect(overflow.ok).toBe(false);
    expect(overflow.reason).toContain("Not enough space");
  });
});

describe("queue transitions", () => {
  it("allows the normal life cycle", () => {
    let q = item("waiting");
    q = transition(q, "sending");
    q = transition(q, "paused");
    q = transition(q, "sending");
    q = transition(q, "done");
    expect(q.status).toBe("done");
    expect(q.progress).toBe(1);
  });
  it("refuses illegal moves", () => {
    expect(transition(item("done", 1), "sending").status).toBe("done");
    expect(transition(item("waiting"), "done").status).toBe("waiting");
    expect(transition(item("paused"), "done").status).toBe("paused");
  });
  it("retry resets a failed item", () => {
    const failed = { ...item("failed", 0.4), error: "Network lost" };
    const retry = transition(failed, "waiting");
    expect(retry.status).toBe("waiting");
    expect(retry.progress).toBe(0);
    expect(retry.error).toBeUndefined();
  });
  it("advance completes at 100% and ignores non-sending items", () => {
    expect(advance(item("sending", 0.9), 0.2).status).toBe("done");
    expect(advance(item("paused", 0.5), 0.2).progress).toBe(0.5);
  });
});

describe("storagePercent", () => {
  it("rounds and clamps", () => {
    expect(storagePercent(account)).toBe(67);
    expect(storagePercent({ ...account, usedBytes: 99 * 1024 ** 3 })).toBe(100);
  });
});
