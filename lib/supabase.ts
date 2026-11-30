import "server-only";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

export function localMode(): boolean {
  return process.env.HOURS_STORAGE === "local" && !process.env.VERCEL;
}

export function supabaseConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

export async function sessionClient() {
  if (!supabaseConfigured()) throw new Error("Falta configurar Supabase. Consulta docs/DESPLIEGUE.md.");
  const jar = await cookies();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll: () => jar.getAll(),
        setAll: values => values.forEach(({ name, value, options }) => jar.set(name, value, {
          ...options, httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production",
        })),
      },
    },
  );
}

export function adminClient() {
  if (!supabaseConfigured()) throw new Error("Falta configurar Supabase. Consulta docs/DESPLIEGUE.md.");
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
