import type { Provider, WorkDay } from "./model.ts";

export function money(value: number): string {
  return new Intl.NumberFormat("es-EC", { style: "currency", currency: "USD" }).format(value);
}
export function roundMoney(value: number): number {
  // Neutralize floating-point accumulation around half-cent boundaries.
  return Math.round((value + Number.EPSILON * Math.max(1, Math.abs(value)) * 8) * 100) / 100;
}
export function todayISO(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Guayaquil", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  return ["year", "month", "day"].map(key => parts.find(p => p.type === key)!.value).join("-");
}
export function validMonth(month: string): boolean { return /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && Number(month.slice(0, 4)) >= 1900; }
export function daysInMonth(month: string): number {
  const [year, m] = month.split("-").map(Number);
  return new Date(Date.UTC(year, m, 0)).getUTCDate();
}
export function dateOf(month: string, day: number): string { return `${month}-${String(day).padStart(2, "0")}`; }
export function weekday(date: string): number { return new Date(`${date}T12:00:00Z`).getUTCDay(); }
export function validDate(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && validMonth(date.slice(0, 7)) &&
    Number(date.slice(8)) >= 1 && Number(date.slice(8)) <= daysInMonth(date.slice(0, 7));
}
export function minutesAt(time: string): number {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error("La hora debe tener formato HH:MM.");
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}
export function workedMinutes(day: { start: string; end: string; lunch: number; status?: WorkDay["status"] }): number {
  if (day.status === "leave" || day.status === "absence" || day.status === "holiday") return 0;
  const gross = minutesAt(day.end) - minutesAt(day.start);
  if (gross <= 0) throw new Error("La salida debe ser posterior a la entrada (jornada del mismo día).");
  if (!Number.isInteger(day.lunch) || day.lunch < 0 || day.lunch >= gross)
    throw new Error("El almuerzo debe ser menor que la duración de la jornada.");
  return gross - day.lunch;
}
/** Split actual work by clock-time overlap, never by total duration alone. */
export function splitWorkedMinutes(
  day: { start: string; end: string; lunch: number; lunchStart?: string },
  schedule: { enabled: boolean; start: string; end: string } | undefined,
): { regular: number; extra: number } {
  const net = workedMinutes(day);
  if (day.lunchStart) {
    const lunchStart = minutesAt(day.lunchStart);
    if (lunchStart < minutesAt(day.start) || lunchStart + day.lunch > minutesAt(day.end))
      throw new Error("El almuerzo debe estar dentro de la jornada.");
  }
  if (!schedule?.enabled) return { regular: 0, extra: net };
  const start = minutesAt(day.start), end = minutesAt(day.end);
  const scheduledStart = minutesAt(schedule.start), scheduledEnd = minutesAt(schedule.end);
  if (scheduledEnd <= scheduledStart) throw new Error("Horario asignado no válido.");
  const insideStart = Math.max(start, scheduledStart), insideEnd = Math.min(end, scheduledEnd);
  const insideGross = Math.max(0, insideEnd - insideStart);
  let insideLunch = 0;
  if (day.lunch) {
    if (day.lunchStart) {
      const lunchStart = minutesAt(day.lunchStart), lunchEnd = lunchStart + day.lunch;
      if (lunchStart < start || lunchEnd > end) throw new Error("El almuerzo debe estar dentro de la jornada.");
      insideLunch = Math.max(0, Math.min(lunchEnd, insideEnd) - Math.max(lunchStart, insideStart));
    } else if (insideGross === end - start) {
      insideLunch = day.lunch;
    } else if (insideGross !== 0) {
      throw new Error("Indica la hora de inicio del almuerzo para separar el tiempo dentro y fuera del horario.");
    }
  }
  const regular = insideGross - insideLunch;
  return { regular, extra: net - regular };
}
export function plannedMinutes(provider: Provider, month: string): number {
  let total = 0;
  for (let day = 1; day <= daysInMonth(month); day++) {
    const schedule = provider.schedule.find(s => s.day === weekday(dateOf(month, day)));
    if (schedule?.enabled) total += workedMinutes(schedule);
  }
  return total;
}
export function rateFor(provider: Provider, month: string): number {
  if (provider.mode === "hourly") return provider.hourlyRate;
  const minutes = plannedMinutes(provider, month);
  if (!minutes) throw new Error("No hay horas programadas para este mes.");
  return provider.salary * 60 / minutes;
}
export function parametersAt(provider: Provider, date: string): Provider {
  if (!validDate(date)) throw new Error("Fecha no válida.");
  if (!provider.parameterVersions?.length) return provider; // legacy data remain unchanged
  const version = [...provider.parameterVersions]
    .filter(v => v.effectiveFrom <= date)
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0];
  if (!version) throw new Error("No hay parámetros vigentes para esta fecha.");
  return { ...provider, salary: version.salary, mode: version.mode, hourlyRate: version.hourlyRate, schedule: version.schedule };
}
export function inService(provider: Provider, date: string): boolean {
  return (!provider.serviceStart || date >= provider.serviceStart) && (!provider.serviceEnd || date <= provider.serviceEnd);
}
export function payableMinutes(day: WorkDay): number {
  return day.regularMinutes ?? workedMinutes(day);
}
export function dayAmount(day: WorkDay): number {
  return (payableMinutes(day) + (day.extraResolution?.approved ? day.extraResolution.minutes : 0)) * day.rate / 60;
}
export function authorizedExtraAmount(days: WorkDay[]): number {
  return roundMoney(days.reduce((sum, day) => sum + (day.extraResolution?.approved ? day.extraResolution.minutes * day.rate / 60 : 0), 0));
}
/** Uses the same period rounding as the frozen settlement, without rounding rows. */
export function monetaryBreakdown(days: WorkDay[], adjustment = 0) {
  const extra = authorizedExtraAmount(days);
  const base = totals(days).amount;
  const ordinary = roundMoney(base - extra);
  return { ordinary, extra, unpaid: 0, adjustment, total: roundMoney(base + adjustment) };
}
export function extraMinutes(day: WorkDay): number { return workedMinutes(day) - payableMinutes(day); }
export function scheduledMinutes(provider: Provider, date: string): number {
  if (!inService(provider, date)) return 0;
  const schedule = parametersAt(provider, date).schedule.find(s => s.day === weekday(date));
  return schedule?.enabled ? workedMinutes(schedule) : 0;
}
export function attendance(provider: Provider, month: string, days: WorkDay[], from: string, to: string) {
  let expected = 0, pending = 0;
  for (let n = 1; n <= daysInMonth(month); n++) {
    const date = dateOf(month, n);
    if (date < from || date > to) continue;
    const planned = scheduledMinutes(provider, date);
    expected += planned;
    if (planned && !days.some(d => d.date === date)) pending++;
  }
  return { expected, pending, regular: days.reduce((sum, d) => sum + payableMinutes(d), 0),
    extra: days.reduce((sum, d) => sum + extraMinutes(d), 0) };
}
// Until attendance exceptions and additional hours have an approved resolution,
// fail closed rather than turn missing or incomplete records into deductions.
export function unresolvedAttendance(provider: Provider, month: string, days: WorkDay[], from: string, to: string): string[] {
  const issues: string[] = [];
  for (let n = 1; n <= daysInMonth(month); n++) {
    const date = dateOf(month, n);
    if (date < from || date > to) continue;
    const planned = scheduledMinutes(provider, date);
    const day = days.find(d => d.date === date);
    if (planned && !day) issues.push(`${date}: registro pendiente`);
    if (!day) continue;
    if (planned && payableMinutes(day) < planned && !day.resolution) issues.push(`${date}: jornada parcial sin justificar`);
    if (payableMinutes(day) > planned && !day.resolution) issues.push(`${date}: diferencia de horas ordinarias sin justificar`);
    if (extraMinutes(day) > 0 && (!day.extraResolution || day.extraResolution.minutes !== extraMinutes(day))) issues.push(`${date}: horas adicionales sin resolver`);
    if (provider.mode === "monthly" && day.calculationVersion !== "schedule-overlap-v2")
      issues.push(`${date}: regla histórica sin conciliar`);
  }
  return issues;
}
export function closingAmount(provider: Provider, month: string, half: 1 | 2, days: WorkDay[], otherAmount?: number) {
  const bounds = period(month, half);
  const periodDays = days.filter(d => d.date >= bounds.from && d.date <= bounds.to);
  const raw = totals(periodDays).amount;
  const extra = authorizedExtraAmount(periodDays);
  const ordinary = roundMoney(raw - extra);
  if (provider.mode !== "monthly" || otherAmount === undefined) return { amount: raw, adjustment: 0 };
  const complete = Array.from({ length: daysInMonth(month) }, (_, i) => dateOf(month, i + 1))
    .every(date => {
      const planned = scheduledMinutes(provider, date);
      if (!planned) return true;
      const saved = days.find(d => d.date === date);
      return saved && payableMinutes(saved) === planned && Math.abs(saved.rate - rateFor(provider, month)) < 1e-9;
    });
  const remainder = roundMoney(provider.salary - otherAmount);
  // Only compensate cent rounding; never rewrite historical rates or overpayments.
  if (complete && Math.abs(remainder - ordinary) < 0.011)
    return { amount: roundMoney(remainder + extra), adjustment: Math.round((remainder - ordinary) * 100) / 100 };
  return { amount: raw, adjustment: 0 };
}
export function period(month: string, half: 1 | 2): { from: string; to: string } {
  return { from: dateOf(month, half === 1 ? 1 : 16), to: dateOf(month, half === 1 ? 15 : daysInMonth(month)) };
}
export function totals(days: WorkDay[]): { minutes: number; amount: number } {
  const minutes = days.reduce((sum, d) => sum + workedMinutes(d), 0);
  const raw = days.reduce((sum, d) => sum + dayAmount(d), 0);
  return { minutes, amount: roundMoney(raw) };
}
export function duration(minutes: number): string {
  return `${Math.floor(minutes / 60)} h ${minutes % 60 ? `${minutes % 60} min` : ""}`.trim();
}
