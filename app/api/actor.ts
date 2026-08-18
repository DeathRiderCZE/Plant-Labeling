import { getChatGPTUser } from "../chatgpt-auth";
import { localAdmin, resolveIdentity, resolvePreviewToken, type Actor } from "../authz";

export type { Actor } from "../authz";

export const PREVIEW_COOKIE = "canopy_preview_account";

function cookieValue(request: Request, name: string) {
  const entry = request.headers.get("cookie")?.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return entry ? decodeURIComponent(entry.slice(name.length + 1)) : "";
}

export async function actorFromRequest(request: Request): Promise<Actor | null> {
  const previewToken = cookieValue(request, PREVIEW_COOKIE);
  if (previewToken) {
    const preview = await resolvePreviewToken(previewToken);
    if (preview) return preview;
  }

  const user = await getChatGPTUser();
  if (user) return resolveIdentity(user);

  const hostname = new URL(request.url).hostname;
  if (hostname === "localhost" || hostname === "127.0.0.1") return localAdmin();
  return null;
}

export function actorColor(userId: string) {
  const colors = ["#e4a9f4", "#70b7ff", "#f4ba68", "#8bd450", "#f27f78", "#74d3c1"];
  let hash = 0;
  for (let index = 0; index < userId.length; index += 1) hash = (hash * 31 + userId.charCodeAt(index)) | 0;
  return colors[Math.abs(hash) % colors.length];
}
