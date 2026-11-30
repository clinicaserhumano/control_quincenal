import { test } from "node:test";
import assert from "node:assert/strict";
import { attendance, closingAmount, dateOf, daysInMonth, extraMinutes, period, plannedMinutes, rateFor, scheduledMinutes, totals, validDate, weekday, workedMinutes } from "../lib/calculos.ts";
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
test("Descuenta 30 minutos, acepta cero y cuenta minutos exactos", () => {
  assert.equal(workedMinutes({ start: "09:00", end: "17:30", lunch: 30 }), 480);
  assert.equal(workedMinutes({ start: "09:10", end: "17:00", lunch: 30 }), 440);
  assert.equal(workedMinutes({ start: "09:00", end: "12:00", lunch: 0 }), 180);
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
