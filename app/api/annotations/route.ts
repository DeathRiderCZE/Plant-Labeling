import { desc, eq } from "drizzle-orm";
import { getDb, getRawDb } from "../../../db";
import { annotations, auditEvents, pointCloudFiles } from "../../../db/schema";
import { actorFromRequest } from "../actor";
import { forbidden, hasPermission } from "../../authz";

export async function GET(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  const fileId = new URL(request.url).searchParams.get("fileId");
  if (!fileId) return Response.json({ error: "fileId is required" }, { status: 400 });

  try {
    const db = getDb();
    const [savedAnnotations, events, files] = await Promise.all([
      db.select().from(annotations).where(eq(annotations.fileId, fileId)).orderBy(desc(annotations.fileVersion)).limit(1000),
      db.select().from(auditEvents).where(eq(auditEvents.fileId, fileId)).orderBy(desc(auditEvents.createdAt)).limit(1000),
      db.select({ version: pointCloudFiles.version }).from(pointCloudFiles).where(eq(pointCloudFiles.id, fileId)).limit(1),
    ]);
    return Response.json({ annotations: savedAnnotations, events, currentVersion: files[0]?.version ?? 1 });
  } catch (error) {
    return databaseError(error);
  }
}

export async function POST(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  if (!hasPermission(actor, "annotate")) return forbidden("annotate");

  try {
    const payload = (await request.json()) as {
      fileId?: string;
      labelId?: string;
      pointIndices?: number[];
      snapshot?: Array<[number, string]>;
      summary?: string;
      expectedVersion?: number;
    };
    const isSnapshot = Array.isArray(payload.snapshot);
    if (!payload.fileId || (!isSnapshot && (!payload.labelId || !Array.isArray(payload.pointIndices)))) {
      return Response.json({ error: "fileId and either an annotation selection or snapshot are required" }, { status: 400 });
    }
    if (!isSnapshot && (payload.pointIndices!.length > 50000 || payload.pointIndices!.some((value) => !Number.isInteger(value) || value < 0))) {
      return Response.json({ error: "pointIndices contains an invalid selection" }, { status: 400 });
    }
    if (isSnapshot && (payload.snapshot!.length > 50000 || payload.snapshot!.some(([index, labelId]) => !Number.isInteger(index) || index < 0 || typeof labelId !== "string" || !labelId))) {
      return Response.json({ error: "snapshot contains invalid assignments" }, { status: 400 });
    }
    if (!Number.isInteger(payload.expectedVersion) || payload.expectedVersion! < 1) {
      return Response.json({ error: "expectedVersion is required" }, { status: 400 });
    }

    const db = getDb();
    const [file] = await db.select().from(pointCloudFiles).where(eq(pointCloudFiles.id, payload.fileId)).limit(1);
    if (!file) return Response.json({ error: "Point-cloud file not found" }, { status: 404 });
    if (file.workflowStatus === "reviewed") {
      return Response.json({ error: "Finished files are locked. Reopen the file before editing annotations." }, { status: 423 });
    }
    if (actor.role === "annotator" && (file.workflowStatus === "ready_for_review" || file.workflowStatus === "reviewed")) {
      return Response.json({ error: "Annotators cannot edit files that are in review or finished" }, { status: 403 });
    }
    if (payload.expectedVersion !== file.version) {
      return Response.json({ error: "The file changed in another session", currentVersion: file.version }, { status: 409 });
    }

    const annotationId = crypto.randomUUID();
    const eventId = crypto.randomUUID();
    const expectedVersion = payload.expectedVersion!;
    const nextVersion = expectedVersion + 1;
    const storedLabelId = isSnapshot ? "__snapshot__" : payload.labelId!;
    const storedSelection = isSnapshot ? payload.snapshot! : payload.pointIndices!;
    const pointCount = storedSelection.length;
    const selectionJson = JSON.stringify(storedSelection);
    const summary = payload.summary?.trim() || (isSnapshot ? `Restored a version with ${pointCount} assignments` : `Labeled ${pointCount} points`);
    const metadataJson = JSON.stringify({ annotationId, labelId: storedLabelId, pointCount });
    const now = new Date().toISOString();
    const raw = getRawDb();
    const results = await raw.batch([
      raw.prepare(`INSERT INTO annotations (id, file_id, label_id, selection_json, author_id, author_email, file_version, created_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM point_cloud_files WHERE id = ? AND version = ?)`)
        .bind(annotationId, file.id, storedLabelId, selectionJson, actor.userId, actor.email, nextVersion, now, file.id, expectedVersion),
      raw.prepare("UPDATE point_cloud_files SET version = ?, updated_by = ?, updated_at = ? WHERE id = ? AND version = ?")
        .bind(nextVersion, actor.userId, now, file.id, expectedVersion),
      raw.prepare(`INSERT INTO audit_events (id, dataset_id, file_id, actor_id, actor_email, action, summary, metadata_json, created_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM annotations WHERE id = ?)`)
        .bind(eventId, file.datasetId, file.id, actor.userId, actor.email, isSnapshot ? "version.restored" : "annotation.created", summary, metadataJson, now, annotationId),
    ]);
    if (!results[0]?.meta.changes || !results[1]?.meta.changes) {
      const [latest] = await db.select({ version: pointCloudFiles.version }).from(pointCloudFiles).where(eq(pointCloudFiles.id, file.id)).limit(1);
      return Response.json({ error: "The file changed in another session", currentVersion: latest?.version ?? file.version }, { status: 409 });
    }

    return Response.json({ annotationId, eventId, version: nextVersion }, { status: 201 });
  } catch (error) {
    return databaseError(error);
  }
}

function databaseError(error: unknown) {
  console.error("Annotation database operation failed", error);
  return Response.json({ error: "Annotation storage is temporarily unavailable" }, { status: 503 });
}
