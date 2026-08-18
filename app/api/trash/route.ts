import { env } from "cloudflare:workers";
import { and, eq, isNotNull } from "drizzle-orm";
import { getDb, getRawDb } from "../../../db";
import { folders, pointCloudFiles } from "../../../db/schema";
import { actorFromRequest } from "../actor";
import { forbidden, hasPermission } from "../../authz";

type PointCloudBucket = {
  delete(key: string): Promise<void>;
};

export async function DELETE(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  if (!hasPermission(actor, "manage_project") || !hasPermission(actor, "manage_files")) return forbidden("manage_project");

  const payload = (await request.json().catch(() => ({}))) as { datasetId?: string };
  const datasetId = payload.datasetId?.trim();
  if (!datasetId || datasetId.length > 200) return Response.json({ error: "datasetId is required" }, { status: 400 });

  try {
    const db = getDb();
    const [deletedFiles, deletedFolders] = await Promise.all([
      db.select({ id: pointCloudFiles.id, storageKey: pointCloudFiles.storageKey })
        .from(pointCloudFiles)
        .where(and(eq(pointCloudFiles.datasetId, datasetId), isNotNull(pointCloudFiles.deletedAt))),
      db.select({ id: folders.id })
        .from(folders)
        .where(and(eq(folders.datasetId, datasetId), isNotNull(folders.deletedAt))),
    ]);

    const storageKeys = deletedFiles.flatMap((file) => file.storageKey ? [file.storageKey] : []);
    if (storageKeys.length) {
      const bucket = (env as unknown as { POINT_CLOUDS?: PointCloudBucket }).POINT_CLOUDS;
      if (!bucket) return Response.json({ error: "Point-cloud storage is unavailable" }, { status: 503 });
      await Promise.all(storageKeys.map((key) => bucket.delete(key)));
    }

    const raw = getRawDb();
    await raw.batch([
      raw.prepare("DELETE FROM annotations WHERE file_id IN (SELECT id FROM point_cloud_files WHERE dataset_id = ? AND deleted_at IS NOT NULL)").bind(datasetId),
      raw.prepare("DELETE FROM presence WHERE file_id IN (SELECT id FROM point_cloud_files WHERE dataset_id = ? AND deleted_at IS NOT NULL)").bind(datasetId),
      raw.prepare("DELETE FROM audit_events WHERE dataset_id = ? AND file_id IN (SELECT id FROM point_cloud_files WHERE dataset_id = ? AND deleted_at IS NOT NULL)").bind(datasetId, datasetId),
      raw.prepare("DELETE FROM point_cloud_files WHERE dataset_id = ? AND deleted_at IS NOT NULL").bind(datasetId),
      raw.prepare("DELETE FROM folders WHERE dataset_id = ? AND deleted_at IS NOT NULL").bind(datasetId),
      raw.prepare("INSERT INTO audit_events (id, dataset_id, file_id, actor_id, actor_email, action, summary, metadata_json) VALUES (?, ?, '', ?, ?, 'trash.emptied', ?, ?)")
        .bind(crypto.randomUUID(), datasetId, actor.userId, actor.email, `Permanently deleted ${deletedFiles.length} files and ${deletedFolders.length} folders`, JSON.stringify({ files: deletedFiles.length, folders: deletedFolders.length })),
    ]);

    return Response.json({ ok: true, filesDeleted: deletedFiles.length, foldersDeleted: deletedFolders.length });
  } catch (error) {
    console.error("Trash could not be emptied", error);
    return Response.json({ error: "Trash could not be emptied" }, { status: 503 });
  }
}
