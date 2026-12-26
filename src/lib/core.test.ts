import { describe, expect, it } from "vitest";
import {
  accountInitial,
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
  name: "Abdur Rahman",
  email: "you@example.com",
  usedBytes: 10 * 1024 ** 3,
  totalBytes: 15 * 1024 ** 3,
  needsReconnect: false,
};

const item = (status: QueueItem["status"], progress = 0): QueueItem => ({
  id: "q1",
  fileName: "notes.docx",
  size: 1024,
  destination: "Google Drive",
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
  it("accepts an account with no reported limit", () => {
    expect(
      validateDestination({ ...account, totalBytes: 0 }, "Documents", 10 ** 12).ok,
    ).toBe(true);
  });
  it("rejects missing account, reconnect, folder, files, and overflow", () => {
    expect(validateDestination(undefined, "Documents", 1).ok).toBe(false);
    expect(
      validateDestination({ ...account, needsReconnect: true }, "Documents", 1).ok,
    ).toBe(false);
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
  it("retry keeps progress so the upload can resume", () => {
    const failed = { ...item("failed", 0.4), error: "Network lost" };
    const retry = transition(failed, "sending");
    expect(retry.status).toBe("sending");
    expect(retry.progress).toBe(0.4);
    expect(retry.error).toBeUndefined();
  });
});

describe("storagePercent", () => {
  it("rounds and clamps", () => {
    expect(storagePercent(account)).toBe(67);
    expect(storagePercent({ ...account, usedBytes: 99 * 1024 ** 3 })).toBe(100);
    expect(storagePercent({ ...account, totalBytes: 0 })).toBe(0);
  });
});

describe("accountInitial", () => {
  it("uses the account name, falling back to email", () => {
    expect(accountInitial(account)).toBe("A");
    expect(accountInitial({ ...account, name: "" })).toBe("Y");
  });
});

import { mergeFolders, storageLabel } from "./core";

describe("mergeFolders", () => {
  it("dedupes by ID, first occurrence wins", () => {
    const merged = mergeFolders(
      [{ id: "root", name: "My Drive", source: "root" }, { id: "1", name: "Mine", source: "app" }],
      [{ id: "1", name: "Mine", source: "existing" }, { id: "2", name: "Semester 3", source: "existing" }],
    );
    expect(merged.map((f) => f.id)).toEqual(["root", "1", "2"]);
    expect(merged[1].source).toBe("app");
    expect(merged[2].source).toBe("existing");
  });
  it("keeps a newly created folder beside existing folders", () => {
    // Regression: New folder creation must coexist with Picker folders.
    const merged = mergeFolders(
      [{ id: "root", name: "My Drive", source: "root" }, { id: "old", name: "Old", source: "existing" }],
      [{ id: "new", name: "Semester 4", source: "app" }],
    );
    expect(merged.map((f) => f.name)).toEqual(["My Drive", "Old", "Semester 4"]);
  });
});

describe("storageLabel", () => {
  it("shows used of total", () => {
    expect(storageLabel(account)).toBe("10 GB of 15 GB used");
  });
  it("handles unlimited accounts", () => {
    expect(storageLabel({ ...account, totalBytes: 0 })).toBe("10 GB used");
  });
});
