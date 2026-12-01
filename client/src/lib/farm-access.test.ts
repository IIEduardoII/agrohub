import { describe, expect, it } from "vitest";
import { DEMO_STATE, moveToLocalTrash } from "./agrohub-data";
import { cachedFarmAccess, readableFarmState, restrictToAssignedFields, type FarmAccessScope, type FarmAccessSnapshot } from "./farm-access";
import type { AgroCapability } from "@shared/permissions";

const scope: FarmAccessScope = { userId: "manager", workspaceId: "space", farmId: "farm-a", role: "admin" };
const restricted = new Set<AgroCapability>(["farms.read", "fields.read", "reports.read", "team.manage"]);

describe("cached farm access", () => {
  it("keeps explicit denials and rejects capabilities from another account, workspace, farm or role", () => {
    const saved: FarmAccessSnapshot = { scope, capabilities: [...restricted] };
    expect(cachedFarmAccess(scope, saved)?.capabilities).not.toContain("finance.read");
    expect(cachedFarmAccess(scope, { scope, capabilities: [] })?.capabilities).toEqual([]);
    expect(cachedFarmAccess(scope, null)).toBeUndefined();
    for (const other of [
      { ...scope, userId: "someone-else" },
      { ...scope, workspaceId: "another-space" },
      { ...scope, farmId: "farm-b" },
      { ...scope, role: "user" as const },
    ]) expect(cachedFarmAccess(other, saved)).toBeUndefined();
  });

  it("requires workers to confirm field assignments once and distinguishes an empty confirmed scope", () => {
    const worker = { ...scope, role: "user" as const };
    const saved = { scope: worker, capabilities: [...restricted] };
    expect(cachedFarmAccess(worker, saved)).toBeUndefined();
    expect(cachedFarmAccess(worker, { ...saved, fieldIds: null })).toBeUndefined();
    expect(cachedFarmAccess(worker, { ...saved, fieldIds: [] })?.fieldIds).toEqual([]);
  });

  it("excludes revoked fields and their pending records without discarding the offline queue", () => {
    const revoked = { ...DEMO_STATE.fields[2], syncStatus: "pending" as const, syncOperation: "update" as const };
    const draft = { ...DEMO_STATE.fields[1], id: "new-local-field", syncStatus: "pending" as const };
    const allowedTask = { ...DEMO_STATE.tasks[0], fieldId: "field-1", assignedTo: "worker" };
    const otherTask = { ...allowedTask, id: "another-task", assignedTo: "another-worker" };
    const unassignedDraft = { ...allowedTask, id: "unassigned-draft", assignedTo: null, syncStatus: "pending_create" as const };
    const original = {
      ...DEMO_STATE,
      fields: [DEMO_STATE.fields[0], revoked, draft],
      tasks: [allowedTask, otherTask, unassignedDraft],
    };
    const worker = { userId: "worker", fieldIds: new Set(["field-1"]) };
    const scoped = restrictToAssignedFields(original, worker, true);
    expect(scoped.fields.map(field => field.id)).toEqual(["field-1", "new-local-field"]);
    expect(scoped.observations.map(item => item.fieldId)).toEqual(["field-1"]);
    expect(scoped.financeEntries.map(item => item.fieldId)).toEqual(["field-1"]);
    expect(scoped.tasks).toEqual([allowedTask, otherTask, unassignedDraft]);
    expect(readableFarmState(scoped, new Set([...restricted, "tasks.read"]), worker.userId).tasks).toEqual([allowedTask]);
    expect(readableFarmState(scoped, restricted).financeEntries).toEqual([]);
    expect(original.fields).toContain(revoked);
    expect(original.observations.some(item => item.fieldId === revoked.id && item.syncStatus === "pending")).toBe(true);
  });

  it("omits cached financial records and trash from the view and export while preserving the original queue", () => {
    const original = moveToLocalTrash(DEMO_STATE, "finance", DEMO_STATE.financeEntries[0].id, {
      deletedAt: "2026-11-18T00:00:00Z", mutationId: "pending-finance", serverBacked: true,
    }).state;
    const view = readableFarmState(original, restricted);
    expect(view.fields).toEqual(original.fields);
    expect(view.financeEntries).toEqual([]);
    expect(view.localTrash).toEqual([]);
    expect(JSON.stringify(view)).not.toContain("pending-finance");
    expect(original.financeEntries.length).toBeGreaterThan(0);
    expect(original.localTrash[0]?.pendingAction).toBe("delete");
  });

  it("leaves farm data inaccessible without the explicit farm-read grant", () => {
    const view = readableFarmState(DEMO_STATE, new Set(["finance.read", "fields.read"]));
    expect(view.fields).toEqual([]);
    expect(view.financeEntries).toEqual([]);
  });
});
