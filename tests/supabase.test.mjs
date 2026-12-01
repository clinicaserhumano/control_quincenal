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
    await pg.exec(await readFile(new URL("../supabase/migrations/002_calculation_version.sql", import.meta.url), "utf8"));
    await pg.exec(await readFile(new URL("../supabase/migrations/003_attendance_audit.sql", import.meta.url), "utf8"));
    await pg.exec(await readFile(new URL("../supabase/migrations/004_holiday_work.sql", import.meta.url), "utf8"));
    await pg.exec(await readFile(new URL("../supabase/migrations/005_rectifications.sql", import.meta.url), "utf8"));
    await pg.exec(`insert into public.profiles(id, role) values ('${admin}', 'admin'), ('${operator}', 'operator')`);
    const snapshot = async () => (await pg.query("select public.hours_snapshot() as data")).rows[0].data;
    const commit = async (db, actor = admin, action = "day", revision = db.revision) =>
      (await pg.query("select public.hours_commit($1, $2::jsonb, $3::uuid, $4) as data",
        [revision, JSON.stringify(db), actor, action])).rows[0].data;
    const pristine = await snapshot();
    assert.deepEqual(pristine, { version: 1, revision: 0, providers: [], days: [], settlements: [], rectifications: [] });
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
    const day = { id: "day", providerId: "person", date: "2026-02-02", start: "09:00", end: "18:30",
      lunch: 30, rate: 3.75, regularMinutes: 480, note: "" };
    db = await commit({ ...db, days: [day] }, operator);
    const decision = { approved: true, actor: admin, at: "2026-02-03T12:00:00Z", reason: "Autorizado", minutes: 60 };
    const authorized = { ...day, extraResolution: decision };
    await assert.rejects(() => commit({ ...db, days: [authorized] }, operator, "authorize"), /Action denied/);
    await assert.rejects(() => commit({ ...db, days: [authorized] }, operator, "day"), /Administrative decision/);
    await assert.rejects(() => commit({ ...db, days: [{ ...day, extraResolution: { ...decision, minutes: 61 } }] }, admin, "authorize"), /Invalid authorization/);
    db = await commit({ ...db, days: [authorized] }, admin, "authorize");
    assert.equal((await pg.query("select count(*)::int as count from public.attendance_decision_audit where action = 'authorize'")).rows[0].count, 1);
    await assert.rejects(() => pg.query("select public.hours_commit_v1($1, $2::jsonb, $3::uuid, $4)", [db.revision, JSON.stringify(db), admin, "day"]), /permission denied/);
    assert.equal((await pg.query("select calculation_version from public.work_days where id = 'day'")).rows[0].calculation_version, "legacy-unverified");
    await assert.rejects(() => commit({ ...db, days: [authorized, { ...day, id: "duplicate" }] }), /unique constraint/);
    assert.equal((await snapshot()).revision, db.revision, "Failed writes roll back");
    const settlement = { id: "closed", providerId: "person", month: "2026-02", half: 1,
      from: "2026-02-01", to: "2026-02-15", days: [day], amount: 30, paidAt: null };
    db = await commit({ ...db, settlements: [settlement] }, admin, "close");
    await assert.rejects(() => commit({ ...db, days: [{ ...authorized, end: "18:00" }] }), /Closed attendance/);
    await assert.rejects(() => commit({ ...db, days: [] }, admin, "deleteDay"), /Closed attendance|Administrative decision/);
    await assert.rejects(() => commit({ ...db, days: [...db.days, { ...day, id: "late", date: "2026-02-03" }] }), /Closed attendance/);
    await assert.rejects(() => commit({ ...db, settlements: [] }, admin, "close"), /Closed settlement/);
    await assert.rejects(() => commit({ ...db, settlements: [{ ...settlement, amount: 999 }] }, admin, "pay"), /Closed settlement/);
    const paid = { ...settlement, paidAt: "2026-02-16", paidBy: admin };
    db = await commit({ ...db, settlements: [paid] }, admin, "pay");
    const correction = { id: "r1", settlementId: "closed", difference: -2.5, reason: "Corrección",
      createdBy: admin, createdAt: "2026-02-20T12:00:00Z" };
    await assert.rejects(() => commit({ ...db, rectifications: [correction] }, operator, "rectify"), /Action denied/);
    db = await commit({ ...db, rectifications: [correction] }, admin, "rectify");
    assert.deepEqual(db.settlements[0], paid);
    await assert.rejects(() => commit({ ...db, rectifications: [] }, admin, "provider"), /append-only/);
    await assert.rejects(() => commit({ ...db, settlements: [settlement] }, admin, "pay"), /Closed settlement/);
    await assert.rejects(() => commit(db, admin, "import"), /empty database/);
    assert.equal((await snapshot()).settlements[0].amount, 30);
    assert.equal((await pg.query("select * from public.provider_versions")).rows.length, 1);
    await pg.exec(`reset role; update public.profiles set active = false where id = '${operator}'; set role service_role`);
    await assert.rejects(() => commit(db, operator), /Access denied/);
  } finally { await pg.close(); }
});

