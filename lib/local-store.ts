// Explicit local-only adapter. Never used on Vercel.
import { mkdir, readFile, writeFile, rename, copyFile } from "node:fs/promises";
import path from "node:path";
import type { Database } from "./model";

const directory = process.env.HOURS_DATA_DIR || path.join(process.cwd(), "data");
const file = path.join(directory, "horas.json");
const globalStore = globalThis as typeof globalThis & { hoursQueue?: Promise<unknown> };
export async function readDatabase(): Promise<Database> {
  try {
    const data = JSON.parse(await readFile(file, "utf8")) as Database;
    if (data.version !== 1 || !Array.isArray(data.providers) || !Array.isArray(data.days) || !Array.isArray(data.settlements))
      throw new Error("Archivo de datos no válido. No se sobrescribió.");
    return data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { version: 1, revision: 0, providers: [], days: [], settlements: [] };
    throw error;
  }
}
export function updateDatabase(revision: number, mutate: (data: Database) => void): Promise<Database> {
  const task = (globalStore.hoursQueue ?? Promise.resolve()).then(async () => {
    const data = await readDatabase();
    if (revision !== data.revision) throw new Error("Los datos cambiaron en otra ventana. Actualiza la página antes de guardar.");
    mutate(data);
    data.revision++;
    await mkdir(directory, { recursive: true });
    try { await copyFile(file, `${file}.bak`); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const temporary = path.join(directory, `horas-${crypto.randomUUID()}.tmp`);
    await writeFile(temporary, JSON.stringify(data, null, 2), "utf8");
    await rename(temporary, file);
    return data;
  });
  globalStore.hoursQueue = task.catch(() => {});
  return task;
}
