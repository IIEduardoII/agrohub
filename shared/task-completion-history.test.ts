import { describe, expect, it } from "vitest";
import { taskCompletionHistory } from "./task-completion-history";

describe("taskCompletionHistory", () => {
  it("rebuilds every completion cycle from task audit transitions, including legacy timestamps", () => {
    const history = taskCompletionHistory([
      { action: "created", createdAt: "2026-10-01T10:00:00.000Z", details: { status: "open" } },
      { action: "updated", createdAt: "2026-10-02T12:00:00.000Z", details: { before: { status: "open" }, after: { status: "completed", completedAt: "2026-10-02T12:00:00.000Z" } } },
      { action: "updated", createdAt: "2026-10-03T09:00:00.000Z", details: { before: { status: "completed" }, after: { status: "open", completedAt: "2026-10-02T12:00:00.000Z" } } },
      { action: "updated", createdAt: "2026-10-04T14:00:00.000Z", details: { before: { status: "open" }, after: { status: "completed" } } },
    ], "2026-10-04T14:00:00.000Z");

    expect(history).toEqual(["2026-10-02T12:00:00.000Z", "2026-10-04T14:00:00.000Z"]);
  });

  it("uses the current stored completion date when no audit transition exists", () => {
    expect(taskCompletionHistory([], new Date("2026-10-05T10:00:00.000Z")))
      .toEqual(["2026-10-05T10:00:00.000Z"]);
  });

  it("ignores malformed and non-completion audit events", () => {
    expect(taskCompletionHistory([
      { action: "updated", createdAt: "invalid", details: { before: { status: "open" }, after: { status: "completed" } } },
      { action: "updated", createdAt: "2026-10-05T10:00:00.000Z", details: { before: { status: "open" }, after: { status: "in_progress" } } },
      { action: "deleted", createdAt: "2026-10-06T10:00:00.000Z", details: { status: "completed" } },
    ])).toEqual([]);
  });
});
