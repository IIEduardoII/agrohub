import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, real, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";

const created = () => integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date());

/** Compatibilidade com os endpoints OAuth do starter; o AgroHub usa agrohub_users. */
export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  openId: text("openId").notNull().unique(),
  name: text("name"),
  email: text("email"),
  loginMethod: text("loginMethod"),
  role: text("role", { enum: ["user", "admin"] }).default("user").notNull(),
  createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()).$onUpdate(() => new Date()),
  lastSignedIn: integer("lastSignedIn", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});
export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

export const agrohubWorkspaces = sqliteTable("agrohub_workspaces", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  createdBy: text("created_by").notNull().references((): AnySQLiteColumn => agrohubUsers.id),
  createdAt: created(),
});

/** The current primary owner is workspace-scoped; created_by remains historical. */
export const agrohubWorkspaceOwnership = sqliteTable("agrohub_workspace_ownership", {
  workspaceId: text("workspace_id").primaryKey().references(() => agrohubWorkspaces.id, { onDelete: "cascade" }),
  primaryOwnerId: text("primary_owner_id").notNull().references(() => agrohubUsers.id, { onDelete: "restrict" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

/** Stable installation-wide owner; workspace role changes never alter this identity. */
export const agrohubInstallationOwner = sqliteTable("agrohub_installation_owner", {
  id: text("id").primaryKey(),
  ownerUserId: text("owner_user_id").notNull().references(() => agrohubUsers.id, { onDelete: "restrict" }),
}, table => [check("agro_installation_owner_singleton_check", sql`${table.id} = 'primary'`)]);

export const agrohubUsers = sqliteTable("agrohub_users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: text("role", { enum: ["owner", "admin", "user"] }).default("user").notNull(),
  farmId: text("farm_id"),
  workspaceId: text("workspace_id").references((): AnySQLiteColumn => agrohubWorkspaces.id, { onDelete: "cascade" }),
  active: integer("active", { mode: "boolean" }).default(true).notNull(),
  emailVerifiedAt: integer("email_verified_at", { mode: "timestamp_ms" }),
  emailVerificationTokenHash: text("email_verification_token_hash"),
  emailVerificationExpiresAt: integer("email_verification_expires_at", { mode: "timestamp_ms" }),
  emailVerificationSentAt: integer("email_verification_sent_at", { mode: "timestamp_ms" }),
  passwordResetTokenHash: text("password_reset_token_hash"),
  passwordResetExpiresAt: integer("password_reset_expires_at", { mode: "timestamp_ms" }),
  passwordResetRequestedAt: integer("password_reset_requested_at", { mode: "timestamp_ms" }),
  pendingFarmName: text("pending_farm_name"),
  createdAt: created(),
}, table => [
  index("agro_users_farm_idx").on(table.farmId),
  index("agro_users_workspace_idx").on(table.workspaceId),
  uniqueIndex("agro_users_email_verification_token_idx").on(table.emailVerificationTokenHash),
  uniqueIndex("agro_users_password_reset_token_idx").on(table.passwordResetTokenHash),
  uniqueIndex("agro_pending_owner_idx").on(table.role).where(sql`role = 'owner' AND email_verified_at IS NULL`),
]);
export type AgroHubUser = typeof agrohubUsers.$inferSelect;
export type AgroHubUserPublic = Omit<AgroHubUser, "passwordHash" | "emailVerificationTokenHash" | "emailVerificationExpiresAt" | "emailVerificationSentAt" | "passwordResetTokenHash" | "passwordResetExpiresAt" | "passwordResetRequestedAt" | "pendingFarmName">;

export const agrohubSessions = sqliteTable("agrohub_sessions", {
  tokenHash: text("token_hash").primaryKey(),
  userId: text("user_id").notNull().references(() => agrohubUsers.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id").references(() => agrohubWorkspaces.id, { onDelete: "cascade" }),
  farmId: text("farm_id").references((): AnySQLiteColumn => agrohubFarms.id, { onDelete: "set null" }),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: created(),
}, table => [index("agro_sessions_user_idx").on(table.userId)]);

/** Hashed IP / IP+email buckets survive local app restarts without storing identifiers. */
export const agrohubLoginAttempts = sqliteTable("agrohub_login_attempts", {
  keyHash: text("key_hash").primaryKey(),
  attempts: integer("attempts").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
}, table => [index("agro_login_attempts_expiry_idx").on(table.expiresAt), index("agro_login_attempts_created_idx").on(table.createdAt)]);

export const agrohubFarms = sqliteTable("agrohub_farms", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  region: text("region"),
  coordinates: text("coordinates", { mode: "json" }).$type<[number, number][] | null>(),
  createdBy: text("created_by").notNull().references(() => agrohubUsers.id),
  workspaceId: text("workspace_id").references(() => agrohubWorkspaces.id, { onDelete: "cascade" }),
  archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
  createdAt: created(),
}, table => [index("agro_farms_workspace_idx").on(table.workspaceId)]);

/** A user's role and default farm are defined independently for every workspace. */
export const agrohubMemberships = sqliteTable("agrohub_memberships", {
  userId: text("user_id").notNull().references(() => agrohubUsers.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id").notNull().references(() => agrohubWorkspaces.id, { onDelete: "cascade" }),
  role: text("role", { enum: ["owner", "admin", "user"] }).notNull(),
  defaultFarmId: text("default_farm_id").references(() => agrohubFarms.id, { onDelete: "set null" }),
  sector: text("sector"),
  joinedBy: text("joined_by").notNull().references(() => agrohubUsers.id),
  createdAt: created(),
}, table => [
  primaryKey({ columns: [table.userId, table.workspaceId], name: "agro_membership_user_workspace_pk" }),
  index("agro_membership_workspace_idx").on(table.workspaceId),
]);

export const agrohubInvitations = sqliteTable("agrohub_invitations", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => agrohubWorkspaces.id, { onDelete: "cascade" }),
  farmId: text("farm_id").notNull().references(() => agrohubFarms.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  role: text("role", { enum: ["admin", "user"] }).notNull(),
  tokenHash: text("token_hash"),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdBy: text("created_by").notNull().references(() => agrohubUsers.id),
  createdAt: created(),
  lastSentAt: integer("last_sent_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  acceptedAt: integer("accepted_at", { mode: "timestamp_ms" }),
  revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
}, table => [
  uniqueIndex("agro_invite_token_hash_idx").on(table.tokenHash),
  uniqueIndex("agro_invite_workspace_email_active_idx").on(table.workspaceId, table.email).where(sql`${table.acceptedAt} IS NULL AND ${table.revokedAt} IS NULL`),
  index("agro_invite_workspace_expiry_idx").on(table.workspaceId, table.expiresAt),
]);

export const agrohubFields = sqliteTable("agrohub_fields", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").references(() => agrohubWorkspaces.id, { onDelete: "cascade" }),
  farmId: text("farm_id").notNull().references(() => agrohubFarms.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  areaHectares: real("area_hectares").notNull(),
  crop: text("crop").notNull(),
  coordinates: text("coordinates", { mode: "json" }).$type<[number, number][]>().notNull(),
  status: text("status", { enum: ["healthy", "attention", "critical", "unvisited"] }).default("unvisited").notNull(),
  lastVisitAt: integer("last_visit_at", { mode: "timestamp_ms" }),
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  createdAt: created(),
}, table => [
  index("agro_fields_farm_idx").on(table.farmId),
]);

export const agrohubAssignments = sqliteTable("agrohub_assignments", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").references(() => agrohubWorkspaces.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => agrohubUsers.id, { onDelete: "cascade" }),
  fieldId: text("field_id").notNull().references(() => agrohubFields.id, { onDelete: "cascade" }),
  assignedBy: text("assigned_by").notNull().references(() => agrohubUsers.id),
  assignedAt: created(),
}, table => [index("agro_assignments_user_idx").on(table.userId), index("agro_assignments_field_idx").on(table.fieldId)]);

export const agrohubUserPermissions = sqliteTable("agrohub_user_permissions", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").references(() => agrohubWorkspaces.id, { onDelete: "cascade" }),
  farmId: text("farm_id").notNull().references(() => agrohubFarms.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => agrohubUsers.id, { onDelete: "cascade" }),
  capability: text("capability").notNull(),
  allowed: integer("allowed", { mode: "boolean" }).notNull(),
  changedBy: text("changed_by").notNull().references(() => agrohubUsers.id),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()).$onUpdate(() => new Date()),
}, table => [
  uniqueIndex("agro_user_permission_unique_idx").on(table.farmId, table.userId, table.capability),
  index("agro_user_permissions_user_idx").on(table.userId, table.farmId),
]);

export const agrohubOccurrences = sqliteTable("agrohub_occurrences", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").references(() => agrohubWorkspaces.id, { onDelete: "cascade" }),
  farmId: text("farm_id").notNull().references(() => agrohubFarms.id, { onDelete: "cascade" }),
  fieldId: text("field_id").notNull().references(() => agrohubFields.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => agrohubUsers.id),
  severity: text("severity", { enum: ["low", "medium", "high", "critical"] }).notNull(),
  phenology: text("phenology").notNull(),
  symptoms: text("symptoms", { mode: "json" }).$type<string[]>().notNull(),
  latitude: real("latitude"),
  longitude: real("longitude"),
  notes: text("notes"),
  capturedAt: integer("captured_at", { mode: "timestamp_ms" }).notNull(),
  syncStatus: text("sync_status", { enum: ["synced", "pending_sync"] }).default("synced").notNull(),
  resolved: integer("resolved", { mode: "boolean" }).default(false).notNull(),
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  createdAt: created(),
  serverUpdatedAt: integer("server_updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()).$onUpdate(() => new Date()),
}, table => [
  index("agro_occurrences_farm_idx").on(table.farmId),
  index("agro_occurrences_field_idx").on(table.fieldId),
  index("agro_occurrences_created_idx").on(table.createdAt),
]);

export const agrohubPhotos = sqliteTable("agrohub_photos", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").references(() => agrohubWorkspaces.id, { onDelete: "cascade" }),
  occurrenceId: text("occurrence_id").notNull().references(() => agrohubOccurrences.id, { onDelete: "cascade" }),
  objectKey: text("object_key").notNull(),
  sha256: text("sha256").notNull(),
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  createdAt: created(),
}, table => [index("agro_photos_occurrence_idx").on(table.occurrenceId)]);

