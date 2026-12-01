import { test } from "node:test";
import assert from "node:assert/strict";
import { attendance, closingAmount, dateOf, daysInMonth, extraMinutes, inService, monetaryBreakdown, parametersAt, period, plannedMinutes, rateFor, scheduledMinutes, splitWorkedMinutes, totals, unresolvedAttendance, validDate, weekday, workedMinutes } from "../lib/calculos.ts";
import { defaultSchedule, type Provider, type WorkDay } from "../lib/model.ts";

const provider: Provider = {
  id: "test", name: "Prueba", identification: "", role: "", mode: "monthly",
  salary: 600, hourlyRate: 5, active: true, schedule: defaultSchedule(),
};
function monthEntries(month: string, p = provider): WorkDay[] {
  return Array.from({ length: daysInMonth(month) }, (_, i) => {
    const date = dateOf(month, i + 1);
    const schedule = p.schedule.find(s => s.day === weekday(date));
    return schedule?.enabled ? {
      id: date, providerId: p.id, date, start: schedule.start, end: schedule.end,
      lunch: schedule.lunch, note: "", rate: rateFor(p, month),
    } : null;
  }).filter((day): day is WorkDay => day !== null);
}
test("Meses de 28, 29, 30 y 31 días: calendario y sueldo completo", () => {
  for (const [month, length] of [["2026-02", 28], ["2028-02", 29], ["2026-04", 30], ["2026-07", 31]] as const) {
    assert.equal(daysInMonth(month), length);
    assert.equal(period(month, 2).to, `${month}-${length}`);
    assert.equal(totals(monthEntries(month)).amount, 600);
    assert.equal(totals(monthEntries(month)).minutes, plannedMinutes(provider, month));
  }
});
test("Quincenas no se superponen ni omiten días", () => {
  assert.deepEqual(period("2026-02", 1), { from: "2026-02-01", to: "2026-02-15" });
  assert.deepEqual(period("2026-02", 2), { from: "2026-02-16", to: "2026-02-28" });
  const days = monthEntries("2026-07");
  const one = days.filter(d => d.date <= "2026-07-15"), two = days.filter(d => d.date >= "2026-07-16");
  assert.equal(totals(one).minutes + totals(two).minutes, totals(days).minutes);
});
test("Horario habitual de nueve horas usa el mes real y conserva $600 por mes completo", () => {
  const p = { ...provider, schedule: defaultSchedule().map(s => ({ ...s, end: "18:30" })) };
  const month = "2026-02";
  const days = monthEntries(month, p).map(d => ({ ...d, regularMinutes: 540 }));
  assert.equal(plannedMinutes(p, month), 20 * 540);
  assert.ok(Math.abs(rateFor(p, month) - 600 / 180) < 1e-9);
  assert.deepEqual(splitWorkedMinutes({ start: "09:00", end: "18:30", lunch: 30 }, p.schedule[0]), { regular: 540, extra: 0 });
  assert.deepEqual(splitWorkedMinutes({ start: "09:00", end: "19:30", lunch: 30, lunchStart: "12:00" }, p.schedule[0]), { regular: 540, extra: 60 });
  const first = closingAmount(p, month, 1, days);
  const second = closingAmount(p, month, 2, days, first.amount);
  assert.equal(Math.round((first.amount + second.amount) * 100), 60000);
});
test("Descuenta 30 minutos, acepta cero y cuenta minutos exactos", () => {
  assert.equal(workedMinutes({ start: "09:00", end: "17:30", lunch: 30 }), 480);
  assert.equal(workedMinutes({ start: "09:00", end: "17:00", lunch: 30 }), 450);
  assert.equal(workedMinutes({ start: "09:00", end: "18:30", lunch: 30 }), 540);
  assert.equal(workedMinutes({ start: "09:10", end: "17:00", lunch: 30 }), 440);
  assert.equal(workedMinutes({ start: "09:00", end: "12:00", lunch: 0 }), 180);
});
test("Bloquea cierres con registros pendientes, parciales, extras o reglas antiguas", () => {
  const date = "2026-02-02";
  const day: WorkDay = { id: date, providerId: provider.id, date, start: "09:00", end: "17:30", lunch: 30, note: "", rate: 1, regularMinutes: 480, calculationVersion: "schedule-overlap-v2" };
  const issues = (days: WorkDay[]) => unresolvedAttendance(provider, "2026-02", days, date, date);
  assert.deepEqual(issues([day]), []);
  assert.match(issues([])[0], /pendiente/);
  assert.match(issues([{ ...day, end: "17:00", regularMinutes: 450 }])[0], /parcial/);
  assert.match(issues([{ ...day, end: "18:30" }])[0], /adicionales/);
  assert.match(issues([{ ...day, calculationVersion: undefined }])[0], /histórica/);
});
test("Separa por intersección real y ubica el almuerzo sin compensar retrasos", () => {
  const schedule = { enabled: true, start: "09:00", end: "17:30" };
  const split = (start: string, end: string, lunchStart = "12:00") =>
    splitWorkedMinutes({ start, end, lunch: 30, lunchStart }, schedule);
  assert.deepEqual(split("09:00", "17:30"), { regular: 480, extra: 0 });
  assert.deepEqual(split("09:30", "17:30"), { regular: 450, extra: 0 });
  assert.deepEqual(split("09:00", "17:00"), { regular: 450, extra: 0 });
  assert.deepEqual(split("09:30", "18:00"), { regular: 450, extra: 30 });
  assert.deepEqual(split("09:00", "18:30"), { regular: 480, extra: 60 });
  assert.deepEqual(split("08:30", "17:30"), { regular: 480, extra: 30 });
  assert.deepEqual(split("08:30", "17:30", "08:30"), { regular: 510, extra: 0 });
  assert.throws(() => splitWorkedMinutes({ start: "09:30", end: "18:00", lunch: 30 }, schedule), /inicio del almuerzo/);
  assert.throws(() => split("09:00", "17:30", "17:15"), /dentro de la jornada/);
});
test("Incidencias resueltas y extraordinarios aprobados se calculan sin duplicar minutos", () => {
  const date = "2026-02-02", resolution = { reason: "Prueba", actor: "admin", at: "2026-02-02" };
  const day: WorkDay = { id: date, providerId: provider.id, date, start: "09:00", end: "18:30",
    lunch: 30, rate: 3.75, note: "", regularMinutes: 480, calculationVersion: "schedule-overlap-v2",
    extraResolution: { ...resolution, approved: true, minutes: 60 } };
  assert.deepEqual(unresolvedAttendance(provider, "2026-02", [day], date, date), []);
  assert.equal(totals([day]).amount, 33.75);
  assert.deepEqual(monetaryBreakdown([day], 0.01), { ordinary: 30, extra: 3.75, unpaid: 0, adjustment: 0.01, total: 33.76 });
  assert.equal(totals([{ ...day, extraResolution: { ...day.extraResolution!, approved: false } }]).amount, 30);
  const holiday: WorkDay = { ...day, start: "", end: "", lunch: 0, regularMinutes: 0,
    status: "holiday", resolution, extraResolution: undefined };
  assert.equal(totals([holiday]).amount, 0);
  assert.deepEqual(unresolvedAttendance(provider, "2026-02", [holiday], date, date), []);
  const partial = { ...day, end: "17:00", regularMinutes: 450, status: "partial" as const, resolution, extraResolution: undefined };
  assert.deepEqual(unresolvedAttendance(provider, "2026-02", [partial], date, date), []);
  assert.equal(totals([partial]).amount, 28.13);
});
test("Rechaza horas incompletas, invertidas, almuerzo excesivo o negativo", () => {
  for (const day of [
    { start: "", end: "17:00", lunch: 30 }, { start: "24:00", end: "17:00", lunch: 30 },
    { start: "17:00", end: "09:00", lunch: 30 }, { start: "09:00", end: "09:30", lunch: 30 },
    { start: "09:00", end: "17:00", lunch: -1 },
  ]) assert.throws(() => workedMinutes(day));
});
test("Incluye domingos y tarifa fija como el sistema base", () => {
  const p = { ...provider, mode: "hourly" as const, schedule: defaultSchedule().map(s => ({ ...s, enabled: true })) };
  const days = monthEntries("2026-11", p);
  assert.equal(days.length, 30);
  assert.equal(totals(days.filter(d => weekday(d.date) === 0)).minutes, 5 * 480);
  assert.equal(totals(days).amount, 30 * 8 * 5);
});
test("Fechas reales y tarifa guardada independiente de cambios de sueldo", () => {
  assert.equal(validDate("2026-02-29"), false);
  assert.equal(validDate("2028-02-29"), true);
  assert.equal(validDate("2026-11-31"), false);
  const days = monthEntries("2026-11");
  const before = totals(days).amount;
  rateFor({ ...provider, salary: 1200 }, "2026-11");
  assert.equal(totals(days).amount, before);
});
test("Vigencias históricas y servicio no reducen el denominador mensual", () => {
  const p: Provider = { ...provider, salary: 1200, serviceStart: "2026-02-16", serviceEnd: "2026-03-15",
    parameterVersions: [
      { effectiveFrom: "2026-02-16", salary: 600, mode: "monthly", hourlyRate: 0, schedule: provider.schedule, createdAt: "2026-02-16", createdBy: "admin" },
      { effectiveFrom: "2026-03-01", salary: 1200, mode: "monthly", hourlyRate: 0, schedule: provider.schedule, createdAt: "2026-03-01", createdBy: "admin" },
    ] };
  assert.equal(inService(p, "2026-02-15"), false);
  assert.equal(inService(p, "2026-03-16"), false);
  assert.equal(scheduledMinutes(p, "2026-02-13"), 0);
  assert.equal(rateFor(parametersAt(p, "2026-02-16"), "2026-02"), 3.75);
  assert.equal(rateFor(parametersAt(p, "2026-03-02"), "2026-03"), 1200 / (plannedMinutes(provider, "2026-03") / 60));
  assert.throws(() => parametersAt(p, "2026-02-15"), /parámetros vigentes/);
});
test("Redondea al final, no jornada a jornada", () => {
  const days = monthEntries("2026-07").slice(0, 3).map(d => ({ ...d, start: "09:00", end: "09:01", lunch: 0, rate: 1 }));
  assert.equal(totals(days).amount, 0.05);
});

