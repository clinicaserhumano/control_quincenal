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
export function workedMinutes(day: { start: string; end: string; lunch: number }): number {
  const gross = minutesAt(day.end) - minutesAt(day.start);
  if (gross <= 0) throw new Error("La salida debe ser posterior a la entrada (jornada del mismo día).");
  if (!Number.isInteger(day.lunch) || day.lunch < 0 || day.lunch >= gross)
    throw new Error("El almuerzo debe ser menor que la duración de la jornada.");
  return gross - day.lunch;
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
export function payableMinutes(day: WorkDay): number {
  return day.regularMinutes ?? workedMinutes(day);
}
export function dayAmount(day: WorkDay): number { return payableMinutes(day) * day.rate / 60; }
export function extraMinutes(day: WorkDay): number { return workedMinutes(day) - payableMinutes(day); }
export function scheduledMinutes(provider: Provider, date: string): number {
  const schedule = provider.schedule.find(s => s.day === weekday(date));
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
export function closingAmount(provider: Provider, month: string, half: 1 | 2, days: WorkDay[], otherAmount?: number) {
  const bounds = period(month, half);
  const raw = totals(days.filter(d => d.date >= bounds.from && d.date <= bounds.to)).amount;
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
  if (complete && Math.abs(remainder - raw) < 0.011)
    return { amount: remainder, adjustment: Math.round((remainder - raw) * 100) / 100 };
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
