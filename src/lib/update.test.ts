import { describe, expect, it } from "vitest";
import { downloadPercent, friendlyUpdateError } from "./update";

describe("downloadPercent", () => {
  it("computes a rounded percent", () => {
    expect(downloadPercent(0, 200)).toBe(0);
    expect(downloadPercent(50, 200)).toBe(25);
    expect(downloadPercent(199, 200)).toBe(100);
  });

  it("never goes above 100", () => {
    expect(downloadPercent(500, 200)).toBe(100);
  });

  it("is undefined when the size is unknown", () => {
    expect(downloadPercent(50, undefined)).toBeUndefined();
    expect(downloadPercent(50, 0)).toBeUndefined();
  });
});

describe("friendlyUpdateError", () => {
  it("uses plain words with no raw error details", () => {
    for (const kind of ["check", "install"] as const) {
      const message = friendlyUpdateError(kind);
      expect(message.length).toBeGreaterThan(20);
      expect(message).not.toMatch(/error|exception|undefined|null|http/i);
    }
  });
});
