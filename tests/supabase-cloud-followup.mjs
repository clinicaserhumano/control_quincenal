// Follow-up against the already verified, isolated test project only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chromium } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
const e = process.env;
if (!e.TEST_PROJECT_REF || !e.DESTINATION_PROJECT_REF || e.TEST_PROJECT_REF === e.DESTINATION_PROJECT_REF ||
  new URL(e.NEXT_PUBLIC_SUPABASE_URL).hostname !== `${e.TEST_PROJECT_REF}.supabase.co` ||
  e.HOURS_STORAGE !== "supabase") throw new Error("Proyecto no verificado");
const s = createClient(e.NEXT_PUBLIC_SUPABASE_URL, e.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const port = 3112, base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)],
  { cwd: process.cwd(), env: e, stdio: ["ignore", "pipe", "pipe"] });
let browser;
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Servidor no disponible")), 30000);
    server.stdout.on("data", data => { if (String(data).includes("Ready")) { clearTimeout(timer); resolve(); } });
    server.on("exit", code => { clearTimeout(timer); reject(new Error(`Servidor terminó ${code}`)); });
  });
  browser = await chromium.launch({ headless: true });
  const admin = await browser.newContext();
  const login = await admin.request.post(`${base}/api/session`, { headers: { Origin: base },
    data: { action: "login", email: e.ADMIN_EMAIL, password: e.ADMIN_PASSWORD } });
  assert.equal(login.status(), 200);
  let db = await (await admin.request.get(`${base}/api/data`)).json();
  const before = structuredClone(db);
  assert.ok(db.settlements.some(item => item.providerName.startsWith("Aceptación sintética")), "Falta la aceptación previa");
  const post = async (payload, status = 200) => {
    const response = await admin.request.post(`${base}/api/data`, { headers: { Origin: base }, data: { revision: db.revision, ...payload } });
    assert.equal(response.status(), status, `Operación ${payload.action} falló`);
    if (status === 200) db = await response.json();
  };
  const schedule = [1, 2, 3, 4, 5, 6, 0].map(day => ({
    day, enabled: day >= 1 && day <= 5, start: "09:00", end: "17:30", lunch: 30,
  }));
  const syntheticName = `Feriado sintético ${randomUUID().slice(0, 8)}`;
  await post({ action: "provider", provider: { id: "", name: syntheticName, identification: "", role: "",
    salary: 600, hourlyRate: 0, mode: "monthly", active: true, serviceStart: "2026-02-02", serviceEnd: "2026-02-02", schedule } });
  const providerId = db.providers.find(p => p.name === syntheticName).id;
  await post({ action: "resolve", providerId, date: "2026-02-02", kind: "holiday", reason: "Feriado sintético" });
  await post({ action: "resolve", providerId, date: "2026-02-02", kind: "holidayWork", start: "09:00", end: "11:00", lunch: 0, reason: "Incidencia sintética" });
  await post({ action: "close", providerId, month: "2026-02", half: 1 }, 400);
  const day = db.days.find(d => d.providerId === providerId);
  const forged = structuredClone(db);
  forged.days.find(d => d.id === day.id).extraResolution =
    { actor: e.OPERADOR_ID, reason: "Prueba", at: new Date().toISOString(), approved: true, minutes: 120 };
  for (const action of ["authorize", "day"]) {
    const result = await s.rpc("hours_commit", { p_revision: db.revision, p_data: forged, p_actor: e.OPERADOR_ID, p_action: action });
    assert.ok(result.error, `La base debe rechazar ${action} por operador`);
  }
  await post({ action: "resolve", providerId, date: "2026-02-02", kind: "extra", approved: true, reason: "Autorización sintética" });
  await post({ action: "close", providerId, month: "2026-02", half: 1 });
  const closed = db.settlements.find(item => item.providerId === providerId);
  assert.equal(closed.ordinaryAmount, 0);
  assert.equal(closed.extraAmount, 7.5);
  await post({ action: "pay", id: closed.id });
  const paid = structuredClone(db.settlements.find(item => item.id === closed.id));
  await post({ action: "rectify", id: closed.id, difference: -2.5, reason: "Rectificación sintética" });
  assert.deepEqual(db.settlements.find(item => item.id === closed.id), paid);
  assert.equal(db.rectifications.find(item => item.settlementId === closed.id).difference, -2.5);
  await post({ action: "day", providerId, date: "2026-02-02", start: "09:00", end: "11:00", lunch: 0 }, 400);
  const audits = await s.from("attendance_decision_audit").select("action,actor,day_id");
  assert.equal(audits.error, null);
  assert.ok(audits.data.some(row => row.action === "holiday_work" && row.actor === e.ADMIN_ID && row.day_id === day.id));
  assert.ok(audits.data.some(row => row.action === "authorize" && row.actor === e.ADMIN_ID && row.day_id === day.id));
  const history = await s.from("hours_audit").select("action,actor");
  assert.equal(history.error, null);
  assert.ok(history.data.some(row => row.action === "rectify" && row.actor === e.ADMIN_ID));
  const persisted = await s.rpc("hours_snapshot");
  assert.equal(persisted.error, null);
  for (const key of ["providers", "days", "settlements", "rectifications"]) {
    for (const original of before[key] ?? []) {
      assert.deepEqual(persisted.data[key].find(row => row.id === original.id), original,
        `Un registro sintético previo de ${key} cambió`);
    }
  }
  console.log("Feriado excepcional: cierre pendiente, aprobación $7,50, permisos SQL, auditoría, pago protegido y rectificación aprobados.");
} finally {
  if (browser) await browser.close();
  server.kill();
  if (server.exitCode === null) await once(server, "exit");
}