/** PDF attachments inherit the occurrence's workspace, field scope and 30-day trash lifecycle. */
export const agrohubOccurrenceDocuments = sqliteTable("agro_occurrence_documents", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => agrohubWorkspaces.id, { onDelete: "cascade" }),
  occurrenceId: text("occurrence_id").notNull().references(() => agrohubOccurrences.id, { onDelete: "cascade" }),
  objectKey: text("object_key").notNull().unique(),
  displayName: text("display_name").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  sha256: text("sha256").notNull(),
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  createdAt: created(),
}, table => [index("agro_occurrence_documents_occurrence_idx").on(table.occurrenceId), index("agro_occurrence_documents_deleted_idx").on(table.deletedAt)]);

export const agrohubReferences = sqliteTable("agrohub_references", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").references(() => agrohubWorkspaces.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => agrohubUsers.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  scientificName: text("scientific_name"),
  culture: text("culture").notNull(),
  description: text("description").notNull(),
  objectKey: text("object_key"),
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  createdAt: created(),
}, table => [index("agro_references_user_idx").on(table.userId)]);

export const agrohubTreatments = sqliteTable("agrohub_treatments", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").references(() => agrohubWorkspaces.id, { onDelete: "cascade" }),
  farmId: text("farm_id").notNull().references(() => agrohubFarms.id, { onDelete: "cascade" }),
  occurrenceId: text("occurrence_id").references(() => agrohubOccurrences.id, { onDelete: "set null" }),
  fieldId: text("field_id").notNull().references(() => agrohubFields.id, { onDelete: "cascade" }),
  product: text("product").notNull(),
  dosePerHectare: real("dose_per_hectare").notNull(),
  volumeSpray: real("volume_spray").notNull(),
  deadline: integer("deadline", { mode: "timestamp_ms" }),
  status: text("status", { enum: ["planned", "executed"] }).default("planned").notNull(),
  plannedBy: text("planned_by").notNull().references(() => agrohubUsers.id),
  executedBy: text("executed_by").references(() => agrohubUsers.id),
  executedAt: integer("executed_at", { mode: "timestamp_ms" }),
  weather: text("weather"),
  quantityUsed: real("quantity_used"),
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  createdAt: created(),
}, table => [index("agro_treatments_farm_idx").on(table.farmId), index("agro_treatments_field_idx").on(table.fieldId)]);

