import { asc, eq } from "drizzle-orm";
import { getDb, getRawDb } from "../../../db";
import { labels as labelTable } from "../../../db/schema";
import { actorFromRequest } from "../actor";
import { forbidden, hasPermission } from "../../authz";

type LabelInput = {
  id: string;
  name: string;
  color: string;
  shortcut: string;
};

export async function GET(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  const datasetId = new URL(request.url).searchParams.get("datasetId");
  if (!datasetId) return Response.json({ error: "datasetId is required" }, { status: 400 });
  try {
    const rows = await getDb().select({
      id: labelTable.id,
      name: labelTable.name,
      color: labelTable.color,
      shortcut: labelTable.shortcut,
    }).from(labelTable).where(eq(labelTable.datasetId, datasetId)).orderBy(asc(labelTable.sortOrder));
    return Response.json({ labels: rows });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Labels unavailable" }, { status: 503 });
  }
}

export async function PUT(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  if (!hasPermission(actor, "manage_labels")) return forbidden("manage_labels");
  const payload = (await request.json().catch(() => ({}))) as { datasetId?: string; labels?: LabelInput[] };
  const datasetId = payload.datasetId?.trim();
  const labels = payload.labels;
  if (!datasetId || !Array.isArray(labels) || labels.length < 1 || labels.length > 100) {
    return Response.json({ error: "datasetId and 1-100 labels are required" }, { status: 400 });
  }
  const valid = labels.every((label) =>
    typeof label.id === "string" && label.id.length > 0 && label.id.length <= 100
    && typeof label.name === "string" && label.name.trim().length > 0 && label.name.length <= 100
    && /^#[0-9a-f]{6}$/i.test(label.color)
    && typeof label.shortcut === "string" && label.shortcut.length <= 4,
  );
  if (!valid || new Set(labels.map((label) => label.id)).size !== labels.length) {
    return Response.json({ error: "Labels contain invalid or duplicate values" }, { status: 400 });
  }

  try {
    const raw = getRawDb();
    await raw.batch([
      raw.prepare("DELETE FROM labels WHERE dataset_id = ?").bind(datasetId),
      ...labels.map((label, index) => raw.prepare("INSERT INTO labels (id, dataset_id, group_name, name, color, shortcut, sort_order) VALUES (?, ?, 'Labels', ?, ?, ?, ?)")
        .bind(label.id, datasetId, label.name.trim(), label.color, label.shortcut, index)),
      raw.prepare("INSERT INTO audit_events (id, dataset_id, file_id, actor_id, actor_email, action, summary, metadata_json) VALUES (?, ?, '', ?, ?, 'labels.updated', ?, ?)")
        .bind(crypto.randomUUID(), datasetId, actor.userId, actor.email, `Updated the label set (${labels.length} labels)`, JSON.stringify({ labelIds: labels.map((label) => label.id) })),
    ]);
    return Response.json({ labels });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Labels could not be saved" }, { status: 503 });
  }
}

export async function PATCH(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  if (!hasPermission(actor, "manage_labels")) return forbidden("manage_labels");
  const payload = (await request.json().catch(() => ({}))) as { datasetId?: string; labels?: LabelInput[] };
  const datasetId = payload.datasetId?.trim();
  const additions = payload.labels;
  if (!datasetId || !Array.isArray(additions) || additions.length < 1 || additions.length > 100
    || !additions.every((label) => typeof label.id === "string" && Boolean(label.id) && label.id.length <= 100
      && typeof label.name === "string" && Boolean(label.name.trim()) && label.name.length <= 100
      && /^#[0-9a-f]{6}$/i.test(label.color) && typeof label.shortcut === "string" && label.shortcut.length <= 4)) {
    return Response.json({ error: "datasetId and valid labels are required" }, { status: 400 });
  }
  try {
    const raw = getRawDb();
    const existing = await getDb().select().from(labelTable).where(eq(labelTable.datasetId, datasetId));
    const existingIds = new Set(existing.map((label) => label.id));
    const existingNames = new Set(existing.map((label) => label.name.toLocaleLowerCase()));
    const accepted = additions.filter((label) => !existingIds.has(label.id) && !existingNames.has(label.name.trim().toLocaleLowerCase()));
    if (accepted.length) {
      await raw.batch([
        ...accepted.map((label, index) => raw.prepare("INSERT INTO labels (id, dataset_id, group_name, name, color, shortcut, sort_order) VALUES (?, ?, 'Labels', ?, ?, ?, ?)")
          .bind(label.id, datasetId, label.name.trim(), label.color, label.shortcut, existing.length + index)),
        raw.prepare("INSERT INTO audit_events (id, dataset_id, file_id, actor_id, actor_email, action, summary, metadata_json) VALUES (?, ?, '', ?, ?, 'labels.imported', ?, ?)")
          .bind(crypto.randomUUID(), datasetId, actor.userId, actor.email, `Imported ${accepted.length} annotation classes`, JSON.stringify({ labelIds: accepted.map((label) => label.id) })),
      ]);
    }
    const labels = await getDb().select({ id: labelTable.id, name: labelTable.name, color: labelTable.color, shortcut: labelTable.shortcut })
      .from(labelTable).where(eq(labelTable.datasetId, datasetId)).orderBy(asc(labelTable.sortOrder));
    return Response.json({ labels, added: accepted.length });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Labels could not be imported" }, { status: 503 });
  }
}
