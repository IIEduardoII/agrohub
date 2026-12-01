import { describe, expect, it } from "vitest";
import { isTrashExpired, isTrashRestorable, trashExpiresAt, TRASH_RETENTION_MS } from "./trash";

describe("trash retention", () => {
  it("retains an item for thirty fixed days", () => {
    const deletedAt = new Date("2026-11-11T12:00:00.000Z");
    expect(trashExpiresAt(deletedAt).getTime() - deletedAt.getTime()).toBe(TRASH_RETENTION_MS);
    expect(isTrashRestorable(deletedAt, new Date(deletedAt.getTime() + TRASH_RETENTION_MS - 1))).toBe(true);
  });

  it("expires at the exact retention boundary", () => {
    const deletedAt = new Date("2026-11-11T12:00:00.000Z");
    expect(isTrashRestorable(deletedAt, trashExpiresAt(deletedAt))).toBe(false);
    expect(isTrashExpired(deletedAt, trashExpiresAt(deletedAt))).toBe(true);
  });

  it("does not treat future deletion timestamps as expired", () => {
    const deletedAt = new Date("2026-11-12T12:00:00.000Z");
    expect(isTrashExpired(deletedAt, new Date("2026-11-11T12:00:00.000Z"))).toBe(false);
  });
});