export const agrohubFinanceEntries = sqliteTable("agrohub_finance_entries", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").references(() => agrohubWorkspaces.id, { onDelete: "cascade" }),
  farmId: text("farm_id").notNull().references(() => agrohubFarms.id, { onDelete: "cascade" }),
  fieldId: text("field_id").references(() => agrohubFields.id, { onDelete: "set null" }),
  createdBy: text("created_by").notNull().references(() => agrohubUsers.id),
  kind: text("kind", { enum: ["revenue", "expense"] }).notNull(),
  category: text("category").notNull(),
  description: text("description").notNull(),
  amountCents: integer("amount_cents").notNull(),
  occurredAt: integer("occurred_at", { mode: "timestamp_ms" }).notNull(),
  dueAt: integer("due_at", { mode: "timestamp_ms" }),
  settledAt: integer("settled_at", { mode: "timestamp_ms" }),
  seasonId: text("season_id").references(() => agrohubSeasons.id, { onDelete: "set null" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()).$onUpdate(() => new Date()),
  voidedAt: integer("voided_at", { mode: "timestamp_ms" }),
  voidReason: text("void_reason"),
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  createdAt: created(),
}, table => [
  index("agro_finance_farm_date_idx").on(table.farmId, table.occurredAt),
  index("agro_finance_field_idx").on(table.fieldId),
  index("agro_finance_season_idx").on(table.seasonId),
]);

