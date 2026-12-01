export const TRASH_RETENTION_DAYS = 30;
export const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;
export const TRASH_ENTITY_TYPES = ["field", "occurrence", "photo", "document", "reference", "treatment", "finance", "season", "harvest", "task"] as const;
export type TrashEntityType = typeof TRASH_ENTITY_TYPES[number];
export type TrashEntry = { type: TrashEntityType; id: string; label: string; deletedAt: Date; expiresAt: string; restorable: boolean };

export function trashExpiresAt(deletedAt: Date): Date {
  return new Date(deletedAt.getTime() + TRASH_RETENTION_MS);
}

export function isTrashRestorable(deletedAt: Date, now = new Date()): boolean {
  return now.getTime() < trashExpiresAt(deletedAt).getTime();
}

export function isTrashExpired(deletedAt: Date, now = new Date()): boolean {
  return !isTrashRestorable(deletedAt, now);
}
