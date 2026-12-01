"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import type { Session } from "@/lib/auth";
import type { Database, Provider, Settlement, WorkDay } from "@/lib/model";
import { defaultSchedule, WEEKDAYS } from "@/lib/model";
import { attendance, closingAmount, dateOf, dayAmount, daysInMonth, duration, extraMinutes, monetaryBreakdown, money, parametersAt, payableMinutes, period, plannedMinutes, rateFor, splitWorkedMinutes, todayISO, totals, unresolvedAttendance, weekday, workedMinutes } from "@/lib/calculos";

type Tab = "calendar" | "providers" | "history";
type IconName = "calendar" | "people" | "receipt" | "clock" | "check" | "plus" | "arrow" | "download";
function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  const paths: Record<IconName, React.ReactNode> = {
    calendar: <><rect x="3" y="5" width="18" height="16" rx="3" /><path d="M7 3v4m10-4v4M3 11h18m-13 4h2m4 0h2m-8 3h2" /></>,
    people: <><circle cx="9" cy="8" r="3" /><path d="M3 21v-3a6 6 0 0 1 12 0v3m2-16a3 3 0 0 1 0 6m2 10v-3a6 6 0 0 0-2-4" /></>,
    receipt: <><path d="M5 3h14v19l-3-2-4 2-4-2-3 2V3Zm4 5h6m-6 4h6m-6 4h3" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    check: <path d="m5 12 4 4L19 6" />,
    plus: <path d="M12 5v14M5 12h14" />,
    arrow: <path d="m9 5 7 7-7 7" />,
    download: <><path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4" /></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}
function blankProvider(): Provider {
  return { id: "", name: "", identification: "", role: "", salary: 600, mode: "monthly", hourlyRate: 0, active: true, schedule: defaultSchedule() };
}
function niceDate(date: string) { return new Date(`${date}T12:00:00Z`).toLocaleDateString("es-EC", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }); }
function statusLabel(day: WorkDay) {
  return ({ worked: "Jornada trabajada", partial: "Jornada parcial justificada", leave: "Permiso no remunerado",
    absence: "Ausencia confirmada", holiday: "Feriado no remunerado", "holiday-worked": "Trabajo excepcional en feriado" } as const)[day.status ?? "worked"];
}
function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a"); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function Page() {
  const router = useRouter();
  const [db, setDb] = useState<Database | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [tab, setTab] = useState<Tab>("calendar");
  const [providerId, setProviderId] = useState("");
  const [month, setMonth] = useState("");
  const [half, setHalf] = useState<1 | 2>(1);
  const [date, setDate] = useState("");
  const [entry, setEntry] = useState({ start: "09:00", end: "17:30", lunch: 30, lunchStart: "", note: "" });
  const [editing, setEditing] = useState<Provider | null>(null);
  const [detail, setDetail] = useState<Settlement | null>(null);
  const [review, setReview] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const today = todayISO();
    fetch("/api/session", { cache: "no-store" }).then(async response => {
      const sessionData = await response.json();
      if (response.status === 401) { router.replace("/login"); return null; }
      if (!response.ok) throw new Error(sessionData.error);
      setSession(sessionData);
      return fetch("/api/data", { cache: "no-store" });
    }).then(async response => {
      if (!response) return;
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setMonth(today.slice(0, 7)); setHalf(Number(today.slice(8)) <= 15 ? 1 : 2); setDate(today);
      setDb(data); setProviderId(data.providers[0]?.id ?? "");
      const saved = data.days.find((d: WorkDay) => d.providerId === data.providers[0]?.id && d.date === today);
      const scheduled = data.providers[0]?.schedule.find((s: Provider["schedule"][number]) => s.day === weekday(today));
      if (saved) setEntry({ start: saved.start, end: saved.end, lunch: saved.lunch, lunchStart: saved.lunchStart ?? "", note: saved.note });
      else if (scheduled) setEntry({ start: scheduled.start, end: scheduled.end, lunch: scheduled.lunch, lunchStart: "", note: "" });
    }).catch(e => setError(e.message));
  }, [router]);

  const provider = db?.providers.find(p => p.id === providerId);
  const bounds = month ? period(month, half) : { from: "", to: "" };
  const monthDays = db?.days.filter(d => d.providerId === providerId && d.date.startsWith(month)) ?? [];
  const selectedDays = monthDays.filter(d => d.date >= bounds.from && d.date <= bounds.to).sort((a, b) => a.date.localeCompare(b.date));
  const summary = totals(selectedDays);
  const isAdmin = session?.role === "admin";
  const control = provider?.parameterVersions?.length && month ? attendance(provider, month, selectedDays, bounds.from, bounds.to) : null;
  const otherClosed = db?.settlements.find(s => s.providerId === providerId && s.month === month && s.half !== half);
  const closing = provider?.parameterVersions?.length ? closingAmount(provider, month, half, monthDays, otherClosed?.ordinaryAmount ?? otherClosed?.amount) : { amount: summary.amount, adjustment: 0 };
  const issues = provider?.parameterVersions?.length && month ? unresolvedAttendance(provider, month, selectedDays, bounds.from, bounds.to) : ["Parámetros sin conciliar."];
  const closed = db?.settlements.find(s => s.providerId === providerId && s.month === month && s.half === half);
  const dayClosed = db?.settlements.some(s => s.providerId === providerId && date >= s.from && date <= s.to);
  const savedDay = monthDays.find(d => d.date === date);
  let dateParameters = provider;
  if (provider && date) try {
    dateParameters = provider.parameterVersions?.length ? parametersAt(provider, date) : undefined;
  } catch { dateParameters = undefined; }
  let rate = 0, planned = 0, draftMinutes = 0, draftRegular: number | null = null;
  if (dateParameters && month) {
    try { rate = rateFor(dateParameters, month); planned = plannedMinutes(dateParameters, month); } catch { /* Display zero for inactive schedules. */ }
  }
  try { draftMinutes = workedMinutes(entry); } catch { /* Form validation is also enforced on the server. */ }
  if (dateParameters) try {
    draftRegular = splitWorkedMinutes(entry, dateParameters.schedule.find(s => s.day === weekday(date))).regular;
  } catch { /* Request lunch placement rather than guessing. */ }

  function selectDate(next: string, nextProvider = provider) {
    const saved = db?.days.find(d => d.providerId === nextProvider?.id && d.date === next);
    let parameters = nextProvider;
    if (nextProvider) try { parameters = parametersAt(nextProvider, next); } catch { parameters = undefined; }
    const scheduled = parameters?.schedule.find(s => s.day === weekday(next));
    setDate(next);
    setEntry(saved ? { start: saved.start, end: saved.end, lunch: saved.lunch, lunchStart: saved.lunchStart ?? "", note: saved.note } :
      { start: scheduled?.start || "09:00", end: scheduled?.end || "17:30", lunch: scheduled?.lunch ?? 30, lunchStart: "", note: "" });
    setError(""); setNotice("");
  }
  function changeProvider(id: string) {
    setProviderId(id); selectDate(date, db?.providers.find(p => p.id === id));
  }
  function changeMonth(value: string) {
    if (!value || Number(value.slice(0, 4)) < 1900 || Number(value.slice(0, 4)) > 9999) return;
    setMonth(value); selectDate(dateOf(value, half === 1 ? 1 : 16));
  }
  function moveMonth(delta: number) {
    const d = new Date(`${month}-01T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + delta);
    changeMonth(d.toISOString().slice(0, 7));
  }
  async function mutate(payload: Record<string, unknown>, message: string): Promise<Database | null> {
    if (!db || busy) return null;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/data", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, revision: db.revision }) });
      const result = await response.json();
      if (response.status === 401) { router.replace("/login"); return null; }
      if (!response.ok) throw new Error(result.error);
      setDb(result); setNotice(message); return result;
    } catch (e) { setError(e instanceof Error ? e.message : "No se pudo guardar."); return null; }
    finally { setBusy(false); }
  }
  async function saveProvider(e: React.FormEvent) {
    e.preventDefault();
    const result = await mutate({ action: "provider", provider: editing }, "Prestador guardado correctamente.");
    if (result) {
      const id = editing?.id || result.providers.at(-1)!.id;
      setProviderId(id); setEditing(null);
      const next = result.providers.find(p => p.id === id);
      const scheduled = next?.schedule.find(s => s.day === weekday(date));
      if (scheduled) setEntry({ start: scheduled.start, end: scheduled.end, lunch: scheduled.lunch, lunchStart: "", note: "" });
    }
  }
  function exportCsv(days: WorkDay[], name: string, adjustment = 0) {
    const quote = (value: string | number) => `"${String(value).replace(/^[=+@-]/, "'$&").replaceAll('"', '""')}"`;
    const breakdown = monetaryBreakdown(days, adjustment);
    const rows = [["Fecha", "Entrada", "Salida", "Almuerzo (min)", "Horas netas", "Tarifa USD/h", "Valor total USD", "Observación", "Horas ordinarias", "Horas adicionales", "Decisión adicional", "Estado"],
      ...days.map(d => [d.date, d.start, d.end, d.lunch, (workedMinutes(d) / 60).toFixed(4), d.rate.toFixed(6), dayAmount(d).toFixed(2), d.note, (payableMinutes(d) / 60).toFixed(4), (extraMinutes(d) / 60).toFixed(4), d.extraResolution ? (d.extraResolution.approved ? "Autorizado" : "No autorizado") : "Pendiente", d.status ?? "Histórico"]),
      ["ORDINARIOS", "", "", "", "", "", breakdown.ordinary.toFixed(2)],
      ["EXTRAORDINARIOS AUTORIZADOS", "", "", "", "", "", breakdown.extra.toFixed(2)],
      ["CONCEPTOS NO REMUNERADOS", "", "", "", "", "", breakdown.unpaid.toFixed(2)],
      ["AJUSTE MENSUAL", "", "", "", "", "", breakdown.adjustment.toFixed(2), "Compensación de centavos entre quincenas"],
      ["TOTAL", "", "", "", (totals(days).minutes / 60).toFixed(4), "", breakdown.total.toFixed(2), "Total calculado antes del redondeo por fila"]];
    download(`${name}.csv`, "\uFEFF" + rows.map(row => row.map(quote).join(";")).join("\r\n"), "text/csv;charset=utf-8");
  }

  return <div className="app-shell">
    <aside className="sidebar no-print">
      <div className="brand"><Image src="/logo-color.png" alt="Ser Humano · Salud Integral" width={190} height={80} priority /><span>HORAS Y QUINCENAS</span></div>
      <div className="workspace-label">ESPACIO DE TRABAJO</div>
      <nav aria-label="Principal">
        {([["calendar", "calendar", "Calendario"], ["providers", "people", "Prestadores"], ["history", "receipt", "Liquidaciones"]] as const).map(([key, icon, label]) =>
          <button key={key} className={tab === key ? "nav-item active" : "nav-item"} onClick={() => { setTab(key); setError(""); setNotice(""); }}><Icon name={icon} />{label}{key === "history" && <span className="nav-count">{db?.settlements.length ?? 0}</span>}</button>)}
      </nav>
      <div className="sidebar-note"><span className="live-dot" /> {session?.storage === "supabase" ? "Supabase · Datos en la nube" : "Modo local explícito"}<strong>Tus horas, en orden.</strong><p>Registra cada jornada.<br />Cierra cada quincena.</p>{isAdmin && <button className="backup-button" disabled={!db} onClick={() => download(`respaldo-horas-${todayISO()}.json`, JSON.stringify(db, null, 2), "application/json")}><Icon name="download" size={16} /> Descargar respaldo</button>}</div>
      <div className="sidebar-footer">CONTROL DE SERVICIOS · v1.0</div>
    </aside>

    <div className="main">
      <header className="topbar no-print"><span>Gestión de servicios <span className="slash">/</span> <strong>{tab === "calendar" ? "Calendario de horas" : tab === "providers" ? "Prestadores" : "Liquidaciones"}</strong></span><div className="session-tools"><span className="local-badge">{session ? `${isAdmin ? "Administrador" : "Operador"} · ${session.email}` : "Verificando acceso…"}</span>{session?.storage === "supabase" && <button className="button" onClick={async () => {
        try {
          const response = await fetch("/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "logout" }) });
          if (!response.ok) throw new Error("No se pudo cerrar la sesión.");
          router.replace("/login");
        } catch (e) { setError(e instanceof Error ? e.message : "No se pudo cerrar la sesión."); }
      }}>Salir</button>}</div></header>
      <main className="content">
        <div className="page-heading no-print"><div><div className="eyebrow">MENOS CÁLCULOS, MÁS CLARIDAD</div><h1>{tab === "calendar" ? "Cada día cuenta." : tab === "providers" ? "Tu equipo, organizado." : "Quincenas en orden."}</h1><p>{tab === "calendar" ? "Registra las horas trabajadas y conoce el valor de cada quincena." : tab === "providers" ? "Administra los datos, el sueldo y el horario de cada prestador." : "Consulta los cierres y lleva el control de lo pendiente por pagar."}</p></div>{isAdmin && <button className="button primary" onClick={() => { setEditing(blankProvider()); setError(""); }} disabled={!db}><Icon name="plus" size={18} /> Nuevo prestador</button>}</div>

        {error && <div className="alert error no-print" role="alert">{error}<button onClick={() => setError("")} aria-label="Cerrar error">×</button></div>}
        {notice && <div className="alert success no-print" role="status"><Icon name="check" size={17} />{notice}<button onClick={() => setNotice("")} aria-label="Cerrar aviso">×</button></div>}
        {!db ? <div className="empty"><Icon name="clock" size={35} /><h2>{error ? "No se pudieron cargar los datos" : "Cargando tu espacio…"}</h2>{error && <button className="button" onClick={() => location.reload()}>Volver a intentar</button>}</div> :
        <>
          {tab === "calendar" && <div className="no-print">
            <section className="filters"><label className="provider-select"><span>PRESTADOR DE SERVICIOS</span><select value={providerId} onChange={e => changeProvider(e.target.value)} aria-label="Prestador de servicios"><option value="" disabled>Selecciona un prestador</option>{db.providers.map(p => <option key={p.id} value={p.id}>{p.name}{!p.active ? " · Inactivo" : ""}</option>)}</select></label><div className="filter-divider" /><div className="month-picker"><button aria-label="Mes anterior" onClick={() => moveMonth(-1)}>‹</button><input type="month" value={month} min="1900-01" max="9999-12" onChange={e => changeMonth(e.target.value)} aria-label="Mes del calendario" /><button aria-label="Mes siguiente" onClick={() => moveMonth(1)}>›</button></div><div className="half-switch">{([1, 2] as const).map(h => <button className={half === h ? "selected" : ""} key={h} onClick={() => { setHalf(h); selectDate(dateOf(month, h === 1 ? 1 : 16)); }}>{h === 1 ? "1ª quincena" : "2ª quincena"}</button>)}</div></section>
            {!provider ? <div className="empty"><div className="empty-icon"><Icon name="people" size={32} /></div><h2>Todo comienza con una persona</h2><p>{isAdmin ? "Registra a tu primer prestador, define su horario y empieza a contar." : "Solicita al administrador que registre al personal."}</p>{isAdmin && <button className="button primary" onClick={() => setEditing(blankProvider())}><Icon name="plus" size={17} /> Registrar prestador</button>}</div> :
            <>
              <div className="stats">
                <Stat label="DÍAS REGISTRADOS" value={String(selectedDays.length).padStart(2, "0")} note={`Del ${half === 1 ? "1 al 15" : `16 al ${daysInMonth(month)}`}`} icon="calendar" />
                <Stat label="HORAS TRABAJADAS" value={duration(summary.minutes)} note="Tiempo neto · almuerzo descontado" icon="clock" />
                <Stat label="VALOR POR HORA" value={dateParameters ? money(rate) : "Sin vigencia"} note={dateParameters?.mode === "monthly" ? `Sueldo ${money(dateParameters.salary)} ÷ ${(planned / 60).toFixed(2)} h del mes` : dateParameters ? "Tarifa fija configurada" : "No hay parámetros para la fecha"} icon="receipt" />
                <Stat label={closed ? "QUINCENA CERRADA" : "TOTAL DE LA QUINCENA"} value={money(closed?.amount ?? closing.amount)} note={closed ? closed.paidAt ? `Pagada el ${niceDate(closed.paidAt)}` : "Pendiente de pago" : "Horas ordinarias · ajuste final incluido"} icon="check" accent />
              </div>
              {control && <section className="attendance-strip">
                <div><span>Esperadas en la quincena</span><strong>{duration(control.expected)}</strong></div>
                <div><span>Ordinarias registradas</span><strong>{duration(control.regular)}</strong></div>
                <div><span>Jornadas sin registrar</span><strong>{control.pending}</strong></div>
                <div><span>Tiempo adicional registrado</span><strong>{duration(control.extra)}</strong></div>
                <p>{provider.mode === "monthly" ? `La tarifa se calcula con el horario vigente y las horas programadas del mes completo. Las horas fuera del horario requieren resolución administrativa.` : "Tarifa fija: las horas registradas se pagan según el valor configurado."}</p>
              </section>}
              <div className="calendar-layout">
                <section className="panel calendar-panel">
                  <div className="panel-heading"><div><h2 className="capitalize">{new Date(`${month}-01T12:00:00Z`).toLocaleDateString("es-EC", { month: "long", year: "numeric", timeZone: "UTC" })}</h2><p>Selecciona un día para registrar su jornada.</p></div><span className={`badge ${closed ? "neutral" : "green"}`}>{closed ? "Quincena cerrada" : "Quincena abierta"}</span></div>
                  <div className="calendar-scroll"><div className="calendar-grid">
                    {[1, 2, 3, 4, 5, 6, 0].map(d => <div className="weekday" key={d}>{WEEKDAYS[d].slice(0, 3)}</div>)}
                    {Array.from({ length: (weekday(`${month}-01`) + 6) % 7 }, (_, i) => <div key={`pad${i}`} className="calendar-pad" />)}
                    {Array.from({ length: daysInMonth(month) }, (_, i) => {
                      const day = i + 1, iso = dateOf(month, day);
                      const saved = monthDays.find(d => d.date === iso);
                      const inside = iso >= bounds.from && iso <= bounds.to;
                      const scheduled = provider.schedule.find(s => s.day === weekday(iso))?.enabled;
                      return <button key={iso} aria-label={`${niceDate(iso)}${saved ? `, ${duration(workedMinutes(saved))} registradas` : ", sin registro"}`} aria-pressed={date === iso} className={`calendar-day ${inside ? "" : "outside"} ${saved ? "worked" : ""} ${date === iso ? "chosen" : ""} ${iso === todayISO() ? "today" : ""}`} onClick={() => { setHalf(day <= 15 ? 1 : 2); selectDate(iso); }}>
                        <div className="day-top"><span>{day}</span>{saved && <span className="day-check"><Icon name="check" size={11} /></span>}</div>
                        {saved ? <><strong>{duration(workedMinutes(saved))}</strong><small>{statusLabel(saved)}</small></> : <span className="day-empty">{scheduled ? "Sin registro" : "Descanso"}</span>}
                      </button>;
                    })}
                  </div></div>
                  <div className="calendar-legend"><span><i className="legend-dot registered" /> Día trabajado</span><span><i className="legend-dot selected-dot" /> Día seleccionado</span><span><i className="legend-dot unregistered" /> Sin registro</span></div>
                  <div className="calendar-footnote"><Icon name="clock" size={16} /><span>Registra la asistencia real. Un día sin registro está pendiente; no se confirma como falta automáticamente.</span></div>
                </section>

                <section className="panel day-panel">
                  <div className="day-panel-heading"><div className="eyebrow">{savedDay ? "JORNADA REGISTRADA" : "REGISTRO DE JORNADA"}</div><h2>{niceDate(date)}</h2><p>{WEEKDAYS[weekday(date)]} · {provider.name}</p></div>
                  {savedDay && <p className="hint">{statusLabel(savedDay)}{savedDay.extraResolution ? ` · Adicional ${savedDay.extraResolution.approved ? "autorizado" : "no autorizado"}` : ""}</p>}
                  <form onSubmit={async e => { e.preventDefault(); await mutate({ action: "day", providerId, date, ...entry }, "Jornada guardada. El total de la quincena está actualizado."); }}>
                      <fieldset disabled={busy || dayClosed || !provider.active || date > todayISO() || !!(savedDay && ["leave", "absence", "holiday"].includes(savedDay.status ?? ""))}>
                      <div className="time-fields"><label>Hora de entrada<input type="time" required value={entry.start} onChange={e => setEntry({ ...entry, start: e.target.value })} /></label><label>Hora de salida<input type="time" required value={entry.end} onChange={e => setEntry({ ...entry, end: e.target.value })} /></label></div>
                      <label>Almuerzo <span className="label-muted">(no remunerado)</span><div className="input-unit"><input type="number" min={0} max={1439} step={1} required value={entry.lunch} onChange={e => setEntry({ ...entry, lunch: Number(e.target.value) })} /><span>minutos</span></div></label>
                      <label>Inicio del almuerzo <span className="label-muted">(necesario para separar tiempo dentro y fuera del horario)</span><input type="time" value={entry.lunchStart} onChange={e => setEntry({ ...entry, lunchStart: e.target.value })} /></label>
                      <label>Observación <span className="label-muted">(opcional)</span><textarea value={entry.note} maxLength={1000} placeholder="Detalles de la jornada, permisos…" onChange={e => setEntry({ ...entry, note: e.target.value })} rows={3} /></label>
                      <div className="day-preview"><div><span>Tiempo neto</span><strong>{duration(draftMinutes)}</strong></div><div><span>Valor ordinario del día</span><strong>{draftRegular === null ? "Indica inicio del almuerzo" : money(draftRegular * (savedDay?.rate ?? rate) / 60)}</strong></div></div>
                      {provider.mode === "monthly" && draftRegular !== null && draftMinutes > draftRegular && <p className="hint">Hay tiempo fuera del horario. Se guardará separado, sin pago automático ni recargos.</p>}
                      <button type="submit" className="button primary full"><Icon name="check" size={18} />{busy ? "Guardando…" : savedDay ? "Guardar cambios" : "Guardar jornada"}</button>
                    </fieldset>
                    {dayClosed ? <p className="hint">Esta quincena está cerrada. El registro está protegido.</p> : !provider.active ? <p className="hint">Prestador inactivo. Actívalo desde su ficha.</p> : date > todayISO() ? <p className="hint">Puedes registrar esta jornada cuando llegue su fecha.</p> : <p className="hint center">{session?.storage === "supabase" ? "Guardado seguro en Supabase." : "Guardado en disco local."}</p>}
                    {savedDay && !dayClosed && <button type="button" disabled={busy} className="text-danger" onClick={async () => { if (confirm("¿Eliminar el registro de este día? El total se recalculará.")) await mutate({ action: "deleteDay", providerId, date }, "Registro eliminado."); }}>Eliminar registro del día</button>}
                  </form>
                  {isAdmin && !dayClosed && date <= todayISO() && <div className="modal-actions">
                    {!savedDay && (["leave", "absence", "holiday"] as const).map(kind =>
                      <button key={kind} type="button" className="button small" onClick={async () => {
                        const reason = prompt("Indica el motivo de la clasificación:");
                        if (reason?.trim()) await mutate({ action: "resolve", providerId, date, kind, reason }, "Incidencia clasificada.");
                      }}>{kind === "leave" ? "Permiso" : kind === "absence" ? "Ausencia" : "Feriado"}</button>)}
                    {savedDay && ["leave", "absence", "holiday"].includes(savedDay.status ?? "") &&
                      (["leave", "absence", "holiday"] as const).filter(status => status !== savedDay.status).map(status =>
                        <button key={status} type="button" className="button small" onClick={async () => {
                          const reason = prompt("Motivo de la corrección:");
                          if (reason?.trim()) await mutate({ action: "resolve", providerId, date, kind: "correctClassification", status, reason }, "Clasificación corregida.");
                        }}>Corregir a {status === "leave" ? "permiso" : status === "absence" ? "ausencia" : "feriado"}</button>)}
                    {savedDay?.status === "holiday" && <button type="button" className="button small" onClick={async () => {
                      const start = prompt("Entrada del trabajo excepcional (HH:MM):");
                      if (!start) return;
                      const end = prompt("Salida del trabajo excepcional (HH:MM):");
                      if (!end) return;
                      const lunch = prompt("Minutos de almuerzo no remunerado:", "0");
                      if (lunch === null || !/^\d+$/.test(lunch)) return;
                      const reason = prompt("Motivo del trabajo excepcional:");
                      if (reason?.trim()) await mutate({ action: "resolve", providerId, date, kind: "holidayWork", start, end, lunch: Number(lunch), reason }, "Trabajo excepcional registrado; falta la decisión administrativa.");
                    }}>Registrar trabajo en feriado</button>}
                    {savedDay && savedDay.calculationVersion === "schedule-overlap-v2" && !["leave", "absence", "holiday"].includes(savedDay.status ?? "") && <>
                      <button type="button" className="button small" onClick={async () => {
                        const reason = prompt("Motivo de la diferencia:");
                        if (reason?.trim()) await mutate({ action: "resolve", providerId, date, kind: "partial", reason }, "Diferencia justificada.");
                      }}>Justificar diferencia</button>
                      {extraMinutes(savedDay) > 0 && [true, false].filter(approved => !savedDay.extraResolution || savedDay.extraResolution.approved !== approved).map(approved =>
                        <button key={String(approved)} type="button" className="button small" onClick={async () => {
                          const reason = prompt("Motivo de la decisión:");
                          if (reason?.trim()) await mutate({ action: "resolve", providerId, date, kind: savedDay.extraResolution ? "correctExtra" : "extra", approved, reason }, "Tiempo adicional resuelto.");
                        }}>{approved ? "Autorizar adicional" : "No autorizar adicional"}</button>)}
                    </>}
                  </div>}
                </section>
              </div>
              <section className="panel period-summary">
                <div className="summary-icon"><Icon name="receipt" size={25} /></div>
                <div><h2>{half === 1 ? "Primera" : "Segunda"} quincena <span className="label-muted">· {niceDate(bounds.from)} al {niceDate(bounds.to)}</span></h2>
                  <p>{selectedDays.length} días registrados · {duration(summary.minutes)} netas · {closed ? "Copia protegida de las jornadas y valores." : "Revisa los registros pendientes antes de cerrar."}</p></div>
                <div className="summary-actions"><button className="button" disabled={!selectedDays.length} onClick={() => exportCsv(selectedDays, `horas-${month}-${half}-${provider.name}`, closed?.adjustment ?? closing.adjustment)}><Icon name="download" size={16} /> Exportar</button>
                  {closed ? <button className="button primary" onClick={() => setDetail(closed)}>Ver liquidación</button> : isAdmin && <button className="button primary"
                    disabled={busy || bounds.to > todayISO() || (half === 2 && !otherClosed && !(provider.serviceStart && provider.serviceStart >= `${month}-16`))}
                    title={half === 2 && !otherClosed && !(provider.serviceStart && provider.serviceStart >= `${month}-16`) ? "Cierra primero la primera quincena" : bounds.to > todayISO() ? "Disponible desde el último día de la quincena" : ""}
                    onClick={() => setReview(true)}>Cerrar quincena <Icon name="arrow" size={16} /></button>}
                </div>
              </section>
              <p className="calculation-note">Base de cálculo: {provider.mode === "monthly" ? "sueldo mensual ÷ horas netas programadas de lunes a viernes. Un mes completo equivale al sueldo, tenga 28, 29, 30 o 31 días. Los descansos no descuentan sueldo. El segundo cierre compensa el redondeo de centavos. Las horas adicionales se guardan sin liquidación automática." : "horas netas registradas × tarifa fija por hora."} Las jornadas históricas conservan su regla original. Sin retenciones, beneficios ni recargos legales automáticos.</p>
            </>}
          </div>}

          {tab === "providers" && <section className="panel no-print">
            <div className="panel-heading"><div><h2>Prestadores de servicios <span className="badge neutral">{db.providers.length}</span></h2>
              <p>Modalidad mensual: lunes a viernes · horario neto configurado por persona.</p></div>
              <input className="search" type="search" placeholder="Buscar por nombre o cédula…" aria-label="Buscar prestadores" value={query} onChange={e => setQuery(e.target.value)} /></div>
            {!db.providers.length ? <div className="empty"><Icon name="people" size={32} /><h2>Aún no hay prestadores</h2>
              <p>{isAdmin ? "Usa «Nuevo prestador» para registrar la primera ficha." : "Solicita al administrador que registre al personal."}</p></div> :
              <div className="table-scroll"><table><thead><tr><th>Prestador</th><th>Sueldo / tarifa</th><th>Horario habitual</th><th>Estado</th><th /></tr></thead>
                <tbody>{db.providers.filter(p => `${p.name} ${p.identification}`.toLowerCase().includes(query.toLowerCase())).map(p => <tr key={p.id}>
                  <td><strong>{p.name}</strong><small>{p.role || "Servicios prestados"}{p.identification && ` · ${p.identification}`}</small></td>
                  <td><strong>{money(p.mode === "monthly" ? p.salary : p.hourlyRate)}</strong><small>{p.mode === "monthly" ? "Mensual · base por calendario" : "Por hora · tarifa fija"}</small></td>
                  <td><div className="schedule-chips">{p.schedule.filter(s => s.enabled).map(s => <span title={`${WEEKDAYS[s.day]} ${s.start}–${s.end} · almuerzo ${s.lunch} min`} key={s.day}>{WEEKDAYS[s.day].slice(0, 3)}</span>)}</div></td>
                  <td><span className={`badge ${p.active ? "green" : "neutral"}`}>{p.active ? "Activo" : "Inactivo"}</span></td>
                  <td>{isAdmin && <button className="button small" onClick={() => { setEditing(structuredClone(p)); setError(""); }}>Editar ficha</button>}</td>
                </tr>)}</tbody></table></div>}
          </section>}

          {tab === "history" && <div className="no-print"><div className="stats history-stats"><Stat label="QUINCENAS CERRADAS" value={String(db.settlements.length)} note="Liquidaciones guardadas" icon="receipt" /><Stat label="PENDIENTE DE PAGO" value={money(db.settlements.filter(s => !s.paidAt).reduce((sum, s) => sum + s.amount, 0))} note="Cierres aún no marcados como pagados" icon="clock" accent /><Stat label="TOTAL PAGADO" value={money(db.settlements.filter(s => s.paidAt).reduce((sum, s) => sum + s.amount, 0))} note="Pagos registrados en este sistema" icon="check" /></div><section className="panel"><div className="panel-heading"><div><h2>Historial de liquidaciones</h2><p>Una copia permanente de cada quincena, sin duplicados.</p></div></div>{!db.settlements.length ? <div className="empty"><Icon name="receipt" size={36} /><h2>Tu historial empieza con el primer cierre</h2><p>Registra las jornadas y cierra una quincena desde el calendario.</p></div> : <div className="table-scroll"><table><thead><tr><th>Prestador</th><th>Período</th><th>Horas netas</th><th>Total</th><th>Estado</th><th /></tr></thead><tbody>{[...db.settlements].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(s => <tr key={s.id}><td><strong>{s.providerName}</strong><small>{s.identification}</small></td><td>{s.from} — {s.to}<small>{s.half}ª quincena</small></td><td>{duration(s.minutes)}</td><td><strong>{money(s.amount)}</strong></td><td><span className={`badge ${s.paidAt ? "green" : "amber"}`}>{s.paidAt ? "Pagada" : "Pendiente"}</span></td><td><button className="button small" onClick={() => { setDetail(s); setError(""); }}>Ver detalle</button></td></tr>)}</tbody></table></div>}</section></div>}
        </>}
        <footer className="content-footer no-print"><span>Quincena · Instituto Clínico Ser Humano</span><span>Hecho para que las cuentas sean claras.</span></footer>
      </main>
    </div>

    {review && provider && <div className="modal-backdrop no-print"><section className="modal" role="dialog" aria-modal="true" aria-labelledby="review-title">
      <h2 id="review-title">Revisión antes del cierre</h2>
      <p>{provider.name} · {bounds.from} — {bounds.to}</p>
      <p>Ordinarias: {duration(selectedDays.reduce((sum, d) => sum + payableMinutes(d), 0))} · Adicionales aprobadas: {duration(selectedDays.reduce((sum, d) => sum + (d.extraResolution?.approved ? d.extraResolution.minutes : 0), 0))} · Rechazadas: {duration(selectedDays.reduce((sum, d) => sum + (d.extraResolution && !d.extraResolution.approved ? d.extraResolution.minutes : 0), 0))}</p>
      <p>Ordinarios: {money(monetaryBreakdown(selectedDays, closing.adjustment).ordinary)} · Extraordinarios autorizados: {money(monetaryBreakdown(selectedDays, closing.adjustment).extra)} · Conceptos no remunerados: {money(0)}</p>
      <p>Total definitivo: <strong>{money(closing.amount)}</strong> · Ajuste: {money(closing.adjustment)}</p>
      <p>{issues.length ? `Pendientes: ${issues.join("; ")}` : "Sin pendientes detectados."}</p>
      <div className="table-scroll"><table><thead><tr><th>Fecha</th><th>Estado</th><th>Ordinarias</th><th>Adicionales</th><th>Tarifa/h</th><th>Valor</th></tr></thead><tbody>{selectedDays.map(d => <tr key={d.id}><td>{d.date}</td><td>{statusLabel(d)}</td><td>{duration(payableMinutes(d))}</td><td>{duration(extraMinutes(d))} · {d.extraResolution ? (d.extraResolution.approved ? "aprobadas" : "rechazadas") : "sin decisión"}</td><td>{money(d.rate)}</td><td>{money(dayAmount(d))}</td></tr>)}</tbody></table></div>
      <div className="modal-actions"><button className="button" onClick={() => setReview(false)}>Volver</button><button className="button primary" disabled={busy || issues.length > 0} onClick={async () => {
        const reason = selectedDays.length ? "" : prompt("Motivo del período sin actividad:");
        if (!selectedDays.length && !reason?.trim()) return;
        if (await mutate({ action: "close", providerId, month, half, reason }, "Quincena cerrada y guardada en Liquidaciones.")) setReview(false);
      }}>Confirmar cierre</button></div>
    </section></div>}

    {editing && <div className="modal-backdrop no-print"><section className="modal provider-modal" role="dialog" aria-modal="true" aria-labelledby="provider-title"><div className="modal-header"><div><div className="eyebrow">DATOS Y PARÁMETROS</div><h2 id="provider-title">{editing.id ? "Editar prestador" : "Nuevo prestador"}</h2></div><button className="close-button" disabled={busy} onClick={() => setEditing(null)} aria-label="Cerrar ficha">×</button></div><form onSubmit={saveProvider}>
      {error && <div className="alert error" role="alert">{error}</div>}
      <fieldset disabled={busy || !isAdmin}>
        <div className="form-grid"><label>Nombre completo<input autoFocus required maxLength={200} value={editing.name} onChange={e => setEditing({ ...editing, name: e.target.value })} placeholder="Nombre y apellidos" /></label><label>Cédula / RUC<input maxLength={30} value={editing.identification} onChange={e => setEditing({ ...editing, identification: e.target.value })} placeholder="Opcional" /></label><label>Cargo / servicio<input maxLength={200} value={editing.role} onChange={e => setEditing({ ...editing, role: e.target.value })} placeholder="Ej. Asistente administrativo" /></label><label>Modalidad de cálculo<select value={editing.mode} onChange={e => setEditing({ ...editing, mode: e.target.value as Provider["mode"] })}><option value="monthly">Sueldo mensual según calendario</option><option value="hourly">Tarifa fija por hora</option></select></label><label>{editing.mode === "monthly" ? "Sueldo mensual (USD)" : "Valor por hora (USD)"}<input type="number" required min={0.01} max={100000000} step="0.01" value={editing.mode === "monthly" ? editing.salary : editing.hourlyRate} onChange={e => setEditing({ ...editing, [editing.mode === "monthly" ? "salary" : "hourlyRate"]: Number(e.target.value) })} /></label><label>Estado<select value={editing.active ? "active" : "inactive"} onChange={e => setEditing({ ...editing, active: e.target.value === "active" })}><option value="active">Activo</option><option value="inactive">Inactivo</option></select></label></div>
        <div className="form-grid">
          <label>Inicio del servicio<input type="date" required={!editing.id || !!editing.parameterVersions?.length} value={editing.serviceStart ?? ""} onChange={e => setEditing({ ...editing, serviceStart: e.target.value })} /></label>
          <label>Fin del servicio <span className="label-muted">(opcional)</span><input type="date" value={editing.serviceEnd ?? ""} onChange={e => setEditing({ ...editing, serviceEnd: e.target.value })} /></label>
          {editing.id && <label>Vigencia de cambios de sueldo u horario<input type="date" value={editing.effectiveFrom ?? ""} onChange={e => setEditing({ ...editing, effectiveFrom: e.target.value })} /></label>}
        </div>
        <div className="schedule-title"><h3>Horario semanal</h3><p>Activa los días habituales. El almuerzo se descuenta de las horas.</p></div>
        <div className="table-scroll"><table className="schedule-table"><thead><tr><th>Día</th><th>Entrada</th><th>Salida</th><th>Almuerzo (min)</th></tr></thead><tbody>{editing.schedule.map((s, index) => {
          const update = (value: Partial<typeof s>) => setEditing({ ...editing, schedule: editing.schedule.map((row, i) => index === i ? { ...row, ...value } : row) });
          return <tr key={s.day}><td><label className="checkbox-label"><input type="checkbox" checked={s.enabled} onChange={e => update({ enabled: e.target.checked })} />{WEEKDAYS[s.day]}</label></td><td><input aria-label={`Entrada ${WEEKDAYS[s.day]}`} type="time" disabled={!s.enabled} required={s.enabled} value={s.start} onChange={e => update({ start: e.target.value })} /></td><td><input aria-label={`Salida ${WEEKDAYS[s.day]}`} type="time" disabled={!s.enabled} required={s.enabled} value={s.end} onChange={e => update({ end: e.target.value })} /></td><td><input aria-label={`Almuerzo ${WEEKDAYS[s.day]}`} type="number" min={0} max={1439} step={1} disabled={!s.enabled} required={s.enabled} value={s.lunch} onChange={e => update({ lunch: Number(e.target.value) })} /></td></tr>;
        })}</tbody></table></div>
        <p className="hint">Modalidad mensual: lunes a viernes, con al menos 8 horas netas al día. Las horas dentro del horario configurado son ordinarias. Los parámetros antiguos sin vigencia requieren conciliación antes de cambiarlos.</p>
        <div className="modal-actions"><button type="button" className="button" onClick={() => setEditing(null)}>Cancelar</button><button type="submit" className="button primary">{busy ? "Guardando…" : "Guardar prestador"}</button></div>
      </fieldset>
    </form></section></div>}

    {detail && <div className="modal-backdrop settlement-backdrop"><section className="modal settlement-modal" role="dialog" aria-modal="true" aria-labelledby="settlement-title">
      <div className="modal-header"><div><Image src="/logo-color.png" alt="Ser Humano · Salud Integral" width={170} height={72} />
        <div className="eyebrow">LIQUIDACIÓN DE SERVICIOS</div><h2 id="settlement-title">{detail.providerName}</h2>
        <p>{detail.identification && `${detail.identification} · `}{niceDate(detail.from)} al {niceDate(detail.to)}</p></div>
        <button className="close-button no-print" disabled={busy} onClick={() => { setDetail(null); setError(""); }} aria-label="Cerrar liquidación">×</button></div>
      {error && <div className="alert error no-print" role="alert">{error}</div>}
      <div className="settlement-totals"><span>{detail.days.length} días registrados · {duration(detail.minutes)}</span><strong>{money(detail.amount)}</strong>
        <span className={`badge ${detail.paidAt ? "green" : "amber"}`}>{detail.paidAt ? `Pagada · ${niceDate(detail.paidAt)}` : "Pendiente de pago"}</span></div>
      <div className="table-scroll"><table><thead><tr><th>Fecha</th><th>Jornada</th><th>Almuerzo</th><th>Ordinarias</th><th>Adicionales*</th><th>Tarifa/h</th><th>Valor</th></tr></thead>
        <tbody>{[...detail.days].sort((a, b) => a.date.localeCompare(b.date)).map(d => <tr key={d.id}>
          <td>{d.date}<small>{statusLabel(d)}{d.note && ` · ${d.note}`}</small></td><td>{d.start}–{d.end}</td><td>{d.lunch} min</td>
          <td>{duration(payableMinutes(d))}</td><td>{duration(extraMinutes(d))}</td><td>{money(d.rate)}</td><td>{money(dayAmount(d))}</td>
        </tr>)}</tbody></table></div>
      {!!detail.adjustment && <p className="hint">Ajuste por redondeo mensual: {money(detail.adjustment)}. Incluido en el total.</p>}
      {detail.ordinaryAmount !== undefined && <p className="hint">Ordinarios: {money(monetaryBreakdown(detail.days, detail.adjustment).ordinary)} · Extraordinarios autorizados: {money(detail.extraAmount ?? 0)} · Conceptos no remunerados: {money(0)} · Ajuste: {money(detail.adjustment ?? 0)}.</p>}
      {(db?.rectifications ?? []).filter(r => r.settlementId === detail.id).map(r =>
        <p className="hint" key={r.id}>Rectificación: {money(r.difference)} · {r.reason} · {r.createdBy} · {r.createdAt}. No modifica el pago original.</p>)}
      <p className="hint">*Solo las horas adicionales autorizadas se incluyen en el importe. Cierre: {new Date(detail.createdAt).toLocaleString("es-EC", { timeZone: "America/Guayaquil" })} · Ref. {detail.id.slice(0, 8)}. Las tarifas mostradas están redondeadas. Este registro no realiza transferencias bancarias.</p>
      <div className="signature-print">Elaborado por: ____________________<span>Recibí conforme: ____________________</span></div>
      <div className="modal-actions no-print">
        <button className="button" onClick={() => exportCsv(detail.days, `liquidacion-${detail.month}-${detail.half}`, detail.adjustment)}><Icon name="download" size={16} /> Exportar</button>
        <button className="button" onClick={() => window.print()}>Imprimir</button>
        {isAdmin && <button className="button" disabled={busy} onClick={async () => {
          const raw = prompt("Diferencia en dólares (positiva o negativa; no realiza pagos):");
          if (raw === null || !/^-?\d+(?:\.\d{1,2})?$/.test(raw.trim())) return;
          const reason = prompt("Motivo de la rectificación:");
          if (reason?.trim()) await mutate({ action: "rectify", id: detail.id, difference: Number(raw), reason }, "Rectificación registrada; no se realizó ningún pago.");
        }}>Registrar rectificación</button>}
        {isAdmin && !detail.paidAt && <button className="button primary" disabled={busy} onClick={async () => {
          if (confirm("¿Confirmas que ya realizaste el pago de esta quincena? Esta acción solo registra el pago; no hace una transferencia.")) {
            const result = await mutate({ action: "pay", id: detail.id }, "Pago registrado.");
            if (result) setDetail(result.settlements.find(s => s.id === detail.id)!);
          }
        }}>Marcar como pagada</button>}
      </div>
    </section></div>}
  </div>;
}

function Stat({ label, value, note, icon, accent = false }: { label: string; value: string; note: string; icon: IconName; accent?: boolean }) {
  return <section className={`stat ${accent ? "stat-accent" : ""}`}><div className="stat-top"><span>{label}</span><Icon name={icon} size={19} /></div><div className="stat-value">{value}</div><p>{note}</p></section>;
}
