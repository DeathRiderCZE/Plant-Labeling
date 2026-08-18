import { cookies, headers } from "next/headers";
import { getChatGPTUser } from "./chatgpt-auth";
import { localAdmin, resolveIdentity, resolvePreviewToken, type Actor } from "./authz";
import { PREVIEW_COOKIE } from "./api/actor";

export async function getCurrentActor(): Promise<Actor | null> {
  const previewToken = (await cookies()).get(PREVIEW_COOKIE)?.value;
  if (previewToken) {
    const preview = await resolvePreviewToken(previewToken);
    if (preview) return preview;
  }
  const user = await getChatGPTUser();
  if (user) return resolveIdentity(user);
  const hostname = (await headers()).get("host")?.split(":")[0];
  return hostname === "localhost" || hostname === "127.0.0.1" ? localAdmin() : null;
}
