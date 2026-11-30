import "server-only";
import { localMode, sessionClient } from "./supabase";

export type Session = { id: string; email: string; role: "admin" | "operator"; storage: "local" | "supabase" };
export class AccessError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export async function requireSession(): Promise<Session> {
  if (localMode()) return { id: "local", email: "Modo local", role: "admin", storage: "local" };
  const client = await sessionClient();
  const { data: { user }, error } = await client.auth.getUser();
  if (error || !user) throw new AccessError("Inicia sesión para continuar.", 401);
  const { data: profile, error: profileError } = await client.from("profiles").select("role, active").eq("id", user.id).single();
  if (profileError || !profile?.active || !["admin", "operator"].includes(profile.role))
    throw new AccessError("Tu usuario no tiene acceso. Contacta al administrador.", 403);
  return { id: user.id, email: user.email ?? "", role: profile.role, storage: "supabase" };
}

export function assertSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  const parsed = origin ? URL.parse(origin) : null;
  if (!parsed || parsed.host !== request.headers.get("host") || !["https:", "http:"].includes(parsed.protocol))
    throw new AccessError("Origen no autorizado.", 403);
}

export function apiError(error: unknown): Response {
  if (error instanceof AccessError) return Response.json({ error: error.message }, { status: error.status });
  console.error(error);
  return Response.json({ error: error instanceof Error ? error.message : "No se pudo completar la operación." }, { status: 400 });
}
