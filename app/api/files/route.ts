import { env } from "cloudflare:workers";
import { asc, eq } from "drizzle-orm";
import { getDb, getRawDb } from "../../../db";
import { annotations, auditEvents, folders, pointCloudFiles } from "../../../db/schema";
import { actorFromRequest } from "../actor";
import { forbidden, hasPermission } from "../../authz";

type FilePatch = {
  fileIds?: string[];
  name?: string;
  folderId?: string | null;
  deleted?: boolean;
  sortOrder?: number;
};

type PointCloudBucket = {
  get(key: string): Promise<{ body: ReadableStream } | null>;
  put(key: string, value: ReadableStream, options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> }): Promise<unknown>;
  delete(key: string): Promise<void>;
};

export async function GET(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  const url = new URL(request.url);
  const datasetId = url.searchParams.get("datasetId")?.trim();
  if (!datasetId) return Response.json({ error: "datasetId is required" }, { status: 400 });

  try {
    const db = getDb();
    const [folderRows, fileRows] = await Promise.all([
      db.select().from(folders).where(eq(folders.datasetId, datasetId)).orderBy(asc(folders.sortOrder), asc(folders.name)),
      db.select({
        id: pointCloudFiles.id,
        datasetId: pointCloudFiles.datasetId,
        folderId: pointCloudFiles.folderId,
        name: pointCloudFiles.name,
        pointCount: pointCloudFiles.pointCount,
        sizeBytes: pointCloudFiles.sizeBytes,
        workflowStatus: pointCloudFiles.workflowStatus,
        version: pointCloudFiles.version,
        sortOrder: pointCloudFiles.sortOrder,
        deletedAt: pointCloudFiles.deletedAt,
        hasStoredBytes: pointCloudFiles.storageKey,
        createdAt: pointCloudFiles.createdAt,
        updatedAt: pointCloudFiles.updatedAt,
        updatedBy: pointCloudFiles.updatedBy,
      }).from(pointCloudFiles).where(eq(pointCloudFiles.datasetId, datasetId)).orderBy(asc(pointCloudFiles.sortOrder), asc(pointCloudFiles.name)),
    ]);
    return Response.json({
      folders: folderRows,
      files: fileRows.map((file) => ({ ...file, hasStoredBytes: Boolean(file.hasStoredBytes) })),
    });
  } catch {
    return Response.json({ error: "Project files are unavailable" }, { status: 503 });
  }
}

