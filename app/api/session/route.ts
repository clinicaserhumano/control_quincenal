import { apiError, assertSameOrigin, requireSession } from "@/lib/auth";
import { localMode, sessionClient } from "@/lib/supabase";

export const dynamic = "force-dynamic";
export async function GET() {
  try { return Response.json(await requireSession(), { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return apiError(error); }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const body = await request.json();
    if (localMode()) return Response.json({ ok: true });
    const client = await sessionClient();
    if (body.action === "logout") {
      const { error } = await client.auth.signOut();
      if (error) throw new Error("No se pudo cerrar la sesión.");
    } else if (body.action === "login") {
      if (typeof body.email !== "string" || typeof body.password !== "string" || body.email.length > 254 || body.password.length > 256)
        throw new Error("Correo o contraseña no válidos.");
      const { error } = await client.auth.signInWithPassword({ email: body.email.trim(), password: body.password });
      if (error) throw new Error("No se pudo iniciar sesión. Revisa el correo y la contraseña.");
      try { await requireSession(); }
      catch (error) { await client.auth.signOut(); throw error; }
    } else throw new Error("Operación no válida.");
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}
