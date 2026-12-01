// Run only in an isolated staging copy; all credentials come from process env.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chromium } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

const e = process.env;
if (!e.TEST_PROJECT_REF || !e.DESTINATION_PROJECT_REF || e.TEST_PROJECT_REF === e.DESTINATION_PROJECT_REF ||
  new URL(e.NEXT_PUBLIC_SUPABASE_URL).hostname !== `${e.TEST_PROJECT_REF}.supabase.co` ||
  e.HOURS_STORAGE !== "supabase") throw new Error("Proyecto de pruebas no verificado");
const supabase = createClient(e.NEXT_PUBLIC_SUPABASE_URL, e.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const before = await supabase.rpc("hours_snapshot");
assert.equal(before.error, null);
const initialRectifications = before.data.rectifications?.length ?? 0;
const syntheticName = `Aceptación sintética ${randomUUID().slice(0, 8)}`;
const port = 3111, base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)],
  { cwd: process.cwd(), env: e, stdio: ["ignore", "pipe", "pipe"] });
let browser;
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Servidor no disponible")), 30000);
    server.stdout.on("data", data => { if (String(data).includes("Ready")) { clearTimeout(timer); resolve(); } });
    server.on("exit", code => { clearTimeout(timer); reject(new Error(`Servidor terminó: ${code}`)); });
  });
  browser = await chromium.launch({ headless: true });
  const anonymous = await browser.newContext();
  assert.equal((await anonymous.request.get(`${base}/api/data`)).status(), 401);
  const inactive = await browser.newContext();
  const inactiveLogin = await inactive.request.post(`${base}/api/session`, { headers: { Origin: base },
    data: { action: "login", email: e.INACTIVO_EMAIL, password: e.INACTIVO_PASSWORD } });
  assert.equal(inactiveLogin.status(), 403);
  assert.equal((await inactive.request.get(`${base}/api/data`)).status(), 401);
  const admin = await browser.newContext({ acceptDownloads: true });
  const page = await admin.newPage();
  page.on("dialog", dialog => dialog.accept("Motivo sintético de prueba"));
  await page.goto(base);
  await page.getByLabel("Correo electrónico").fill(e.ADMIN_EMAIL);
  await page.getByLabel("Contraseña").fill(e.ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Iniciar sesión" }).click();
  await page.getByRole("button", { name: "Nuevo prestador" }).waitFor();
  const op = await browser.newContext();
  const opLogin = await op.request.post(`${base}/api/session`, { headers: { Origin: base },
    data: { action: "login", email: e.OPERADOR_EMAIL, password: e.OPERADOR_PASSWORD } });
  assert.equal(opLogin.status(), 200);
  const opSession = await op.request.get(`${base}/api/session`);
  assert.equal((await opSession.json()).role, "operator");
  for (const action of ["provider", "resolve", "close", "rectify", "pay"]) {
    const r = await op.request.post(`${base}/api/data`, { headers: { Origin: base }, data: { action, revision: 0 } });
    assert.equal(r.status(), 403, `Operador no debe ejecutar ${action}`);
  }
  console.log("Sesiones reales: anónimo e inactivo rechazados; administrador y operador autenticados; permisos administrativos denegados al operador.");
  await page.getByRole("button", { name: "Nuevo prestador" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Nombre completo").fill(syntheticName);
  await form.getByLabel("Inicio del servicio").fill("2026-02-01");
  await form.getByRole("button", { name: "Guardar prestador" }).click();
  await page.getByRole("status").filter({ hasText: "Prestador guardado" }).waitFor();
  let db = await (await admin.request.get(`${base}/api/data`)).json();
  const providerId = db.providers.find(p => p.name === syntheticName)?.id;
  assert.ok(providerId, "No se creó la ficha sintética");
  // A real operator can register attendance. Two writes from the same revision conflict.
  const operatorDay = { action: "day", providerId, date: "2026-02-04", start: "09:00", end: "17:30", lunch: 30, note: "", revision: db.revision };
  assert.equal((await op.request.post(`${base}/api/data`, { headers: { Origin: base }, data: operatorDay })).status(), 200);
  db = await (await admin.request.get(`${base}/api/data`)).json();
  const competing = { ...operatorDay, revision: db.revision };
  const responses = await Promise.all([1, 2].map(() => op.request.post(`${base}/api/data`, { headers: { Origin: base }, data: competing })));
  assert.deepEqual(responses.map(r => r.status()).sort(), [200, 400]);
  await page.reload();
  await page.getByLabel("Prestador de servicios").selectOption({ label: syntheticName });
  await page.getByLabel("Mes del calendario").fill("2026-02");
  for (let n = 1; n <= 28; n++) {
    const date = `2026-02-${String(n).padStart(2, "0")}`, weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    if (weekday === 0 || weekday === 6 || n === 4) continue;
    const label = new Date(`${date}T12:00:00Z`).toLocaleDateString("es-EC", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
    await page.getByRole("button", { name: `${label}, sin registro`, exact: true }).click();
    if (n === 2) {
      await page.getByRole("button", { name: "Feriado", exact: true }).click();
      await page.getByRole("status").filter({ hasText: "Incidencia clasificada" }).waitFor();
      await page.getByRole("button", { name: "Corregir a ausencia" }).click();
      await page.getByRole("status").filter({ hasText: "Clasificación corregida" }).waitFor();
      await page.getByRole("button", { name: "Corregir a feriado" }).click();
      await page.getByRole("status").filter({ hasText: "Clasificación corregida" }).waitFor();
    } else {
      if (n === 3) { await page.getByLabel("Hora de salida").fill("19:30"); await page.getByLabel("Inicio del almuerzo").fill("12:00"); }
      await page.getByRole("button", { name: "Guardar jornada" }).click();
      await page.getByRole("status").filter({ hasText: "Jornada guardada" }).waitFor();
      if (n === 3) {
        await page.getByRole("button", { name: "Autorizar adicional", exact: true }).click();
        await page.getByRole("status").filter({ hasText: "Tiempo adicional resuelto" }).waitFor();
        await page.getByRole("button", { name: "No autorizar adicional" }).click();
        await page.getByRole("status").filter({ hasText: "Tiempo adicional resuelto" }).waitFor();
        await page.getByRole("button", { name: "Autorizar adicional", exact: true }).click();
        await page.getByRole("status").filter({ hasText: "Tiempo adicional resuelto" }).waitFor();
      }
    }
  }
  for (const half of [1, 2]) {
    await page.getByRole("button", { name: `${half}ª quincena` }).click();
    await page.getByRole("button", { name: "Cerrar quincena" }).click();
    await page.getByRole("button", { name: "Confirmar cierre" }).click();
    await page.getByRole("status").filter({ hasText: "Quincena cerrada" }).waitFor();
  }
  db = await (await admin.request.get(`${base}/api/data`)).json();
  const settlements = db.settlements.filter(s => s.providerId === providerId);
  assert.equal(settlements.length, 2);
  assert.equal(Math.round(settlements.reduce((a, s) => a + s.amount, 0) * 100), 57750);
  assert.equal(Math.round(settlements.reduce((a, s) => a + s.extraAmount, 0) * 100), 750);
  for (const half of [1, 2]) {
    const settlement = settlements.find(s => s.half === half);
    await page.getByRole("button", { name: `${half}ª quincena` }).click();
    await page.getByRole("button", { name: "Ver liquidación" }).click();
    const receipt = page.getByRole("dialog");
    const amount = new Intl.NumberFormat("es-EC", { style: "currency", currency: "USD" }).format(settlement.amount);
    assert.ok((await receipt.innerText()).includes(amount));
    const [download] = await Promise.all([page.waitForEvent("download"), receipt.getByRole("button", { name: "Exportar" }).click()]);
    let csv = ""; for await (const chunk of await download.createReadStream()) csv += chunk.toString();
    assert.ok(csv.split("\r\n").find(row => row.startsWith('"TOTAL"'))?.includes(`"${settlement.amount.toFixed(2)}"`));
    await receipt.getByRole("button", { name: "Cerrar liquidación" }).click();
  }
  const protectedWrite = await op.request.post(`${base}/api/data`, { headers: { Origin: base }, data: { ...operatorDay, revision: db.revision } });
  assert.equal(protectedWrite.status(), 400);
  const original = structuredClone(settlements[0]);
  const rectify = await admin.request.post(`${base}/api/data`, { headers: { Origin: base },
    data: { action: "rectify", id: original.id, difference: 2.5, reason: "Rectificación sintética", revision: db.revision } });
  assert.equal(rectify.status(), 200);
  db = await rectify.json();
  assert.deepEqual(db.settlements.find(s => s.id === original.id), original);
  assert.equal(db.rectifications.at(-1).difference, 2.5);
  const audit = await supabase.from("attendance_decision_audit").select("action");
  assert.equal(audit.error, null);
  for (const action of ["day", "classify", "authorize"]) assert.ok(audit.data.some(row => row.action === action));
  const persisted = await supabase.rpc("hours_snapshot");
  assert.equal(persisted.error, null);
  assert.equal(persisted.data.revision, db.revision);
  assert.equal(persisted.data.rectifications.length, initialRectifications + 1);
  for (const key of ["providers", "days", "settlements", "rectifications"]) {
    for (const original of before.data[key] ?? []) {
      assert.deepEqual(persisted.data[key].find(row => row.id === original.id), original,
        `Un registro sintético previo de ${key} cambió`);
    }
  }
  console.log("Aceptación $577,50: interfaz, cierres, comprobantes, CSV, Supabase, auditoría, concurrencia y rectificación aprobados.");
} finally {
  if (browser) await browser.close();
  server.kill();
  if (server.exitCode === null) await once(server, "exit");
}