export const agrohubSeasons = sqliteTable("agrohub_seasons", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").references(() => agrohubWorkspaces.id, { onDelete: "cascade" }),
  farmId: text("farm_id").notNull().references(() => agrohubFarms.id, { onDelete: "cascade" }),
  fieldId: text("field_id").notNull().references(() => agrohubFields.id, { onDelete: "cascade" }),
  createdBy: text("created_by").notNull().references(() => agrohubUsers.id),
  crop: text("crop").notNull(),
  name: text("name").notNull(),
  startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
  endedAt: integer("ended_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  createdAt: created(),
}, table => [
  index("agro_seasons_farm_idx").on(table.farmId),
  index("agro_seasons_field_idx").on(table.fieldId),
]);

export const agrohubHarvests = sqliteTable("agrohub_harvests", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").references(() => agrohubWorkspaces.id, { onDelete: "cascade" }),
  farmId: text("farm_id").notNull().references(() => agrohubFarms.id, { onDelete: "cascade" }),
  fieldId: text("field_id").notNull().references(() => agrohubFields.id, { onDelete: "cascade" }),
  seasonId: text("season_id").notNull().references(() => agrohubSeasons.id, { onDelete: "cascade" }),
  createdBy: text("created_by").notNull().references(() => agrohubUsers.id),
  quantityKg: real("quantity_kg").notNull(),
  areaHectares: real("area_hectares"),
  harvestedAt: integer("harvested_at", { mode: "timestamp_ms" }).notNull(),
  notes: text("notes"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  createdAt: created(),
}, table => [
  index("agro_harvests_season_idx").on(table.seasonId),
  index("agro_harvests_field_idx").on(table.fieldId),
]);

export const agrohubTasks = sqliteTable("agrohub_tasks", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").references(() => agrohubWorkspaces.id, { onDelete: "cascade" }),
  farmId: text("farm_id").notNull().references(() => agrohubFarms.id, { onDelete: "cascade" }),
  fieldId: text("field_id").notNull().references(() => agrohubFields.id, { onDelete: "cascade" }),
  createdBy: text("created_by").notNull().references(() => agrohubUsers.id),
  assignedTo: text("assigned_to").references(() => agrohubUsers.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  description: text("description"),
  dueAt: integer("due_at", { mode: "timestamp_ms" }),
  status: text("status", { enum: ["open", "in_progress", "completed"] }).default("open").notNull(),
  completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  repeatGroupId: text("repeat_group_id"),
  repeatRule: text("repeat_rule", { enum: ["daily", "weekly", "biweekly", "monthly"] }),
  repeatStartAt: integer("repeat_start_at", { mode: "timestamp_ms" }),
  repeatIndex: integer("repeat_index"),
  repeatCount: integer("repeat_count"),
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  createdAt: created(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()).$onUpdate(() => new Date()),
}, table => [
  index("agro_tasks_farm_idx").on(table.farmId),
  index("agro_tasks_field_idx").on(table.fieldId),
  index("agro_tasks_assigned_idx").on(table.assignedTo, table.status),
  uniqueIndex("agro_tasks_repeat_occurrence_unique_idx").on(table.repeatGroupId, table.repeatIndex).where(sql`${table.repeatGroupId} IS NOT NULL`),
  index("agro_tasks_repeat_group_idx").on(table.repeatGroupId),
]);

export const agrohubAudit = sqliteTable("agrohub_audit", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").references(() => agrohubWorkspaces.id, { onDelete: "cascade" }),
  farmId: text("farm_id").notNull().references(() => agrohubFarms.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => agrohubUsers.id),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  action: text("action").notNull(),
  details: text("details", { mode: "json" }).$type<Record<string, unknown> | null>(),
  occurredAt: created(),
}, table => [index("agro_audit_farm_idx").on(table.farmId), index("agro_audit_entity_idx").on(table.entityType, table.entityId)]);
