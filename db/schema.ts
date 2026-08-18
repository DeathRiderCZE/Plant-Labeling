import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const datasets = sqliteTable("datasets", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  species: text("species").notNull().default(""),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const folders = sqliteTable(
  "folders",
  {
    id: text("id").primaryKey(),
    datasetId: text("dataset_id").notNull().references(() => datasets.id, { onDelete: "cascade" }),
    parentId: text("parent_id"),
    name: text("name").notNull(),
    color: text("color").notNull().default("#789180"),
    sortOrder: integer("sort_order").notNull().default(0),
    deletedAt: text("deleted_at"),
    createdBy: text("created_by").notNull(),
    updatedBy: text("updated_by").notNull(),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index("idx_folders_dataset_parent_order").on(table.datasetId, table.parentId, table.sortOrder),
    index("idx_folders_dataset_deleted").on(table.datasetId, table.deletedAt),
  ],
);

export const pointCloudFiles = sqliteTable(
  "point_cloud_files",
  {
    id: text("id").primaryKey(),
    datasetId: text("dataset_id").notNull().references(() => datasets.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    folderId: text("folder_id").references(() => folders.id, { onDelete: "set null" }),
    folderPath: text("folder_path").notNull().default(""),
    storageKey: text("storage_key"),
    pointCount: integer("point_count").notNull().default(0),
    sizeBytes: integer("size_bytes").notNull().default(0),
    workflowStatus: text("workflow_status").notNull().default("to_annotate"),
    sortOrder: integer("sort_order").notNull().default(0),
    deletedAt: text("deleted_at"),
    version: integer("version").notNull().default(1),
    updatedBy: text("updated_by").notNull(),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index("idx_point_cloud_files_dataset_status").on(table.datasetId, table.workflowStatus),
    index("idx_point_cloud_files_dataset_folder_order").on(table.datasetId, table.folderId, table.sortOrder),
    index("idx_point_cloud_files_dataset_deleted").on(table.datasetId, table.deletedAt),
    uniqueIndex("idx_point_cloud_files_dataset_folder_name").on(table.datasetId, table.folderId, table.name),
  ],
);

export const labels = sqliteTable(
  "labels",
  {
    id: text("id").notNull(),
    datasetId: text("dataset_id").notNull().references(() => datasets.id, { onDelete: "cascade" }),
    parentId: text("parent_id"),
    groupName: text("group_name").notNull(),
    name: text("name").notNull(),
    color: text("color").notNull(),
    shortcut: text("shortcut").notNull().default(""),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    primaryKey({ columns: [table.datasetId, table.id], name: "pk_labels_dataset_id" }),
    index("idx_labels_dataset_group").on(table.datasetId, table.groupName),
    uniqueIndex("idx_labels_dataset_name").on(table.datasetId, table.name),
  ],
);

export const annotations = sqliteTable(
  "annotations",
  {
    id: text("id").primaryKey(),
    fileId: text("file_id").notNull().references(() => pointCloudFiles.id, { onDelete: "cascade" }),
    labelId: text("label_id").notNull(),
    selectionJson: text("selection_json").notNull(),
    authorId: text("author_id").notNull(),
    authorEmail: text("author_email").notNull(),
    fileVersion: integer("file_version").notNull(),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index("idx_annotations_file_created").on(table.fileId, table.createdAt),
    uniqueIndex("idx_annotations_file_version").on(table.fileId, table.fileVersion),
    index("idx_annotations_author").on(table.authorId),
  ],
);

export const plantInstances = sqliteTable(
  "plant_instances",
  {
    id: text("id").primaryKey(),
    fileId: text("file_id").notNull().references(() => pointCloudFiles.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    pointIndicesJson: text("point_indices_json").notNull().default("[]"),
    hidden: integer("hidden", { mode: "boolean" }).notNull().default(false),
    highlightBoundary: integer("highlight_boundary", { mode: "boolean" }).notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    createdBy: text("created_by").notNull(),
    updatedBy: text("updated_by").notNull(),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [index("idx_plant_instances_file_order").on(table.fileId, table.sortOrder)],
);

export const plantParts = sqliteTable(
  "plant_parts",
  {
    id: text("id").primaryKey(),
    plantId: text("plant_id").notNull().references(() => plantInstances.id, { onDelete: "cascade" }),
    fileId: text("file_id").notNull().references(() => pointCloudFiles.id, { onDelete: "cascade" }),
    labelId: text("label_id").notNull(),
    name: text("name").notNull(),
    pointIndicesJson: text("point_indices_json").notNull(),
    hidden: integer("hidden", { mode: "boolean" }).notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    createdBy: text("created_by").notNull(),
    updatedBy: text("updated_by").notNull(),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index("idx_plant_parts_file_plant_order").on(table.fileId, table.plantId, table.sortOrder),
  ],
);

export const auditEvents = sqliteTable(
  "audit_events",
  {
    id: text("id").primaryKey(),
    datasetId: text("dataset_id").notNull(),
    fileId: text("file_id").notNull(),
    actorId: text("actor_id").notNull(),
    actorEmail: text("actor_email").notNull(),
    action: text("action").notNull(),
    summary: text("summary").notNull(),
    metadataJson: text("metadata_json").notNull().default("{}"),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index("idx_audit_events_file_created").on(table.fileId, table.createdAt),
    index("idx_audit_events_dataset_created").on(table.datasetId, table.createdAt),
  ],
);

export const presence = sqliteTable(
  "presence",
  {
    fileId: text("file_id").notNull(),
    userId: text("user_id").notNull(),
    email: text("email").notNull(),
    displayName: text("display_name").notNull(),
    color: text("color").notNull(),
    activity: text("activity").notNull().default("Viewing"),
    lastSeenAt: text("last_seen_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex("idx_presence_file_user").on(table.fileId, table.userId),
    index("idx_presence_file_last_seen").on(table.fileId, table.lastSeenAt),
  ],
);

export const userToolSettings = sqliteTable("user_tool_settings", {
  userId: text("user_id").primaryKey(),
  email: text("email").notNull(),
  presetsJson: text("presets_json").notNull(),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const appUsers = sqliteTable(
  "app_users",
  {
    userId: text("user_id").primaryKey(),
    email: text("email").notNull(),
    displayName: text("display_name").notNull(),
    role: text("role").notNull().default("annotator"),
    isPreview: integer("is_preview", { mode: "boolean" }).notNull().default(false),
    previewToken: text("preview_token"),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    lastSeenAt: text("last_seen_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex("idx_app_users_email").on(table.email),
    uniqueIndex("idx_app_users_preview_token").on(table.previewToken),
    index("idx_app_users_role_active").on(table.role, table.active),
  ],
);

export const appRoleGrants = sqliteTable("app_role_grants", {
  email: text("email").primaryKey(),
  displayName: text("display_name").notNull(),
  role: text("role").notNull().default("annotator"),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});
