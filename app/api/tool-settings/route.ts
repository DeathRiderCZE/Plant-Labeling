import { eq } from "drizzle-orm";
import { getDb, getRawDb } from "../../../db";
import { userToolSettings } from "../../../db/schema";
import { actorFromRequest } from "../actor";

const TOOL_TYPES = new Set(["inspect", "brush", "eraser", "box", "lasso", "region-grow", "controlled-region-grow"]);
const BOX_SHAPES = new Set(["rectangle", "ellipse"]);

type StoredToolPreset = {
  id: string;
  name: string;
  base: string;
  radius: number;
  depthTolerance: number;
  spacing: number;
  visibleOnly: boolean;
  normalAware: boolean;
  normalAngle: number;
  smoothGrowth: boolean;
  boxShape: string;
  rightClickPivot: boolean;
  hidden: boolean;
  isDefault: boolean;
};

function validNumber(value: unknown, minimum: number, maximum: number) {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function validPreset(value: unknown): value is StoredToolPreset {
  if (!value || typeof value !== "object") return false;
  const preset = value as Record<string, unknown>;
  return typeof preset.id === "string" && preset.id.length > 0 && preset.id.length <= 120
    && typeof preset.name === "string" && preset.name.trim().length > 0 && preset.name.length <= 80
    && typeof preset.base === "string" && TOOL_TYPES.has(preset.base)
    && validNumber(preset.radius, 1, 200)
    && validNumber(preset.depthTolerance, 1, 100)
    && validNumber(preset.spacing, 1, 100)
    && typeof preset.visibleOnly === "boolean"
    && typeof preset.normalAware === "boolean"
    && validNumber(preset.normalAngle, 1, 180)
    && typeof preset.smoothGrowth === "boolean"
    && typeof preset.boxShape === "string" && BOX_SHAPES.has(preset.boxShape)
    && typeof preset.rightClickPivot === "boolean"
    && typeof preset.hidden === "boolean"
    && typeof preset.isDefault === "boolean";
}

function parsePresets(value: unknown) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 50 || !value.every(validPreset)) return null;
  const identifiers = new Set(value.map((preset) => preset.id));
  return identifiers.size === value.length ? value : null;
}

export async function GET(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  try {
    const [row] = await getDb().select({ presetsJson: userToolSettings.presetsJson, updatedAt: userToolSettings.updatedAt })
      .from(userToolSettings).where(eq(userToolSettings.userId, actor.userId)).limit(1);
    return Response.json({ presets: row ? JSON.parse(row.presetsJson) : null, updatedAt: row?.updatedAt ?? null });
  } catch {
    return Response.json({ error: "Tool settings are unavailable" }, { status: 503 });
  }
}

export async function PUT(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  const payload = (await request.json().catch(() => ({}))) as { presets?: unknown };
  const presets = parsePresets(payload.presets);
  if (!presets) return Response.json({ error: "Tool settings are invalid" }, { status: 400 });
  try {
    const raw = getRawDb();
    const now = new Date().toISOString();
    await raw.batch([
      raw.prepare("INSERT INTO user_tool_settings (user_id, email, presets_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET email = excluded.email, presets_json = excluded.presets_json, updated_at = excluded.updated_at")
        .bind(actor.userId, actor.email, JSON.stringify(presets), now),
      raw.prepare("INSERT INTO audit_events (id, dataset_id, file_id, actor_id, actor_email, action, summary, metadata_json) VALUES (?, '', '', ?, ?, 'user.tools.updated', 'Updated personal tool settings', ?)")
        .bind(crypto.randomUUID(), actor.userId, actor.email, JSON.stringify({ presetCount: presets.length })),
    ]);
    return Response.json({ ok: true, updatedAt: now });
  } catch {
    return Response.json({ error: "Tool settings could not be saved" }, { status: 503 });
  }
}
