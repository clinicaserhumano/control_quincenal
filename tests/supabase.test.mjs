import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("PostgreSQL: migración, permisos, revisión, cierres protegidos e importación", async () => {
  const pg = new PGlite();
  const admin = "00000000-0000-4000-8000-000000000001";
  const operator = "00000000-0000-4000-8000-000000000002";
  try {
    // Minimal Supabase Auth surface; SQL migration runs unchanged.
    await pg.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as
        $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema public, auth to anon, authenticated, service_role;
      insert into auth.users values ('${admin}'), ('${operator}');
    `);
    await pg.exec(await readFile(new URL("../supabase/migrations/001_hours.sql", import.meta.url), "utf8"));
    await pg.exec(`insert into public.profiles(id, role) values ('${admin}', 'admin'), ('${operator}', 'operator')`);
    const snapshot = async () => (await pg.query("select public.hours_snapshot() as data")).rows[0].data;
    const commit = async (db, actor = admin, action = "day", revision = db.revision) =>
      (await pg.query("select public.hours_commit($1, $2::jsonb, $3::uuid, $4) as data",
        [revision, JSON.stringify(db), actor, action])).rows[0].data;
    const pristine = await snapshot();
    assert.deepEqual(pristine, { version: 1, revision: 0, providers: [], days: [], settlements: [] });
    await pg.exec("set role anon");
    await assert.rejects(snapshot, /permission denied/);
    await assert.rejects(() => commit(pristine), /permission denied/);
    await assert.rejects(() => pg.query("select * from public.providers"), /permission denied/);
    await pg.exec("reset role; set role authenticated");
    await pg.query("select set_config('request.jwt.claim.sub', $1, false)", [operator]);
    assert.equal((await pg.query("select * from public.profiles")).rows.length, 1, "RLS hides other profiles");
    await assert.rejects(() => pg.query("update public.profiles set role = 'admin'"), /permission denied/);
    await assert.rejects(snapshot, /permission denied/);
    await pg.exec("reset role; set role service_role");
    const provider = { id: "person", name: "Prueba", salary: 600, schedule: [] };
    let db = await commit({ ...pristine, providers: [provider] }, admin, "import");
    assert.equal(db.revision, 1);
    assert.deepEqual(db.providers[0], provider, "Import preserves original parameters without recalculation");
    await assert.rejects(() => commit(db, admin, "provider", 0), /Revision conflict/);
    await assert.rejects(() => commit(db, operator, "provider"), /Action denied/);
    await assert.rejects(() => commit({ ...db, providers: [{ ...provider, salary: 900 }] }, operator), /Personnel cannot change/);
    const day = { id: "day", providerId: "person", date: "2026-02-02", start: "09:00", end: "17:30",
      lunch: 30, rate: 3.75, regularMinutes: 480, note: "" };
    db = await commit({ ...db, days: [day] }, operator);
    await assert.rejects(() => commit({ ...db, days: [day, { ...day, id: "duplicate" }] }), /unique constraint/);
    assert.equal((await snapshot()).revision, db.revision, "Failed writes roll back");
    const settlement = { id: "closed", providerId: "person", month: "2026-02", half: 1,
      from: "2026-02-01", to: "2026-02-15", days: [day], amount: 30, paidAt: null };
    db = await commit({ ...db, settlements: [settlement] }, admin, "close");
    await assert.rejects(() => commit({ ...db, days: [{ ...day, end: "18:00" }] }), /Closed attendance/);
    await assert.rejects(() => commit({ ...db, days: [] }, admin, "deleteDay"), /Closed attendance/);
    await assert.rejects(() => commit({ ...db, days: [...db.days, { ...day, id: "late", date: "2026-02-03" }] }), /Closed attendance/);
    await assert.rejects(() => commit({ ...db, settlements: [] }, admin, "close"), /Closed settlement/);
    await assert.rejects(() => commit({ ...db, settlements: [{ ...settlement, amount: 999 }] }, admin, "pay"), /Closed settlement/);
    const paid = { ...settlement, paidAt: "2026-02-16", paidBy: admin };
    db = await commit({ ...db, settlements: [paid] }, admin, "pay");
    await assert.rejects(() => commit({ ...db, settlements: [settlement] }, admin, "pay"), /Closed settlement/);
    await assert.rejects(() => commit(db, admin, "import"), /empty database/);
    assert.equal((await snapshot()).settlements[0].amount, 30);
    assert.equal((await pg.query("select * from public.provider_versions")).rows.length, 1);
    await pg.exec(`reset role; update public.profiles set active = false where id = '${operator}'; set role service_role`);
    await assert.rejects(() => commit(db, operator), /Access denied/);
  } finally { await pg.close(); }
});