export async function POST(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  if (!hasPermission(actor, "manage_files")) return forbidden("manage_files");
  const payload = (await request.json().catch(() => ({}))) as { sourceFileId?: string };
  const sourceFileId = payload.sourceFileId?.trim();
  if (!sourceFileId || sourceFileId.length > 200) return Response.json({ error: "sourceFileId is required" }, { status: 400 });

  let copiedStorageKey: string | null = null;
  try {
    const db = getDb();
    const [source] = await db.select().from(pointCloudFiles).where(eq(pointCloudFiles.id, sourceFileId)).limit(1);
    if (!source || source.deletedAt) return Response.json({ error: "Source file not found" }, { status: 404 });

    const siblingNames = (await db.select({ name: pointCloudFiles.name, folderId: pointCloudFiles.folderId })
      .from(pointCloudFiles).where(eq(pointCloudFiles.datasetId, source.datasetId)))
      .filter((file) => file.folderId === source.folderId).map((file) => file.name.toLocaleLowerCase());
    const extensionIndex = source.name.lastIndexOf(".");
    const stem = extensionIndex > 0 ? source.name.slice(0, extensionIndex) : source.name;
    const extension = extensionIndex > 0 ? source.name.slice(extensionIndex) : "";
    let name = `${stem} copy${extension}`;
    let suffix = 2;
    while (siblingNames.includes(name.toLocaleLowerCase())) name = `${stem} copy (${suffix++})${extension}`;

    const fileId = crypto.randomUUID();
    if (source.storageKey) {
      const bucket = (env as unknown as { POINT_CLOUDS?: PointCloudBucket }).POINT_CLOUDS;
      if (!bucket) return Response.json({ error: "Point-cloud storage is unavailable" }, { status: 503 });
      const stored = await bucket.get(source.storageKey);
      if (!stored) return Response.json({ error: "Stored source point cloud was not found" }, { status: 404 });
      copiedStorageKey = `${source.datasetId}/${fileId}/${name}`;
      await bucket.put(copiedStorageKey, stored.body, {
        httpMetadata: { contentType: "application/octet-stream" },
        customMetadata: { originalName: name, duplicatedFrom: sourceFileId, duplicatedBy: actor.userId },
      });
    }

    const sourceAnnotations = await db.select().from(annotations).where(eq(annotations.fileId, sourceFileId));
    const raw = getRawDb();
    const now = new Date().toISOString();
    const statements = [
      raw.prepare("INSERT INTO point_cloud_files (id, dataset_id, name, folder_id, folder_path, storage_key, point_count, size_bytes, workflow_status, sort_order, version, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(fileId, source.datasetId, name, source.folderId, source.folderPath, copiedStorageKey, source.pointCount, source.sizeBytes, source.workflowStatus, source.sortOrder + 1, source.version, actor.userId, now, now),
      ...sourceAnnotations.map((annotation) => raw.prepare("INSERT INTO annotations (id, file_id, label_id, selection_json, author_id, author_email, file_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), fileId, annotation.labelId, annotation.selectionJson, annotation.authorId, annotation.authorEmail, annotation.fileVersion, annotation.createdAt)),
      raw.prepare("INSERT INTO audit_events (id, dataset_id, file_id, actor_id, actor_email, action, summary, metadata_json) VALUES (?, ?, ?, ?, ?, 'file.duplicated', ?, ?)")
        .bind(crypto.randomUUID(), source.datasetId, fileId, actor.userId, actor.email, `Duplicated ${source.name} as ${name}`, JSON.stringify({ sourceFileId, annotationCount: sourceAnnotations.length })),
    ];
    await raw.batch(statements);
    return Response.json({
      file: {
        id: fileId, folderId: source.folderId, name, pointCount: source.pointCount, sizeBytes: source.sizeBytes,
        workflowStatus: source.workflowStatus, version: source.version, sortOrder: source.sortOrder + 1,
        deletedAt: null, hasStoredBytes: Boolean(copiedStorageKey), createdAt: now, updatedAt: now, updatedBy: actor.userId,
      },
    }, { status: 201 });
  } catch {
    if (copiedStorageKey) {
      const bucket = (env as unknown as { POINT_CLOUDS?: PointCloudBucket }).POINT_CLOUDS;
      await bucket?.delete(copiedStorageKey).catch(() => undefined);
    }
    return Response.json({ error: "File could not be duplicated" }, { status: 503 });
  }
}

export async function PATCH(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  if (!hasPermission(actor, "manage_files")) return forbidden("manage_files");
  const payload = (await request.json().catch(() => ({}))) as FilePatch;
  const fileIds = [...new Set(payload.fileIds?.filter((id) => typeof id === "string" && id.length > 0 && id.length <= 200) ?? [])];
  if (!fileIds.length || fileIds.length > 100) return Response.json({ error: "1-100 fileIds are required" }, { status: 400 });
  const name = payload.name?.trim();
  if (payload.name !== undefined && (!name || name.length > 255 || fileIds.length !== 1)) {
    return Response.json({ error: "A valid name can be applied to exactly one file" }, { status: 400 });
  }
  if (payload.sortOrder !== undefined && (!Number.isInteger(payload.sortOrder) || Math.abs(payload.sortOrder) > 1_000_000)) {
    return Response.json({ error: "sortOrder is invalid" }, { status: 400 });
  }

  try {
    const db = getDb();
    const now = new Date().toISOString();
    const changed: string[] = [];
    for (const fileId of fileIds) {
      const [file] = await db.select().from(pointCloudFiles).where(eq(pointCloudFiles.id, fileId)).limit(1);
      if (!file) continue;
      if (payload.folderId) {
        const [folder] = await db.select({ datasetId: folders.datasetId }).from(folders).where(eq(folders.id, payload.folderId)).limit(1);
        if (!folder || folder.datasetId !== file.datasetId) return Response.json({ error: "Target folder is invalid" }, { status: 400 });
      }
      const updates: Partial<typeof pointCloudFiles.$inferInsert> = { updatedBy: actor.userId, updatedAt: now };
      if (name !== undefined) updates.name = name;
      if (payload.folderId !== undefined) updates.folderId = payload.folderId;
      if (payload.deleted !== undefined) updates.deletedAt = payload.deleted ? now : null;
      if (payload.sortOrder !== undefined) updates.sortOrder = payload.sortOrder;
      await db.update(pointCloudFiles).set(updates).where(eq(pointCloudFiles.id, fileId));
      await db.insert(auditEvents).values({
        id: crypto.randomUUID(), datasetId: file.datasetId, fileId, actorId: actor.userId, actorEmail: actor.email,
        action: payload.deleted ? "file.trashed" : payload.deleted === false ? "file.restored" : payload.folderId !== undefined ? "file.moved" : name ? "file.renamed" : "file.updated",
        summary: payload.deleted ? `Moved ${file.name} to Trash` : payload.deleted === false ? `Restored ${file.name}` : payload.folderId !== undefined ? `Moved ${file.name}` : name ? `Renamed ${file.name} to ${name}` : `Updated ${file.name}`,
        metadataJson: JSON.stringify({ previousName: file.name, name, folderId: payload.folderId, deleted: payload.deleted, sortOrder: payload.sortOrder }),
      });
      changed.push(fileId);
    }
    return Response.json({ ok: true, changed });
  } catch {
    return Response.json({ error: "Files could not be updated" }, { status: 503 });
  }
}