for (const order of [
  ["001_hours.sql", "002_calculation_version.sql", "003_attendance_audit.sql", "004_holiday_work.sql", "005_rectifications.sql", "006_rectification_guard.sql"],
  ["001_hours.sql", "002_calculation_version.sql", "003_attendance_audit.sql", "005_rectifications.sql", "004_holiday_work.sql", "006_rectification_guard.sql"],
]) test(`PostgreSQL: protección de rectificaciones con orden ${order.map(x => x.slice(0, 3)).join("→")}`, async () => {
  const pg = new PGlite();
  const admin = "00000000-0000-4000-8000-000000000001";
  try {
    await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
      grant usage on schema public, auth to service_role;
      insert into auth.users values ('${admin}');`);
    for (const migration of order) await pg.exec(await readFile(new URL(`../supabase/migrations/${migration}`, import.meta.url), "utf8"));
    await pg.exec(`insert into public.profiles(id, role) values ('${admin}', 'admin'); set role service_role`);
    const commit = async (db, action) => (await pg.query(
      "select public.hours_commit($1, $2::jsonb, $3::uuid, $4) as data",
      [db.revision, JSON.stringify(db), admin, action])).rows[0].data;
    let db = (await pg.query("select public.hours_snapshot() as data")).rows[0].data;
    db = await commit({ ...db, providers: [{ id: "p" }] }, "import");
    const resolution = { actor: admin, reason: "Prueba", at: "2026-02-02T12:00:00Z" };
    const holiday = { id: "h", providerId: "p", date: "2026-02-02", start: "", end: "", lunch: 0,
      regularMinutes: 0, status: "holiday", resolution };
    db = await commit({ ...db, days: [holiday] }, "classify");
    const worked = { ...holiday, status: "holiday-worked", start: "09:00", end: "11:00", holidayWork: resolution };
    await assert.rejects(() => commit({ ...db, days: [worked], rectifications: [{ id: "forged" }] }, "holiday_work"), /Rectifications are append-only/);
    assert.equal((await pg.query("select public.hours_snapshot() as data")).rows[0].data.revision, db.revision);
    db = await commit({ ...db, days: [worked] }, "holiday_work");
    assert.equal(db.days[0].status, "holiday-worked");
    await assert.rejects(() => pg.query("select public.hours_commit_v4($1, $2::jsonb, $3::uuid, $4)", [db.revision, JSON.stringify(db), admin, "day"]), /permission denied/);
  } finally { await pg.close(); }
});

test("PostgreSQL: clasificación administrativa, corrección y auditoría anterior/posterior", async () => {
  const pg = new PGlite();
  const admin = "00000000-0000-4000-8000-000000000001";
  const operator = "00000000-0000-4000-8000-000000000002";
  try {
    await pg.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
      grant usage on schema public, auth to service_role;
      insert into auth.users values ('${admin}'), ('${operator}');
    `);
    for (const migration of ["001_hours.sql", "002_calculation_version.sql", "003_attendance_audit.sql", "004_holiday_work.sql", "005_rectifications.sql"])
      await pg.exec(await readFile(new URL(`../supabase/migrations/${migration}`, import.meta.url), "utf8"));
    await pg.exec(`insert into public.profiles(id, role) values ('${admin}', 'admin'), ('${operator}', 'operator'); set role service_role`);
    const commit = async (db, actor, action) => (await pg.query(
      "select public.hours_commit($1, $2::jsonb, $3::uuid, $4) as data",
      [db.revision, JSON.stringify(db), actor, action])).rows[0].data;
    let db = (await pg.query("select public.hours_snapshot() as data")).rows[0].data;
    db = await commit({ ...db, providers: [{ id: "p" }] }, admin, "import");
    const resolution = { actor: admin, reason: "Feriado", at: "2026-02-02T12:00:00Z" };
    const holiday = { id: "d", providerId: "p", date: "2026-02-02", start: "", end: "", lunch: 0,
      regularMinutes: 0, status: "holiday", resolution };
    await assert.rejects(() => commit({ ...db, days: [holiday] }, operator, "classify"), /Action denied/);
    await assert.rejects(() => commit({ ...db, days: [holiday] }, operator, "day"), /Administrative decision/);
    await assert.rejects(() => commit({ ...db, days: [{ ...holiday, start: "09:00" }] }, admin, "classify"), /Invalid classification/);
    db = await commit({ ...db, days: [holiday] }, admin, "classify");
    const corrected = { ...holiday, status: "absence", resolution: { ...resolution, reason: "Corrección" },
      decisionHistory: [{ kind: "classification", previous: { status: holiday.status, resolution }, ...resolution }] };
    db = await commit({ ...db, days: [corrected] }, admin, "classify");
    const audit = (await pg.query("select previous, following from public.attendance_decision_audit where action = 'classify' order by id")).rows;
    assert.equal(audit.length, 2);
    assert.equal(audit[1].previous.status, "holiday");
    assert.equal(audit[1].following.status, "absence");
    assert.equal(db.days[0].decisionHistory[0].previous.status, "holiday");
    const worked = { id: "e", providerId: "p", date: "2026-02-03", start: "09:00", end: "18:30",
      lunch: 30, regularMinutes: 480, status: "worked" };
    db = await commit({ ...db, days: [...db.days, worked] }, operator, "day");
    const approved = { ...worked, extraResolution: { ...resolution, approved: true, minutes: 60 } };
    db = await commit({ ...db, days: [corrected, approved] }, admin, "authorize");
    const rejected = { ...approved, extraResolution: { ...approved.extraResolution, approved: false, reason: "Corrección" },
      decisionHistory: [{ kind: "extra", previous: approved.extraResolution, ...resolution }] };
    await assert.rejects(() => commit({ ...db, days: [corrected, rejected] }, operator, "authorize"), /Action denied/);
    db = await commit({ ...db, days: [corrected, rejected] }, admin, "authorize");
    const decisions = (await pg.query("select previous, following from public.attendance_decision_audit where action = 'authorize' order by id")).rows;
    assert.equal(decisions.length, 2);
    assert.equal(decisions[1].previous.extraResolution.approved, true);
    assert.equal(decisions[1].following.extraResolution.approved, false);
    const h = { ...holiday, id: "h", date: "2026-02-04" };
    db = await commit({ ...db, days: [...db.days, h] }, admin, "classify");
    const hw = { ...h, status: "holiday-worked", start: "09:00", end: "11:00", lunch: 0,
      holidayWork: { actor: admin, reason: "Incidencia", at: resolution.at } };
    await assert.rejects(() => commit({ ...db, days: [corrected, rejected, hw] }, operator, "holiday_work"), /Action denied/);
    await assert.rejects(() => commit({ ...db, days: [corrected, rejected, hw] }, operator, "day"), /Holiday work requires/);
    db = await commit({ ...db, days: [corrected, rejected, hw] }, admin, "holiday_work");
    const hApproved = { ...hw, extraResolution: { actor: admin, reason: "Aprobado", at: resolution.at, approved: true, minutes: 120 } };
    db = await commit({ ...db, days: [corrected, rejected, hApproved] }, admin, "authorize");
    assert.equal(db.days.find(d => d.id === "h").regularMinutes, 0);
    assert.equal((await pg.query("select count(*)::int as count from public.attendance_decision_audit where action = 'holiday_work'")).rows[0].count, 1);
  } finally { await pg.close(); }
});
