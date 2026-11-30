import "server-only";
import { adminClient, localMode } from "./supabase";
import * as local from "./local-store";
import type { Database } from "./model";
import type { Session } from "./auth";

export async function readDatabase(): Promise<Database> {
  if (localMode()) return local.readDatabase();
  const { data, error } = await adminClient().rpc("hours_snapshot");
  if (error) { console.error(error); throw new Error("No se pudieron leer los datos de Supabase. Revisa la configuración y la migración SQL."); }
  return data as Database;
}

export async function updateDatabase(
  revision: number, mutate: (data: Database) => void, session: Session, action: string,
): Promise<Database> {
  if (localMode()) return local.updateDatabase(revision, mutate);
  const data = await readDatabase();
  if (revision !== data.revision) throw new Error("Los datos cambiaron en otra ventana. Actualiza la página antes de guardar.");
  mutate(data);
  // PostgreSQL locks the revision row and commits atomically across Vercel instances.
  const { data: saved, error } = await adminClient().rpc("hours_commit", {
    p_revision: revision, p_data: data, p_actor: session.id, p_action: action,
  });
  if (error) {
    console.error(error);
    if (error.code === "40001") throw new Error("Los datos cambiaron en otra ventana. Actualiza la página antes de guardar.");
    throw new Error("No se pudo guardar en Supabase. Actualiza la página y verifica tus permisos.");
  }
  return saved as Database;
}
