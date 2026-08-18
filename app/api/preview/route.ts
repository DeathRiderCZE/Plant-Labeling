import { resolvePreviewToken } from "../../authz";
import { PREVIEW_COOKIE } from "../actor";

function safeReturnTo(value: string | null) {
  return value?.startsWith("/") && !value.startsWith("//") ? value : "/";
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const returnTo = safeReturnTo(url.searchParams.get("return_to"));
  if (url.searchParams.get("logout") === "1") {
    return new Response(null, { status: 302, headers: { location: returnTo, "set-cookie": `${PREVIEW_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` } });
  }
  const token = url.searchParams.get("token") ?? "";
  const actor = await resolvePreviewToken(token).catch(() => null);
  if (!actor) return Response.json({ error: "This preview account link is invalid or disabled" }, { status: 401 });
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return new Response(null, {
    status: 302,
    headers: {
      location: returnTo,
      "set-cookie": `${PREVIEW_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${secure}`,
    },
  });
}
