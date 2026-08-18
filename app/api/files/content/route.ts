import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { getDb } from "../../../../db";
import { pointCloudFiles } from "../../../../db/schema";
import { actorFromRequest } from "../../actor";

type StoredObject = { body: ReadableStream; httpEtag?: string; size?: number };
type PointCloudBucket = { get(key: string): Promise<StoredObject | null> };

export async function GET(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  const url = new URL(request.url);
  const fileId = url.searchParams.get("fileId")?.trim();
  if (!fileId) return Response.json({ error: "fileId is required" }, { status: 400 });

  try {
    const [file] = await getDb().select({ name: pointCloudFiles.name, storageKey: pointCloudFiles.storageKey, deletedAt: pointCloudFiles.deletedAt })
      .from(pointCloudFiles).where(eq(pointCloudFiles.id, fileId)).limit(1);
    if (!file || file.deletedAt) return Response.json({ error: "Point-cloud file not found" }, { status: 404 });
    if (!file.storageKey) return Response.json({ error: "This demo file does not have stored source bytes" }, { status: 404 });
    const bucket = (env as unknown as { POINT_CLOUDS?: PointCloudBucket }).POINT_CLOUDS;
    if (!bucket) return Response.json({ error: "Point-cloud storage is unavailable" }, { status: 503 });
    const object = await bucket.get(file.storageKey);
    if (!object) return Response.json({ error: "Stored point cloud not found" }, { status: 404 });
    const safeName = file.name.replace(/[\r\n"]/g, "_");
    return new Response(object.body, {
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": `${url.searchParams.get("download") === "1" ? "attachment" : "inline"}; filename="${safeName}"`,
        ...(object.httpEtag ? { etag: object.httpEtag } : {}),
        ...(object.size ? { "content-length": String(object.size) } : {}),
        "cache-control": "private, no-store",
      },
    });
  } catch {
    return Response.json({ error: "Point-cloud bytes are unavailable" }, { status: 503 });
  }
}
