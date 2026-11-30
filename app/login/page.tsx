"use client";

import Image from "next/image";
import { useState } from "react";
import { useRouter } from "next/navigation";

export default function Login() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <main className="login-shell"><section className="login-card">
    <Image src="/logo-color.png" width={260} height={110} alt="Ser Humano · Salud Integral" priority style={{ objectFit: "contain", maxWidth: "100%" }} />
    <div className="eyebrow">CONTROL DE HORAS Y QUINCENAS</div>
    <h1>Bienvenido</h1><p>Accede con la cuenta asignada por tu administrador.</p>
    <form onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError("");
      const fields = new FormData(event.currentTarget);
      try {
        const response = await fetch("/api/session", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "login", email: fields.get("email"), password: fields.get("password") }) });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        router.replace("/");
      } catch (e) { setError(e instanceof Error ? e.message : "No se pudo iniciar sesión."); }
      finally { setBusy(false); }
    }}>
      <label>Correo electrónico<input name="email" type="email" autoComplete="username" required maxLength={254} /></label>
      <label>Contraseña<input name="password" type="password" autoComplete="current-password" required maxLength={256} /></label>
      {error && <div className="alert error" role="alert">{error}</div>}
      <button className="button primary full" disabled={busy}>{busy ? "Ingresando…" : "Iniciar sesión"}</button>
    </form>
    <p className="hint">El registro público está deshabilitado. Si necesitas acceso o recuperar tu contraseña, contacta al administrador.</p>
  </section></main>;
}
