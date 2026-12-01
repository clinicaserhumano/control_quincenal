// No local writes. Dry-run unless --confirm is explicitly passed.
import { readFile } from "node:fs/promises";
import { createClient } from "@supabase/supabase-js";
import { period, roundMoney, totals, validDate, validMonth, workedMinutes } from "../lib/calculos.ts";

const args = process.argv.slice(2);
const option = key => args.includes(key) ? args[args.indexOf(key) + 1] : undefined;
const insist = (condition, message) => { if (!condition) throw new Error(message); };
const number = n => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1e10;
const unique = (rows, key) => new Set(rows.map(key)).size === rows.length;
try {
  const file = option("--file") ?? "data/horas.json";
  const db = JSON.parse(await readFile(file, "utf8"));
  insist(db.version === 1 && Number.isSafeInteger(db.revision) && db.revision >= 0, "Versión/revisión no válida.");
  for (const key of ["providers", "days", "settlements"]) {
    insist(Array.isArray(db[key]), `Falta ${key}.`);
    insist(db[key].every(row => row && typeof row.id === "string" && row.id.length > 0), `Identificadores no válidos en ${key}.`);
    insist(unique(db[key], row => row.id), `Identificadores duplicados en ${key}.`);
  }
  const ids = new Set(db.providers.map(p => p.id));
  const validateDay = d => {
    insist(ids.has(d.providerId) && validDate(d.date) && number(d.rate), "Jornada no válida.");
    const minutes = workedMinutes(d);
    insist(d.regularMinutes === undefined || (Number.isInteger(d.regularMinutes) && d.regularMinutes >= 0 && d.regularMinutes <= minutes), "Horas ordinarias no válidas.");
    insist(typeof d.note === "string", "Observación no válida.");
  };
  for (const p of db.providers) {
    insist(typeof p.name === "string" && p.name.trim() && ["monthly", "hourly"].includes(p.mode) &&
      number(p.salary) && number(p.hourlyRate) && typeof p.active === "boolean", "Personal no válido.");
    insist(Array.isArray(p.schedule) && p.schedule.length === 7 && unique(p.schedule, s => s.day), "Horario no válido.");
    for (const s of p.schedule) {
      insist(Number.isInteger(s.day) && s.day >= 0 && s.day <= 6 && typeof s.enabled === "boolean", "Día de horario no válido.");
      if (s.enabled) workedMinutes(s);
    }
  }
  db.days.forEach(validateDay);
  insist(unique(db.days, d => `${d.providerId}|${d.date}`), "Jornadas duplicadas.");
  insist(unique(db.settlements, s => `${s.providerId}|${s.month}|${s.half}`), "Liquidaciones duplicadas.");
  for (const s of db.settlements) {
    insist(ids.has(s.providerId) && validMonth(s.month) && [1, 2].includes(s.half) &&
      validDate(s.from) && validDate(s.to) && s.from <= s.to && number(s.amount) &&
      number(s.minutes) && Array.isArray(s.days) && (s.paidAt === null || validDate(s.paidAt)), "Liquidación no válida.");
    s.days.forEach(validateDay);
    insist(s.days.every(d => d.providerId === s.providerId && d.date >= s.from && d.date <= s.to), "Detalle fuera del período.");
    const bounds = period(s.month, s.half);
    insist(s.from === bounds.from && s.to === bounds.to, "Límites de liquidación incorrectos; concilia antes de importar.");
    insist(unique(s.days, d => `${d.providerId}|${d.date}`), "Detalle de liquidación duplicado.");
    const detail = totals(s.days);
    insist(detail.minutes === s.minutes && typeof (s.adjustment ?? 0) === "number" && Number.isFinite(s.adjustment ?? 0) &&
      Math.abs(roundMoney(detail.amount + (s.adjustment ?? 0)) - s.amount) < 0.001,
      "Importe o minutos no coinciden con el detalle; concilia antes de importar.");
  }
  console.log(`Validado: ${db.providers.length} personas, ${db.days.length} jornadas, ${db.settlements.length} liquidaciones.`);
  if (!args.includes("--confirm")) {
    console.log("Simulación: no se escribió ningún dato. Usa --confirm --actor UUID_ADMIN para importar a una base vacía.");
  } else {
    const actor = option("--actor");
    insist(actor && /^[0-9a-f-]{36}$/i.test(actor), "Indica --actor con el UUID del administrador activo.");
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
    insist(url && secret, "Faltan las variables de Supabase en .env.local.");
    const client = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await client.rpc("hours_commit", {
      p_revision: 0, p_data: db, p_actor: actor, p_action: "import",
    });
    if (error) throw new Error(`Importación rechazada: ${error.message}`);
    console.log(`Importación completa. Revisión en Supabase: ${data.revision}. El archivo local sigue intacto.`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "No se pudo importar.");
  process.exitCode = 1;
}
