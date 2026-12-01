// Requires npm run build. Uses an isolated temporary database, never project data/.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { once } from "node:events";
import { chromium } from "@playwright/test";

const base = "http://127.0.0.1:3102";
const tempRoot = path.join(process.env.LOCALAPPDATA, "Temp", "opencode");
await mkdir(tempRoot, { recursive: true });
const directory = await mkdtemp(path.join(tempRoot, "quincena-test-"));
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", "3102"], {
  cwd: process.cwd(), env: { ...process.env, HOURS_STORAGE: "local", HOURS_DATA_DIR: directory }, stdio: ["ignore", "pipe", "pipe"],
});
let browser;
let logs = "";
server.stdout.on("data", chunk => { logs += chunk; });
server.stderr.on("data", chunk => { logs += chunk; });
try {
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Server did not start: ${logs}`)), 30000);
    server.stdout.on("data", chunk => { if (String(chunk).includes("Ready")) { clearTimeout(timeout); resolve(); } });
    server.on("exit", code => { clearTimeout(timeout); reject(new Error(`Server exited ${code}: ${logs}`)); });
  });
  let db = await (await fetch(`${base}/api/data`)).json();
  assert.equal(db.providers.length, 0);
  async function post(payload, status = 200) {
    const response = await fetch(`${base}/api/data`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify({ revision: db.revision, ...payload }),
    });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    if (response.ok) db = result;
    else assert.ok(result.error);
    return result;
  }
  const provider = {
    id: "", name: "Prestador de prueba API", identification: "TEST", role: "Pruebas",
    salary: 600, hourlyRate: 5, mode: "hourly", active: true, serviceStart: "2026-02-01",
    schedule: [1, 2, 3, 4, 5, 6, 0].map(day => ({ day, enabled: day >= 1 && day <= 5, start: "09:00", end: "17:30", lunch: 30 })),
  };
  await post({ action: "provider", provider });
  const providerId = db.providers[0].id;
  await post({ action: "provider", provider: { ...db.providers[0], serviceStart: "" } }, 400);
  await post({ action: "provider", provider, revision: -1 }, 400);
  await post({ action: "day", providerId, date: "2026-02-30", start: "09:00", end: "17:30", lunch: 30 }, 400);
  await post({ action: "day", providerId, date: "2026-02-01", start: "09:00", end: "17:30", lunch: 30, note: "Domingo" });
  assert.equal(db.days.length, 1);
  assert.equal(db.days[0].rate, 5);
  await post({ action: "day", providerId, date: "2026-02-01", start: "09:00", end: "18:00", lunch: 30 });
  assert.equal(db.days.length, 1, "Editing must not duplicate attendance");
  await post({ action: "day", providerId, date: "2099-01-01", start: "09:00", end: "17:30", lunch: 30 }, 400);
  await post({ action: "day", providerId, date: "2026-02-02", start: "09:00", end: "17:30", lunch: 5000 }, 400);
  await post({ action: "close", providerId, month: "2026-02", half: 1 }, 400);
  await post({ action: "resolve", providerId, date: "2026-02-01", kind: "extra", approved: true, reason: "Servicio autorizado" });
  for (const n of [2, 3, 4, 5, 6, 9, 10, 11, 12, 13])
    await post({ action: "resolve", providerId, date: `2026-02-${String(n).padStart(2, "0")}`, kind: "absence", reason: "Ausencia confirmada" });
  await post({ action: "close", providerId, month: "2026-02", half: 1 });
  assert.equal(db.settlements[0].amount, 42.5);
  const settlementId = db.settlements[0].id;
  await post({ action: "close", providerId, month: "2026-02", half: 1 }, 400);
  await post({ action: "deleteDay", providerId, date: "2026-02-01" }, 400);
  await post({ action: "day", providerId, date: "2026-02-02", start: "09:00", end: "17:30", lunch: 30 }, 400);
  await post({ action: "pay", id: settlementId });
  assert.ok(db.settlements[0].paidAt);
  await post({ action: "pay", id: settlementId }, 400);
  await post({ action: "provider", provider: { ...db.providers[0], name: "Nombre editado" } });
  assert.equal(db.settlements[0].providerName, provider.name);
  assert.equal(db.settlements[0].amount, 42.5);
  await post({ action: "provider", provider: { ...db.providers[0], hourlyRate: 9 } }, 400);
  await post({ action: "day", providerId, date: "2026-02-16", start: "09:00", end: "17:30", lunch: 30 });
  assert.equal(db.days.at(-1).rate, 5);
  for (const n of [17, 18, 19, 20, 23, 24, 25, 26, 27])
    await post({ action: "resolve", providerId, date: `2026-02-${n}`, kind: "absence", reason: "Ausencia confirmada" });
  await post({ action: "close", providerId, month: "2026-02", half: 2 });
  await post({ action: "provider", provider: { ...db.providers[0], hourlyRate: 9, effectiveFrom: "2026-03-01" } });
  await post({ action: "day", providerId, date: "2026-03-02", start: "09:00", end: "17:30", lunch: 30 });
  assert.equal(db.days.at(-1).rate, 9);
  await post({ action: "deleteDay", providerId, date: "2026-03-02" });
  const denied = await fetch(`${base}/api/data`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: "https://example.com" },
    body: JSON.stringify({ action: "pay", revision: db.revision, id: settlementId }),
  });
  assert.equal(denied.status, 403);
  await post({ action: "provider", provider: { ...provider, mode: "monthly", salary: 600.01, name: "Mensual completo" } });
  const monthlyId = db.providers.at(-1).id;
  await post({ action: "provider", provider: { ...db.providers.at(-1),
    schedule: provider.schedule.map(s => ({ ...s, end: "17:00" })) } }, 400);
  for (let n = 1; n <= 28; n++) {
    const date = `2026-02-${String(n).padStart(2, "0")}`;
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    await post({ action: "day", providerId: monthlyId, date, start: "09:00", end: n === 2 ? "18:30" : "17:30", lunch: 30, lunchStart: "12:00" });
    assert.equal(db.days.at(-1).regularMinutes, 480);
  }
  await post({ action: "day", providerId: monthlyId, date: "2026-02-01", start: "09:00", end: "17:30", lunch: 30 });
  assert.equal(db.days.at(-1).regularMinutes, 0, "Rest-day hours are not automatically liquidated");
  await post({ action: "resolve", providerId: monthlyId, date: "2026-02-01", kind: "extra", approved: false, reason: "No autorizado" });
  await post({ action: "resolve", providerId: monthlyId, date: "2026-02-02", kind: "extra", approved: false, reason: "No autorizado" });
  await post({ action: "close", providerId: monthlyId, month: "2026-02", half: 2 }, 400);
  await post({ action: "close", providerId: monthlyId, month: "2026-02", half: 1 });
  await post({ action: "close", providerId: monthlyId, month: "2026-02", half: 2 });
  const monthlyClosures = db.settlements.filter(s => s.providerId === monthlyId);
  assert.equal(Math.round(monthlyClosures.reduce((sum, s) => sum + s.amount, 0) * 100), 60001);
  assert.equal(monthlyClosures[1].adjustment, -0.01);
  await post({ action: "provider", provider: { ...provider, mode: "monthly", name: "Jornada de nueve horas",
    schedule: provider.schedule.map(s => ({ ...s, end: "18:30" })) } });
  const longId = db.providers.at(-1).id;
  await post({ action: "day", providerId: longId, date: "2026-02-02", start: "09:00", end: "18:30", lunch: 30 });
  assert.equal(db.days.at(-1).regularMinutes, 540);
  assert.ok(Math.abs(db.days.at(-1).rate - 600 / 180) < 1e-9);
  await post({ action: "day", providerId: longId, date: "2026-02-03", start: "09:00", end: "19:30", lunch: 30, lunchStart: "12:00" });
  assert.equal(db.days.at(-1).regularMinutes, 540);
  assert.equal(db.days.at(-1).extraResolution, undefined);
  await post({ action: "provider", provider: { ...provider, mode: "monthly", name: "Feriado excepcional",
    serviceStart: "2026-02-02", serviceEnd: "2026-02-02" } });
  const holidayId = db.providers.at(-1).id;
  await post({ action: "resolve", providerId: holidayId, date: "2026-02-02", kind: "holiday", reason: "Feriado" });
  await post({ action: "resolve", providerId: holidayId, date: "2026-02-02", kind: "holidayWork",
    start: "09:00", end: "11:00", lunch: 0, reason: "Incidencia" });
  await post({ action: "close", providerId: holidayId, month: "2026-02", half: 1 }, 400);
  await post({ action: "resolve", providerId: holidayId, date: "2026-02-02", kind: "extra", approved: true, reason: "Autorizado" });
  await post({ action: "close", providerId: holidayId, month: "2026-02", half: 1 });
  const holidaySettlement = db.settlements.find(s => s.providerId === holidayId);
  assert.equal(holidaySettlement.ordinaryAmount, 0);
  assert.equal(holidaySettlement.extraAmount, 7.5);
  await post({ action: "pay", id: holidaySettlement.id });
  const original = structuredClone(db.settlements.find(s => s.id === holidaySettlement.id));
  await post({ action: "rectify", id: holidaySettlement.id, difference: -2.5, reason: "Corrección de prueba" });
  assert.deepEqual(db.settlements.find(s => s.id === holidaySettlement.id), original);
  assert.equal(db.rectifications[0].difference, -2.5);
  console.log("Monthly API: schedule validation, 9-hour shifts, extra/rest hours, chronological closures and cent adjustment passed.");
  const persisted = JSON.parse(await readFile(path.join(directory, "horas.json"), "utf8"));
  assert.equal(persisted.revision, db.revision);
  const backup = JSON.parse(await readFile(path.join(directory, "horas.json.bak"), "utf8"));
  assert.equal(backup.revision, db.revision - 1);
  console.log("API: persistence, backup, lunch, Sundays, revisions, snapshots, locks and payment passed.");

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } });
  const browserErrors = [];
  page.on("pageerror", error => browserErrors.push(error.message));
  page.on("dialog", dialog => dialog.accept());
  await page.goto(base);
  await page.getByRole("heading", { name: "Cada día cuenta." }).waitFor();
  await page.getByRole("button", { name: "Nuevo prestador" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nombre completo").fill("Prestador calendario");
  await dialog.getByLabel("Inicio del servicio").fill("2026-02-01");
  await dialog.getByLabel("Cargo / servicio").fill("Servicios administrativos");
  await dialog.getByRole("button", { name: "Guardar prestador" }).click();
  await page.getByRole("status").filter({ hasText: "Prestador guardado correctamente." }).waitFor();
  await page.getByLabel("Mes del calendario").fill("2026-02");
  await page.getByRole("button", { name: "1 de febrero de 2026, sin registro", exact: true }).click();
  await page.getByRole("button", { name: "Guardar jornada" }).click();
  await page.getByRole("status").filter({ hasText: "Jornada guardada." }).waitFor();
  await page.getByRole("button", { name: "1 de febrero de 2026, 8 h registradas", exact: true }).waitFor();
  db = await (await fetch(`${base}/api/data`)).json();
  const browserProviderId = db.providers.find(p => p.name === "Prestador calendario").id;
  await post({ action: "resolve", providerId: browserProviderId, date: "2026-02-01", kind: "extra", approved: false, reason: "No autorizado" });
  for (const n of [2, 3, 4, 5, 6, 9, 10, 11, 12, 13])
    await post({ action: "day", providerId: browserProviderId, date: `2026-02-${String(n).padStart(2, "0")}`,
      start: "09:00", end: "17:30", lunch: 30 });
  await page.reload();
  await page.getByLabel("Prestador de servicios").selectOption({ label: "Prestador calendario" });
  await page.getByLabel("Mes del calendario").fill("2026-02");
  await page.getByRole("button", { name: "1 de febrero de 2026, 8 h registradas", exact: true }).click();
  await page.getByRole("button", { name: "Guardar cambios" }).waitFor();
  const artifacts = path.join(process.cwd(), ".test-artifacts");
  await mkdir(artifacts, { recursive: true });
  await page.screenshot({ path: path.join(artifacts, "calendario-escritorio.png"), fullPage: true });
  await page.getByRole("button", { name: "Cerrar quincena" }).click();
  await page.getByRole("button", { name: "Confirmar cierre" }).click();
  await page.getByRole("button", { name: "Ver liquidación" }).waitFor();
  await page.getByRole("button", { name: "Ver liquidación" }).click();
  await page.getByRole("button", { name: "Marcar como pagada" }).click();
  await page.getByRole("dialog").getByText(/Pagada ·/).waitFor();
  await page.getByRole("button", { name: "Cerrar liquidación" }).click();
  await page.getByRole("button", { name: "Liquidaciones", exact: false }).first().click();
  await page.getByRole("heading", { name: "Historial de liquidaciones" }).waitFor();
  await page.getByRole("button", { name: "Prestadores", exact: false }).first().click();
  await page.getByRole("searchbox").fill("Prestador calendario");
  await page.getByRole("button", { name: "Editar ficha" }).click();
  await page.getByLabel("Nombre completo").waitFor();
  await page.getByRole("button", { name: "Cerrar ficha" }).click();
  await page.getByRole("button", { name: "Calendario", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: path.join(artifacts, "calendario-movil.png"), fullPage: true });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "Mobile should not overflow horizontally");
  assert.deepEqual(browserErrors, []);
  console.log("Browser: create provider, Sunday attendance, persistence after reload, close, pay, navigation and mobile layout passed.");
} finally {
  if (browser) await browser.close();
  server.kill();
  if (server.exitCode === null) await once(server, "exit");
  await rm(directory, { recursive: true, force: true });
}
