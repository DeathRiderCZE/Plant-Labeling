import { and, eq } from "drizzle-orm";
import { getDb } from "../../../../db";
import { auditEvents, pointCloudFiles } from "../../../../db/schema";
import { actorFromRequest } from "../../actor";
import { forbidden, hasPermission } from "../../../authz";

const WORKFLOW_STATUSES = new Set(["to_annotate", "in_annotation", "ready_for_review", "reviewed", "needs_revisiting"]);

function annotatorMayTransition(current: string, next: string, submittedBy: string, actorId: string) {
  if (next === "ready_for_review") return current === "to_annotate" || current === "in_annotation" || current === "needs_revisiting";
  return current === "ready_for_review" && next === "in_annotation" && submittedBy === actorId;
}

export async function POST(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  const payload = (await request.json().catch(() => ({}))) as { fileId?: string; status?: string; expectedVersion?: number };
  if (!payload.fileId || !payload.status || !WORKFLOW_STATUSES.has(payload.status)) {
    return Response.json({ error: "A valid fileId and status are required" }, { status: 400 });
  }
  try {
    const db = getDb();
    const [file] = await db.select().from(pointCloudFiles).where(eq(pointCloudFiles.id, payload.fileId)).limit(1);
    if (!file) return Response.json({ error: "Point-cloud file not found" }, { status: 404 });
    if (actor.role === "annotator" && !annotatorMayTransition(file.workflowStatus, payload.status, file.updatedBy, actor.userId)) {
      return Response.json({ error: "Annotators may only send editable files to review or take back their own current review submission" }, { status: 403 });
    }
    if (actor.role !== "annotator" && !hasPermission(actor, "review_files")) return forbidden("review_files");
    if (payload.expectedVersion !== undefined && payload.expectedVersion !== file.version) {
      return Response.json({ error: "The file changed in another session", currentVersion: file.version }, { status: 409 });
    }
    const nextVersion = file.version + 1;
    const [updated] = await db.update(pointCloudFiles).set({
      workflowStatus: payload.status,
      version: nextVersion,
      updatedBy: actor.userId,
      updatedAt: new Date().toISOString(),
    }).where(and(eq(pointCloudFiles.id, payload.fileId), eq(pointCloudFiles.version, file.version))).returning({ version: pointCloudFiles.version });
    if (!updated) return Response.json({ error: "The file changed in another session" }, { status: 409 });
    await db.insert(auditEvents).values({
      id: crypto.randomUUID(),
      datasetId: file.datasetId,
      fileId: file.id,
      actorId: actor.userId,
      actorEmail: actor.email,
      action: "file.workflow.updated",
      summary: `Marked ${file.name} as ${payload.status.replaceAll("_", " ")}`,
      metadataJson: JSON.stringify({ previousStatus: file.workflowStatus, nextStatus: payload.status }),
    });
    return Response.json({ ok: true, status: payload.status, version: updated.version });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Workflow status could not be saved" }, { status: 503 });
  }
}
