import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function response(status: number, body: { error?: string; message?: string }) {
  return Response.json(body, { status, headers: cors });
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return response(405, { error: "Método no permitido" });

  const authorization = req.headers.get("Authorization");
  if (!authorization) return response(401, { error: "Usuario no autenticado" });

  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const caller = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
    const { data: { user }, error: authError } = await caller.auth.getUser();
    if (authError || !user) return response(401, { error: "Usuario no autenticado" });

    const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: profile, error: profileError } = await admin.from("perfiles")
      .select("is_admin").eq("user_id", user.id).maybeSingle();
    if (profileError || !profile?.is_admin) {
      return response(403, { error: "Se requieren permisos de superadministración" });
    }

    const body = await req.json().catch(() => null);
    const action = body?.action;
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return response(400, { error: "Se requiere un correo válido" });
    }

    if (action === "resend") {
      const auth = createClient(url, anonKey);
      const redirectTo = Deno.env.get("CREDITOS_AUTH_REDIRECT_URL");
      const { error } = await auth.auth.resend({
        type: "signup", email,
        ...(redirectTo ? { options: { emailRedirectTo: redirectTo } } : {}),
      });
      if (error?.status === 429) return response(429, { error: "Espera antes de solicitar otro correo" });
      if (error) return response(400, { error: "No se pudo reenviar la confirmación" });
      return response(200, { message: "Se solicitó el reenvío para la cuenta pendiente de confirmar." });
    }

    if (action !== "activate") return response(400, { error: "Acción no reconocida" });
    const perPage = 200;
    for (let page = 1; ; page += 1) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
      if (error) return response(502, { error: "No se pudieron consultar las cuentas" });
      const target = data.users.find((candidate) => candidate.email?.toLowerCase() === email);
      if (target) {
        if (target.email_confirmed_at) return response(200, { message: "La cuenta ya estaba confirmada." });
        const { error: updateError } = await admin.auth.admin.updateUserById(target.id, { email_confirm: true });
        if (updateError) return response(502, { error: "No se pudo confirmar la cuenta" });
        return response(200, { message: "Correo electrónico confirmado." });
      }
      if (!data.nextPage || data.users.length < perPage) break;
    }
    return response(404, { error: "No se encontró una cuenta con ese correo" });
  } catch {
    return response(500, { error: "Ocurrió un error interno al gestionar la cuenta" });
  }
});
