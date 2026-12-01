import { readDatabase, updateDatabase } from "@/lib/store";
import { authorizedExtraAmount, closingAmount, inService, parametersAt, period, rateFor, splitWorkedMinutes, todayISO, totals, unresolvedAttendance, validDate, validMonth, workedMinutes, weekday } from "@/lib/calculos";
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
      if (body.action === "rectify") {
        const original = db.settlements.find(s => s.id === body.id);
        const difference = body.difference;
        const reason = text(body.reason, 1000);
        if (!original) throw new Error("Liquidación no encontrada.");
        if (typeof difference !== "number" || !Number.isFinite(difference) || Math.abs(difference) > 1e8 ||
          difference === 0 || Math.abs(difference * 100 - Math.round(difference * 100)) > 1e-7 || !reason)
          throw new Error("Indica una diferencia no nula en centavos y el motivo.");
        (db.rectifications ??= []).push({ id: crypto.randomUUID(), settlementId: original.id,
          difference, reason, createdBy: session.id, createdAt: new Date().toISOString() });
      } else if (body.action === "provider") {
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
        if (input.mode === "monthly" && schedule.some(s => s.enabled !== (s.day >= 1 && s.day <= 5) || (s.enabled && workedMinutes(s) < 480)))
          throw new Error("El sueldo mensual requiere lunes a viernes y al menos 8 horas netas por día.");
        const old = input.id ? db.providers.find(p => p.id === input.id) : null;
        if (input.id && !old) throw new Error("Prestador no encontrado.");
        const serviceStart = text(input.serviceStart, 10);
        const serviceEnd = text(input.serviceEnd, 10);
        if (((!old || old.parameterVersions?.length) && !validDate(serviceStart)) || (serviceStart && !validDate(serviceStart)) || (serviceEnd && !validDate(serviceEnd)) ||
          (serviceStart && serviceEnd && serviceEnd < serviceStart)) throw new Error("Indica fechas de servicio válidas.");
        if (old && (old.serviceStart !== (serviceStart || undefined) || old.serviceEnd !== (serviceEnd || undefined)) &&
          (db.days.some(d => d.providerId === old.id && ((serviceStart && d.date < serviceStart) || (serviceEnd && d.date > serviceEnd))) ||
           db.settlements.some(s => s.providerId === old.id)))
          throw new Error("No se pueden cambiar fechas que afecten registros o liquidaciones existentes sin conciliación.");
        const provider: Provider = {
          id: old?.id ?? crypto.randomUUID(), name: text(input.name), identification: text(input.identification, 30),
          role: text(input.role), salary: finite(input.salary, "Sueldo"), mode: input.mode,
          hourlyRate: finite(input.hourlyRate, "Tarifa"), active: input.active !== false, schedule,
          ...(serviceStart ? { serviceStart } : {}), ...(serviceEnd ? { serviceEnd } : {}),
          ...(old?.parameterVersions ? { parameterVersions: structuredClone(old.parameterVersions) } : {}),
        };
        if ((provider.mode === "monthly" ? provider.salary : provider.hourlyRate) <= 0) throw new Error("El sueldo o tarifa debe ser mayor a cero.");
        const calculationChanged = old && (old.salary !== provider.salary || old.mode !== provider.mode ||
          old.hourlyRate !== provider.hourlyRate || JSON.stringify(old.schedule) !== JSON.stringify(provider.schedule));
        if (!old || calculationChanged) {
          const effectiveFrom = !old ? serviceStart : text(input.effectiveFrom, 10);
          if (!validDate(effectiveFrom)) throw new Error("Indica la fecha de vigencia de los parámetros.");
          if (old && !old.parameterVersions?.length)
            throw new Error("Los parámetros antiguos requieren conciliación antes de registrar una nueva vigencia.");
          if (old && (old.parameterVersions!.some(v => v.effectiveFrom >= effectiveFrom) ||
            db.days.some(d => d.providerId === old.id && d.date >= effectiveFrom) ||
            db.settlements.some(s => s.providerId === old.id && s.to >= effectiveFrom)))
            throw new Error("La vigencia debe ser posterior a las versiones y registros existentes.");
          provider.parameterVersions = [...(provider.parameterVersions ?? []), {
            effectiveFrom, salary: provider.salary, mode: provider.mode, hourlyRate: provider.hourlyRate,
            schedule: structuredClone(schedule), createdBy: session.id, createdAt: new Date().toISOString(),
          }];
        }
        if (old) db.providers[db.providers.indexOf(old)] = provider;
        else db.providers.push(provider);
      } else if (["day", "deleteDay", "resolve", "close", "pay"].includes(body.action)) {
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
          if (!provider.parameterVersions?.length) throw new Error("Se requiere conciliar las vigencias históricas antes de cerrar.");
          if (!days.length && !text(body.reason, 1000)) throw new Error("Indica el motivo del período sin actividad.");
          const issues = unresolvedAttendance(provider, body.month, days, from, to);
          if (issues.length) throw new Error(`No se puede cerrar: ${issues.join("; ")}.`);
          if (body.half === 2 && !(provider.serviceStart && provider.serviceStart >= `${body.month}-16`) &&
            !db.settlements.some(s => s.providerId === provider.id && s.month === body.month && s.half === 1))
            throw new Error("Cierra primero la primera quincena de este mes.");
          const other = db.settlements.find(s => s.providerId === provider.id && s.month === body.month && s.half !== body.half);
          const monthDays = db.days.filter(d => d.providerId === provider.id && d.date.startsWith(body.month));
          const calculation = closingAmount(provider, body.month, body.half, monthDays, other?.ordinaryAmount ?? other?.amount);
          const extraAmount = authorizedExtraAmount(days);
          db.settlements.push({
            id: crypto.randomUUID(), providerId: provider.id, providerName: provider.name,
            identification: provider.identification, month: body.month, half: body.half, from, to,
            days: structuredClone(days), ...totals(days),
            ...calculation, extraAmount, ordinaryAmount: Math.round((calculation.amount - extraAmount) * 100) / 100,
            createdAt: new Date().toISOString(), createdBy: session.id, paidAt: null,
            ...(!days.length ? { inactiveReason: text(body.reason, 1000) } : {}),
          });
          return;
        }
        if (!validDate(body.date)) throw new Error("Fecha no válida.");
        if (db.settlements.some(s => s.providerId === provider.id && body.date >= s.from && body.date <= s.to))
          throw new Error("La quincena está cerrada. Sus registros no se pueden modificar.");
        const old = db.days.find(d => d.providerId === provider.id && d.date === body.date);
        if (body.action === "resolve") {
          if (!provider.parameterVersions?.length) throw new Error("Se requiere conciliar las vigencias históricas antes de calcular.");
          if (!inService(provider, body.date) || body.date > todayISO()) throw new Error("Fecha fuera de la vigencia o futura.");
          const reason = text(body.reason, 1000);
          if (!reason) throw new Error("Indica el motivo de la resolución.");
          const resolution = { reason, actor: session.id, at: new Date().toISOString() };
          if (["leave", "absence", "holiday"].includes(body.kind)) {
            if (old) throw new Error("Ya existe un registro para esta fecha; no se puede sobrescribir.");
            const parameters = parametersAt(provider, body.date);
            db.days.push({
              id: crypto.randomUUID(), providerId: provider.id, date: body.date, start: "", end: "", lunch: 0,
              note: reason, rate: rateFor(parameters, body.date.slice(0, 7)), regularMinutes: 0,
              calculationVersion: "schedule-overlap-v2", status: body.kind, resolution,
              createdBy: session.id, createdAt: resolution.at,
            });
          } else if (body.kind === "holidayWork") {
            if (!old || old.status !== "holiday" || old.start || old.end || old.extraResolution)
              throw new Error("Se requiere un feriado no laborado sin otra incidencia.");
            const interval = { start: text(body.start, 5), end: text(body.end, 5), lunch: finite(body.lunch, "Almuerzo") };
            workedMinutes(interval);
            old.status = "holiday-worked";
            old.start = interval.start; old.end = interval.end; old.lunch = interval.lunch;
            old.regularMinutes = 0;
            old.holidayWork = resolution;
          } else if (body.kind === "correctClassification") {
            if (!old?.resolution || !["leave", "absence", "holiday"].includes(old.status ?? "") ||
              !["leave", "absence", "holiday"].includes(body.status)) throw new Error("Clasificación no válida para corregir.");
            old.decisionHistory = [...(old.decisionHistory ?? []), {
              kind: "classification", previous: { status: old.status, resolution: old.resolution }, ...resolution,
            }];
            old.status = body.status;
            old.resolution = resolution;
          } else if (body.kind === "correctExtra") {
            if (!old?.extraResolution || typeof body.approved !== "boolean") throw new Error("Autorización no válida para corregir.");
            old.decisionHistory = [...(old.decisionHistory ?? []), {
              kind: "extra", previous: structuredClone(old.extraResolution), ...resolution,
            }];
            old.extraResolution = { ...resolution, approved: body.approved, minutes: old.extraResolution.minutes };
          } else if (body.kind === "partial") {
            if (!old || old.calculationVersion !== "schedule-overlap-v2" || ["leave", "absence", "holiday"].includes(old.status ?? "")) throw new Error("La jornada requiere conciliación.");
            if (old.resolution) throw new Error("La diferencia ya fue resuelta; su corrección requiere conciliación.");
            old.status = "partial";
            old.resolution = resolution;
          } else if (body.kind === "extra") {
            if (!old || old.calculationVersion !== "schedule-overlap-v2") throw new Error("La jornada requiere conciliación.");
            if (old.extraResolution) throw new Error("El tiempo adicional ya fue resuelto; su corrección requiere conciliación.");
            const minutes = workedMinutes(old) - (old.regularMinutes ?? 0);
            if (minutes <= 0 || typeof body.approved !== "boolean") throw new Error("No existe tiempo adicional pendiente o falta la decisión.");
            old.extraResolution = { ...resolution, minutes, approved: body.approved };
          } else throw new Error("Clasificación no válida.");
          return;
        }
        if (body.action === "deleteDay") {
          if (!old) throw new Error("Registro no encontrado.");
          if (provider.mode === "monthly" || old.regularMinutes === undefined || old.resolution || old.extraResolution)
            throw new Error("No se puede eliminar esta jornada sin un procedimiento de conciliación que preserve su regla de cálculo.");
          db.days = db.days.filter(d => d.id !== old.id);
          return;
        }
        if (!provider.active) throw new Error("Activa al prestador para registrar horas.");
        if (old?.resolution || old?.extraResolution) throw new Error("La jornada tiene una resolución administrativa y requiere conciliación para modificarla.");
        if (old && ["leave", "absence", "holiday"].includes(old.status ?? "")) throw new Error("No se puede sobrescribir una incidencia clasificada.");
        if (body.date > todayISO()) throw new Error("No puedes registrar asistencia futura.");
        if (!inService(provider, body.date)) throw new Error("La fecha está fuera de la vigencia del servicio.");
        if (!provider.parameterVersions?.length) throw new Error("Se requiere conciliar las vigencias históricas antes de calcular.");
        const parameters = parametersAt(provider, body.date);
        if (parameters.mode === "monthly" && old && old.calculationVersion !== "schedule-overlap-v2")
          throw new Error("La jornada histórica requiere conciliación antes de modificar su regla de cálculo.");
        const day: WorkDay = {
          id: old?.id ?? crypto.randomUUID(), providerId: provider.id, date: body.date,
          start: text(body.start, 5), end: text(body.end, 5), lunch: finite(body.lunch, "Almuerzo"),
          note: text(body.note, 1000), rate: old?.rate ?? rateFor(parameters, body.date.slice(0, 7)),
          createdBy: old?.createdBy ?? session.id, createdAt: old?.createdAt ?? new Date().toISOString(),
          updatedBy: session.id, updatedAt: new Date().toISOString(),
        };
        workedMinutes(day);
        const lunchStart = text(body.lunchStart, 5);
        if (lunchStart) day.lunchStart = lunchStart;
        day.regularMinutes = splitWorkedMinutes(day, parameters.schedule.find(s => s.day === weekday(day.date))).regular;
        day.calculationVersion = "schedule-overlap-v2";
        day.status = "worked";
        if (old) db.days[db.days.indexOf(old)] = day;
        else db.days.push(day);
      } else throw new Error("Operación no válida.");
    }, session, body.action === "resolve" ? (body.kind === "holidayWork" ? "holiday_work" : ["extra", "correctExtra"].includes(body.kind) ? "authorize" : "classify") : body.action);
    return Response.json(result);
  } catch (error) { return apiError(error); }
}
