import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { getDb, getRawDb } from "../../../db";
import { folders } from "../../../db/schema";
import { inspectPcdHeader } from "../../pcd";
import { actorFromRequest } from "../actor";
import { forbidden, hasPermission } from "../../authz";

type PointCloudBucket = {
  put(key: string, value: ArrayBuffer | ReadableStream, options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> }): Promise<unknown>;
  delete(key: string): Promise<void>;
};

const MAX_UPLOAD_BYTES = 250 * 1024 * 1024;
const MAX_HEADER_BYTES = 1024 * 1024;

export async function POST(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  if (!hasPermission(actor, "manage_project")) return forbidden("manage_project");
  try {
    const form = await request.formData();
    const upload = form.get("file");
    const datasetId = String(form.get("datasetId") || "");
    const folderId = String(form.get("folderId") || "").trim() || null;
    const folderPath = String(form.get("folderPath") || "").slice(0, 500);
    if (!(upload instanceof File) || !datasetId) {
      return Response.json({ error: "file and datasetId are required" }, { status: 400 });
    }
    if (!upload.name.toLowerCase().endsWith(".pcd")) {
      return Response.json({ error: "Only PCD files are accepted" }, { status: 415 });
    }
    if (upload.size < 1 || upload.size > MAX_UPLOAD_BYTES) {
      return Response.json({ error: "PCD files must be between 1 byte and 250 MB" }, { status: 413 });
    }
    const header = inspectPcdHeader(await upload.slice(0, MAX_HEADER_BYTES).arrayBuffer());
    if (header.dataMode === "binary_compressed") {
      return Response.json({ error: "Binary-compressed PCD is not supported yet" }, { status: 415 });
    }
    const bucket = (env as unknown as { POINT_CLOUDS?: PointCloudBucket }).POINT_CLOUDS;
    if (!bucket) return Response.json({ error: "Point-cloud storage is unavailable" }, { status: 503 });

    const db = getDb();
    if (folderId) {
      const [folder] = await db.select().from(folders).where(eq(folders.id, folderId)).limit(1);
      if (!folder || folder.datasetId !== datasetId || folder.deletedAt) return Response.json({ error: "Target folder is invalid" }, { status: 400 });
    }

    const fileId = crypto.randomUUID();
    const storageKey = `${datasetId}/${fileId}/${upload.name}`;
    await bucket.put(storageKey, upload.stream(), {
      httpMetadata: { contentType: upload.type || "application/octet-stream" },
      customMetadata: { originalName: upload.name, uploadedBy: actor.userId },
    });
    try {
      const raw = getRawDb();
      const statements = [
        raw.prepare("INSERT INTO point_cloud_files (id, dataset_id, name, folder_id, folder_path, storage_key, point_count, size_bytes, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(fileId, datasetId, upload.name, folderId, folderPath, storageKey, header.declaredPoints, upload.size, actor.userId),
        raw.prepare("INSERT INTO audit_events (id, dataset_id, file_id, actor_id, actor_email, action, summary, metadata_json) VALUES (?, ?, ?, ?, ?, 'file.uploaded', ?, ?)")
          .bind(crypto.randomUUID(), datasetId, fileId, actor.userId, actor.email, `Uploaded ${upload.name}`, JSON.stringify({ sizeBytes: upload.size, pointCount: header.declaredPoints, folderId, folderPath, dataMode: header.dataMode })),
      ];
      await raw.batch(statements);
    } catch (error) {
      await bucket.delete(storageKey).catch(() => undefined);
      throw error;
    }
    return Response.json({ fileId, storageKey, name: upload.name }, { status: 201 });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Upload failed" }, { status: 503 });
  }
}
