import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("persists the nested project tree and stored point-cloud bytes", async () => {
  const [schema, migration, filesRoute, foldersRoute, contentRoute, component] = await Promise.all([
    readFile(new URL("../db/schema.ts", import.meta.url), "utf8"),
    readFile(new URL("../drizzle/0003_persistent_project_tree.sql", import.meta.url), "utf8"),
    readFile(new URL("../app/api/files/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/folders/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/files/content/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/PointCloudStudio.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(schema, /export const folders/);
  assert.match(schema, /folderId: text\("folder_id"\)/);
  assert.match(migration, /idx_point_cloud_files_dataset_folder_order/);
  assert.match(filesRoute, /export async function PATCH/);
  assert.match(foldersRoute, /A folder cannot be moved into itself or its descendants/);
  assert.match(contentRoute, /POINT_CLOUDS/);
  assert.match(component, /buildPersistedProject/);
  assert.match(component, /\/api\/files\/content/);
});

test("uses serialized annotation writes and exposes collaboration conflicts", async () => {
  const [annotationsRoute, component, parser] = await Promise.all([
    readFile(new URL("../app/api/annotations/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/PointCloudStudio.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/pcd.ts", import.meta.url), "utf8"),
  ]);
  assert.match(annotationsRoute, /raw\.batch/);
  assert.match(annotationsRoute, /expectedVersion is required/);
  assert.match(component, /saveQueueRef/);
  assert.match(component, /SaveConflictError/);
  assert.match(component, /persistAssignmentSnapshot/);
  assert.doesNotMatch(component, /request\(conflict\.currentVersion\)/);
  assert.match(parser, /sourceIndex/);
});

test("supports creating and renaming datasets without browser prompts", async () => {
  const [datasetsRoute, component] = await Promise.all([
    readFile(new URL("../app/api/datasets/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/PointCloudStudio.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(datasetsRoute, /export async function PATCH/);
  assert.match(component, /dataset-name-form/);
  assert.doesNotMatch(component, /window\.prompt\("Dataset name"/);
});

test("stores uploads in R2 before adding them to the project", async () => {
  const [component, uploadsRoute, shortcutMigration] = await Promise.all([
    readFile(new URL("../app/PointCloudStudio.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/api/uploads/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../drizzle/0004_qwert_label_shortcuts.sql", import.meta.url), "utf8"),
  ]);
  assert.match(uploadsRoute, /bucket\.put/);
  assert.match(component, /cloudBacked: true/);
  assert.doesNotMatch(component, /open locally but will not survive/);
  assert.match(shortcutMigration, /`shortcut` = 'w'.*`id` = 'leaf'/s);
});

test("duplicates point-cloud files and stores personal tool settings", async () => {
  const [schema, migration, filesRoute, toolRoute, component] = await Promise.all([
    readFile(new URL("../db/schema.ts", import.meta.url), "utf8"),
    readFile(new URL("../drizzle/0005_user_tool_settings.sql", import.meta.url), "utf8"),
    readFile(new URL("../app/api/files/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/tool-settings/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/PointCloudStudio.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(schema, /export const userToolSettings/);
  assert.match(migration, /CREATE TABLE `user_tool_settings`/);
  assert.match(filesRoute, /file\.duplicated/);
  assert.match(filesRoute, /bucket\.put/);
  assert.match(toolRoute, /ON CONFLICT\(user_id\) DO UPDATE/);
  assert.match(toolRoute, /user\.tools\.updated/);
  assert.match(component, /\/api\/tool-settings/);
  assert.match(component, /persistToolPresets/);
});

test("stores roles, enforces workflow permissions, and provisions preview accounts", async () => {
  const [schema, migration, authz, statusRoute, usersRoute, previewRoute, annotationsRoute] = await Promise.all([
    readFile(new URL("../db/schema.ts", import.meta.url), "utf8"),
    readFile(new URL("../drizzle/0006_roles_and_preview_accounts.sql", import.meta.url), "utf8"),
    readFile(new URL("../app/authz.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/files/status/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/admin/users/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/preview/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/annotations/route.ts", import.meta.url), "utf8"),
  ]);
  assert.match(schema, /export const appUsers/);
  assert.match(migration, /CHECK \(`role` IN \('admin', 'reviewer', 'annotator'\)\)/);
  assert.match(authz, /ROLE_PERMISSIONS/);
  assert.match(authz, /resolvePreviewToken/);
  assert.match(statusRoute, /annotatorMayTransition/);
  assert.match(statusRoute, /submittedBy === actorId/);
  assert.match(statusRoute, /hasPermission\(actor, "review_files"\)/);
  assert.match(statusRoute, /needs_revisiting/);
  assert.match(usersRoute, /DEFAULT_PREVIEWS/);
  assert.match(usersRoute, /manage_users/);
  assert.match(previewRoute, /HttpOnly; SameSite=Lax/);
  assert.match(annotationsRoute, /Annotators cannot edit files that are in review or finished/);
});

test("preserves local conflict work and permanently empties cloud-backed Trash", async () => {
  const [component, trashRoute] = await Promise.all([
    readFile(new URL("../app/PointCloudStudio.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/api/trash/route.ts", import.meta.url), "utf8"),
  ]);
  assert.match(component, /uploadConflictingChanges/);
  assert.match(component, /Upload local changes/);
  assert.match(component, /expectedVersion: saveConflict\.currentVersion|const expectedVersion = saveConflict\.currentVersion/);
  assert.match(component, /emptyTrash/);
  assert.match(trashRoute, /export async function DELETE/);
  assert.match(trashRoute, /bucket\.delete/);
  assert.match(trashRoute, /DELETE FROM point_cloud_files/);
});

test("stores plant instances durably and locks finished annotations", async () => {
  const [schema, migration, membershipMigration, plantsRoute, annotationsRoute, component] = await Promise.all([
    readFile(new URL("../db/schema.ts", import.meta.url), "utf8"),
    readFile(new URL("../drizzle/0007_plant_hierarchy.sql", import.meta.url), "utf8"),
    readFile(new URL("../drizzle/0010_plant_membership.sql", import.meta.url), "utf8"),
    readFile(new URL("../app/api/plants/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/annotations/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/PointCloudStudio.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(schema, /export const plantInstances/);
  assert.match(schema, /export const plantParts/);
  assert.match(migration, /idx_plant_instances_file_order/);
  assert.match(migration, /idx_plant_parts_file_plant_order/);
  assert.match(migration, /PRAGMA optimize/);
  assert.match(schema, /pointIndicesJson: text\("point_indices_json"\)/);
  assert.match(membershipMigration, /ALTER TABLE `plant_instances` ADD `point_indices_json`/);
  assert.match(membershipMigration, /json_each/);
  assert.match(membershipMigration, /PRAGMA optimize/);
  assert.match(plantsRoute, /expectedVersion/);
  assert.match(plantsRoute, /plants\.updated/);
  assert.match(plantsRoute, /JSON\.stringify\(plant\.pointIndices\)/);
  assert.match(plantsRoute, /status: 409/);
  assert.match(annotationsRoute, /Finished files are locked/);
  assert.match(component, /\/api\/plants/);
  assert.match(component, /buildPointCloudAnnotation/);
  assert.match(component, /downloadDataset/);
});

test("grants the requested administrator and removes obsolete empty default plants", async () => {
  const [schema, migration, cleanupMigration, uploadRoute, authz] = await Promise.all([
    readFile(new URL("../db/schema.ts", import.meta.url), "utf8"),
    readFile(new URL("../drizzle/0008_email_role_grants.sql", import.meta.url), "utf8"),
    readFile(new URL("../drizzle/0009_remove_default_plants.sql", import.meta.url), "utf8"),
    readFile(new URL("../app/api/uploads/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/authz.ts", import.meta.url), "utf8"),
  ]);
  assert.match(schema, /app_role_grants/);
  assert.match(migration, /jm\.spamlogin@gmail\.com.*Codex.*admin/s);
  assert.match(cleanupMigration, /DELETE FROM `plant_instances`/);
  assert.match(cleanupMigration, /created_by` = 'system:default-plants'/);
  assert.match(cleanupMigration, /NOT EXISTS/);
  assert.doesNotMatch(uploadRoute, /plantNumber <= 5/);
  assert.match(authz, /app_role_grants/);
});