test("Un mes completo siempre cierra exactamente en $600 entre ambas quincenas", () => {
  // A full Gregorian leap-year cycle, including century boundaries.
  for (let year = 2000; year < 2400; year++) {
    for (let m = 1; m <= 12; m++) {
      const month = `${year}-${String(m).padStart(2, "0")}`;
      const days = monthEntries(month).map(d => ({ ...d, regularMinutes: 480 }));
      const first = closingAmount(provider, month, 1, days);
      const second = closingAmount(provider, month, 2, days, first.amount);
      assert.equal(Math.round((first.amount + second.amount) * 100), 60000, month);
      assert.ok(Math.abs(second.adjustment) <= 0.01);
    }
  }
});
test("Descansos no generan horas ordinarias y adicionales no se liquidan automáticamente", () => {
  assert.equal(scheduledMinutes(provider, "2026-02-01"), 0);
  const base = { id: "extra", providerId: provider.id, start: "09:00", end: "18:30", lunch: 30,
    note: "", rate: rateFor(provider, "2026-02") };
  const weekdayDay = { ...base, date: "2026-02-02", regularMinutes: 480 };
  const sunday = { ...base, id: "sunday", date: "2026-02-01", regularMinutes: 0 };
  assert.equal(extraMinutes(weekdayDay), 60);
  assert.equal(extraMinutes(sunday), 540);
  assert.equal(totals([weekdayDay, sunday]).amount, 30);
});
test("Registro pendiente no equivale a falta confirmada; un mes incompleto no se ajusta al sueldo", () => {
  const days = monthEntries("2026-07").slice(1);
  const control = attendance(provider, "2026-07", days, "2026-07-01", "2026-07-31");
  assert.equal(control.pending, 1);
  const first = closingAmount(provider, "2026-07", 1, days);
  const second = closingAmount(provider, "2026-07", 2, days, first.amount);
  assert.equal(second.adjustment, 0);
  assert.ok(first.amount + second.amount < 600);
});
test("El segundo cierre compensa un centavo sin cambiar las jornadas", () => {
  const p = { ...provider, salary: 600.01 };
  const days = monthEntries("2026-02", p);
  const first = closingAmount(p, "2026-02", 1, days);
  const second = closingAmount(p, "2026-02", 2, days, first.amount);
  assert.equal(Math.round((first.amount + second.amount) * 100), 60001);
  assert.equal(second.adjustment, -0.01);
  assert.equal(days[0].rate, rateFor(p, "2026-02"));
});
