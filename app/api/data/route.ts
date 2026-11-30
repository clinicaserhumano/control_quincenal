import { readDatabase, updateDatabase } from "@/lib/store";
import { closingAmount, period, rateFor, scheduledMinutes, todayISO, totals, validDate, validMonth, workedMinutes } from "@/lib/calculos";
import type { Provider, WorkDay } from "@/lib/model";
import { AccessError, apiError, assertSameOrigin, requireSession } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const text = (value: unknown, max = 200) => typeof value === "string" ? value.trim().slice(0, max) : "";
function finite(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1e8) throw new Error(`${label} no válido.`);
  return value;
}
export async function GET() {
  try {
    await requireSession();
    return Response.json(await readDatabase(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await requireSession();
    const body = await request.json();
    if (session.role !== "admin" && !["day", "deleteDay"].includes(body.action))
      throw new AccessError("Solo el administrador puede cambiar personal, cerrar quincenas o registrar pagos.", 403);
    const result = await updateDatabase(body.revision, db => {
      if (body.action === "provider") {
        const input = body.provider as Provider;
        if (!input || !text(input.name)) throw new Error("Escribe el nombre del prestador.");
        if (!["monthly", "hourly"].includes(input.mode)) throw new Error("Modalidad no válida.");
        if (!Array.isArray(input.schedule) || input.schedule.length !== 7 ||
          new Set(input.schedule.map(s => s.day)).size !== 7) throw new Error("El horario debe incluir los siete días.");
        const schedule = input.schedule.map(s => {
          if (!Number.isInteger(s.day) || s.day < 0 || s.day > 6 || typeof s.enabled !== "boolean") throw new Error("Día no válido.");
          const row = { day: s.day, enabled: s.enabled, start: text(s.start, 5), end: text(s.end, 5), lunch: finite(s.lunch, "Almuerzo") };
          if (row.enabled) workedMinutes(row);
          return row;
        });
        if (input.mode === "monthly" && !schedule.some(s => s.enabled)) throw new Error("Activa al menos un día de trabajo.");
        if (input.mode === "monthly" && schedule.some(s => s.enabled !== (s.day >= 1 && s.day <= 5) || (s.enabled && workedMinutes(s) !== 480)))
          throw new Error("El sueldo mensual requiere lunes a viernes, 8 horas netas diarias y 40 semanales.");
        const old = input.id ? db.providers.find(p => p.id === input.id) : null;
        if (input.id && !old) throw new Error("Prestador no encontrado.");
        const provider: Provider = {
          id: old?.id ?? crypto.randomUUID(), name: text(input.name), identification: text(input.identification, 30),
          role: text(input.role), salary: finite(input.salary, "Sueldo"), mode: input.mode,
          hourlyRate: finite(input.hourlyRate, "Tarifa"), active: input.active !== false, schedule,
        };
        if ((provider.mode === "monthly" ? provider.salary : provider.hourlyRate) <= 0) throw new Error("El sueldo o tarifa debe ser mayor a cero.");
        const calculationChanged = old && (old.salary !== provider.salary || old.mode !== provider.mode ||
          old.hourlyRate !== provider.hourlyRate || JSON.stringify(old.schedule) !== JSON.stringify(provider.schedule));
        if (calculationChanged) {
          // Evaluate both halves: financial parameters stay fixed while a month has open records.
          const openMonth = db.days.some(d => d.providerId === provider.id &&
            !([1, 2] as const).every(h => db.settlements.some(s => s.providerId === provider.id && s.month === d.date.slice(0, 7) && s.half === h)));
          if (openMonth) throw new Error("Cierra ambas quincenas de los meses con jornadas antes de cambiar sueldo, modalidad u horario.");
        }
        if (old) db.providers[db.providers.indexOf(old)] = provider;
        else db.providers.push(provider);
      } else if (["day", "deleteDay", "close", "pay"].includes(body.action)) {
        if (body.action === "pay") {
          const settlement = db.settlements.find(s => s.id === body.id);
          if (!settlement) throw new Error("Liquidación no encontrada.");
          if (settlement.paidAt) throw new Error("Esta quincena ya está pagada.");
          settlement.paidAt = todayISO();
          settlement.paidBy = session.id;
          return;
        }
        const provider = db.providers.find(p => p.id === body.providerId);
        if (!provider) throw new Error("Prestador no encontrado.");
        if (body.action === "close") {
          if (!validMonth(body.month) || ![1, 2].includes(body.half)) throw new Error("Quincena no válida.");
          if (db.settlements.some(s => s.providerId === provider.id && s.month === body.month && s.half === body.half))
            throw new Error("La quincena ya está cerrada.");
          const { from, to } = period(body.month, body.half);
          if (to > todayISO()) throw new Error("Puedes cerrar la quincena desde su último día.");
          const days = db.days.filter(d => d.providerId === provider.id && d.date >= from && d.date <= to);
          if (!days.length) throw new Error("Registra al menos un día antes de cerrar.");
          if (body.half === 2 && !db.settlements.some(s => s.providerId === provider.id && s.month === body.month && s.half === 1))
            throw new Error("Cierra primero la primera quincena de este mes.");
          const other = db.settlements.find(s => s.providerId === provider.id && s.month === body.month && s.half !== body.half);
          const monthDays = db.days.filter(d => d.providerId === provider.id && d.date.startsWith(body.month));
          db.settlements.push({
            id: crypto.randomUUID(), providerId: provider.id, providerName: provider.name,
            identification: provider.identification, month: body.month, half: body.half, from, to,
            days: structuredClone(days), ...totals(days),
            ...closingAmount(provider, body.month, body.half, monthDays, other?.amount),
            createdAt: new Date().toISOString(), createdBy: session.id, paidAt: null,
          });
          return;
        }
        if (!validDate(body.date)) throw new Error("Fecha no válida.");
        if (db.settlements.some(s => s.providerId === provider.id && body.date >= s.from && body.date <= s.to))
          throw new Error("La quincena está cerrada. Sus registros no se pueden modificar.");
        const old = db.days.find(d => d.providerId === provider.id && d.date === body.date);
        if (body.action === "deleteDay") {
          if (!old) throw new Error("Registro no encontrado.");
          db.days = db.days.filter(d => d.id !== old.id);
          return;
        }
        if (!provider.active) throw new Error("Activa al prestador para registrar horas.");
        if (body.date > todayISO()) throw new Error("No puedes registrar asistencia futura.");
        const day: WorkDay = {
          id: old?.id ?? crypto.randomUUID(), providerId: provider.id, date: body.date,
          start: text(body.start, 5), end: text(body.end, 5), lunch: finite(body.lunch, "Almuerzo"),
          note: text(body.note, 1000), rate: old?.rate ?? rateFor(provider, body.date.slice(0, 7)),
        };
        workedMinutes(day);
        // New monthly records separate extra/rest-day hours without assigning an unagreed rate.
        // Existing legacy records retain their original payment rules.
        if (provider.mode === "monthly" && (!old || old.regularMinutes !== undefined))
          day.regularMinutes = Math.min(workedMinutes(day), scheduledMinutes(provider, day.date));
        if (old) db.days[db.days.indexOf(old)] = day;
        else db.days.push(day);
      } else throw new Error("Operación no válida.");
    }, session, body.action);
    return Response.json(result);
  } catch (error) { return apiError(error); }
}
