// Isolated local data only. Requires npm run build.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { once } from "node:events";
import { chromium } from "@playwright/test";

const root = path.join(process.env.LOCALAPPDATA, "Temp", "opencode");
await mkdir(root, { recursive: true });
const directory = await mkdtemp(path.join(root, "hours-acceptance-"));
const base = "http://127.0.0.1:3104";
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", "3104"], {
  cwd: process.cwd(), env: { ...process.env, HOURS_STORAGE: "local", HOURS_DATA_DIR: directory }, stdio: ["ignore", "pipe", "pipe"],
});
let browser;
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Servidor no disponible")), 30000);
    server.stdout.on("data", data => { if (String(data).includes("Ready")) { clearTimeout(timer); resolve(); } });
    server.on("exit", code => { clearTimeout(timer); reject(new Error(`Servidor terminó: ${code}`)); });
  });
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  page.on("dialog", dialog => dialog.accept("Motivo de prueba"));
  await page.goto(base);
  await page.getByRole("button", { name: "Nuevo prestador" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Nombre completo").fill("Aceptación");
  await form.getByLabel("Inicio del servicio").fill("2026-02-01");
  await form.getByRole("button", { name: "Guardar prestador" }).click();
  await page.getByRole("status").filter({ hasText: "Prestador guardado" }).waitFor();
  await page.getByLabel("Mes del calendario").fill("2026-02");
  for (let n = 1; n <= 28; n++) {
    const date = `2026-02-${String(n).padStart(2, "0")}`;
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    const label = new Date(`${date}T12:00:00Z`).toLocaleDateString("es-EC", {
      day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
    });
    await page.getByRole("button", { name: `${label}, sin registro`, exact: true }).click();
    if (n === 2) {
      await page.getByRole("button", { name: "Feriado", exact: true }).click();
      await page.getByRole("status").filter({ hasText: "Incidencia clasificada" }).waitFor();
      await page.getByRole("button", { name: "Corregir a ausencia" }).click();
      await page.getByRole("status").filter({ hasText: "Clasificación corregida" }).waitFor();
      await page.getByRole("button", { name: "Corregir a feriado" }).click();
      await page.getByRole("status").filter({ hasText: "Clasificación corregida" }).waitFor();
    } else {
      if (n === 3) {
        await page.getByLabel("Hora de salida").fill("19:30");
        await page.getByLabel("Inicio del almuerzo").fill("12:00");
      }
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
  const reviews = {};
  for (const half of [1, 2]) {
    await page.getByRole("button", { name: `${half}ª quincena` }).click();
    await page.getByRole("button", { name: "Cerrar quincena" }).click();
    const review = page.getByRole("dialog");
    for (const label of ["Ordinarios:", "Extraordinarios autorizados:", "Conceptos no remunerados:", "Ajuste:", "Total definitivo:"])
      assert.ok((await review.innerText()).includes(label), `Falta ${label}`);
    reviews[half] = await review.innerText();
    await page.getByRole("button", { name: "Confirmar cierre" }).click();
    await page.getByRole("status").filter({ hasText: "Quincena cerrada" }).waitFor();
  }
  const db = await (await fetch(`${base}/api/data`)).json();
  assert.equal(db.days.find(d => d.date === "2026-02-02").decisionHistory.length, 2);
  assert.equal(db.days.find(d => d.date === "2026-02-03").decisionHistory.length, 2);
  assert.equal(Math.round(db.settlements.reduce((sum, s) => sum + s.amount, 0) * 100), 57750);
  assert.equal(Math.round(db.settlements.reduce((sum, s) => sum + s.ordinaryAmount, 0) * 100), 57000);
  assert.equal(Math.round(db.settlements.reduce((sum, s) => sum + s.extraAmount, 0) * 100), 750);
  for (const half of [1, 2]) {
    const saved = db.settlements.find(s => s.half === half);
    const expected = new Intl.NumberFormat("es-EC", { style: "currency", currency: "USD" }).format(saved.amount);
    const currency = n => new Intl.NumberFormat("es-EC", { style: "currency", currency: "USD" }).format(n);
    const ordinary = Math.round((saved.ordinaryAmount - (saved.adjustment ?? 0)) * 100) / 100;
    assert.ok(reviews[half].includes(`Ordinarios: ${currency(ordinary)}`));
    assert.ok(reviews[half].includes(`Extraordinarios autorizados: ${currency(saved.extraAmount)}`));
    assert.ok(reviews[half].includes(`Total definitivo: ${expected}`));
    await page.getByRole("button", { name: `${half}ª quincena` }).click();
    assert.ok((await page.locator(".stat-accent").first().innerText()).includes(expected), "Pantalla no coincide con el cierre");
    await page.getByRole("button", { name: "Ver liquidación" }).click();
    const receipt = page.getByRole("dialog");
    await receipt.getByText(/Extraordinarios autorizados:/).waitFor();
    assert.ok((await receipt.innerText()).includes(expected), "Comprobante no coincide con el cierre");
    const [download] = await Promise.all([page.waitForEvent("download"), receipt.getByRole("button", { name: "Exportar" }).click()]);
    const stream = await download.createReadStream();
    let csv = "";
    for await (const chunk of stream) csv += chunk.toString();
    const total = csv.split("\r\n").find(row => row.startsWith('"TOTAL"'));
    assert.ok(total?.includes(`"${saved.amount.toFixed(2)}"`), `Exportación no coincide: ${total}`);
    for (const label of ["ORDINARIOS", "EXTRAORDINARIOS AUTORIZADOS", "CONCEPTOS NO REMUNERADOS", "AJUSTE MENSUAL"])
      assert.ok(csv.includes(`"${label}"`), `Falta ${label} en la exportación`);
    assert.ok(csv.split("\r\n").find(row => row.startsWith('"ORDINARIOS"'))?.includes(`"${ordinary.toFixed(2)}"`));
    assert.ok(csv.split("\r\n").find(row => row.startsWith('"EXTRAORDINARIOS AUTORIZADOS"'))?.includes(`"${saved.extraAmount.toFixed(2)}"`));
    if (half === 1) assert.match(csv, /Autorizado/);
    await receipt.getByRole("button", { name: "Cerrar liquidación" }).click();
  }
  console.log("Aceptación por interfaz: $570 ordinarios + $7,50 adicionales = $577,50; comprobante y exportación accesibles.");
} finally {
  if (browser) await browser.close();
  server.kill();
  if (server.exitCode === null) await once(server, "exit");
  await rm(directory, { recursive: true, force: true });
}
