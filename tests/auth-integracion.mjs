// No real credentials or network access to Supabase needed: getUser without a
// cookie must reject before consulting the database.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chromium } from "@playwright/test";

const base = "http://127.0.0.1:3103";
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", "3103"], {
  env: {
    ...process.env, VERCEL: "1", HOURS_STORAGE: "local",
    NEXT_PUBLIC_SUPABASE_URL: "https://quincena-test.invalid",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test-publishable-key",
    SUPABASE_SERVICE_ROLE_KEY: "test-server-key",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
let browser;
server.stdout.on("data", chunk => { logs += chunk; });
server.stderr.on("data", chunk => { logs += chunk; });
try {
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(logs || "Server did not start")), 30000);
    server.stdout.on("data", chunk => { if (String(chunk).includes("Ready")) { clearTimeout(timeout); resolve(); } });
    server.on("exit", code => { clearTimeout(timeout); reject(new Error(`Server exited ${code}: ${logs}`)); });
  });
  for (const endpoint of ["/api/session", "/api/data"]) {
    const response = await fetch(base + endpoint);
    assert.equal(response.status, 401, `${endpoint}: local bypass must not work on Vercel`);
  }
  const unauthorized = await fetch(base + "/api/data", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ action: "provider", revision: 0 }),
  });
  assert.equal(unauthorized.status, 401);
  const crossOrigin = await fetch(base + "/api/session", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: "https://untrusted.invalid" },
    body: JSON.stringify({ action: "logout" }),
  });
  assert.equal(crossOrigin.status, 403);
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto(base);
  await page.waitForURL(base + "/login");
  await page.getByRole("heading", { name: "Bienvenido" }).waitFor();
  assert.ok(await page.getByLabel("Correo electrónico").isVisible());
  assert.ok(await page.getByLabel("Contraseña").isVisible());
  assert.equal(await page.getByRole("button", { name: "Nuevo prestador" }).count(), 0);
  console.log("Auth: anonymous reads/writes denied, Vercel local bypass blocked, CSRF origin check and login redirect passed.");
} finally {
  if (browser) await browser.close();
  server.kill();
  if (server.exitCode === null) await once(server, "exit");
}
