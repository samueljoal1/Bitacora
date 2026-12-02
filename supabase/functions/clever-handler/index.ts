import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const emails: Record<string, string> = {
  SALO: "salo@svqzqpwnwwrcjjpywcgj.supabase.co",
  SAMU: "samu@svqzqpwnwwrcjjpywcgj.supabase.co",
};

function respond(body: object, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
  });
}

function isFourDigitCode(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}$/.test(value);
}

async function hashAccessCode(code: string, pepper: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(pepper),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(code));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function constantTimeEqual(left: string, right: string) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return respond({ error: "Método no permitido" }, 405);
  }

  try {
    const body = await req.json();
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceKey) {
      return respond({ error: "Configuración incompleta" }, 500);
    }

    const supabase = createClient(supabaseUrl, serviceKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });

    if (body?.action === "change_access_code") {
      const accessToken = req.headers.get("authorization")
        ?.replace(/^Bearer\s+/i, "");
      if (!accessToken) {
        return respond({ error: "Debes iniciar sesión para cambiar el código." }, 401);
      }

      const { data: userData, error: userError } =
        await supabase.auth.getUser(accessToken);
      const email = userData.user?.email?.toLowerCase();
      const username = Object.keys(emails).find(
        (name) => emails[name] === email,
      );
      if (userError || !userData.user || !username) {
        return respond({ error: "La sesión no corresponde a una bitácora válida." }, 401);
      }

      const currentCode = body?.current_code;
      const newCode = body?.new_code;
      if (!isFourDigitCode(currentCode) || !isFourDigitCode(newCode)) {
        return respond({ error: "Ambos códigos deben tener 4 números." }, 400);
      }
      if (currentCode === newCode) {
        return respond({ error: "El nuevo código debe ser diferente al actual." }, 400);
      }

      const { data: existingCode, error: codeError } = await supabase
        .from("notebook_access_codes")
        .select("user_id, code_hash")
        .eq("username", username)
        .maybeSingle();
      if (codeError) {
        console.error("No se pudo consultar el código de acceso:", codeError);
        return respond({ error: "No se pudo verificar el código actual." }, 500);
      }
      if (existingCode && existingCode.user_id !== userData.user.id) {
        return respond({ error: "La cuenta no coincide con esta bitácora." }, 403);
      }

      let currentCodeIsValid = false;
      if (existingCode) {
        const pepper = Deno.env.get("ACCESS_CODE_PEPPER");
        if (!pepper) {
          return respond({ error: "Configuración incompleta para cambiar el código." }, 500);
        }
        const currentHash = await hashAccessCode(currentCode, pepper);
        currentCodeIsValid = constantTimeEqual(
          currentHash,
          existingCode.code_hash,
        );
      } else {
        const legacyCode = Deno.env.get(`${username}_ACCESS_CODE`);
        currentCodeIsValid = Boolean(legacyCode) && currentCode === legacyCode;
      }

      const { data: allowed, error: limitError } = await supabase.rpc(
        "check_login_attempt",
        {
          p_username: username,
          p_successful: currentCodeIsValid,
        },
      );
      if (limitError) {
        console.error("No se pudo aplicar el límite de intentos:", limitError);
        return respond({ error: "No se pudo verificar el código actual." }, 500);
      }
      if (!allowed) {
        return respond({ error: "Demasiados intentos. Espera 15 minutos." }, 429);
      }
      if (!currentCodeIsValid) {
        return respond({ error: "El código actual no es correcto." }, 401);
      }

      const pepper = Deno.env.get("ACCESS_CODE_PEPPER");
      if (!pepper) {
        return respond({ error: "Configuración incompleta para cambiar el código." }, 500);
      }
      const codeHash = await hashAccessCode(newCode, pepper);
      const { error: updateError } = await supabase
        .from("notebook_access_codes")
        .upsert(
          {
            username,
            user_id: userData.user.id,
            code_hash: codeHash,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "username" },
        );
      if (updateError) {
        console.error("No se pudo actualizar el código de acceso:", updateError);
        return respond({ error: "No se pudo guardar el nuevo código." }, 500);
      }

      return respond({ success: true });
    }

    const usuario = body?.usuario;
    const codigo = body?.codigo;
    if (
      !Object.hasOwn(emails, usuario) ||
      !isFourDigitCode(codigo)
    ) {
      return respond({ error: "Datos inválidos" }, 400);
    }

    const { data: storedCode, error: storedCodeError } = await supabase
      .from("notebook_access_codes")
      .select("code_hash")
      .eq("username", usuario)
      .maybeSingle();
    if (storedCodeError) {
      console.error("No se pudo consultar el código de acceso:", storedCodeError);
      return respond({ error: "No se pudo validar el acceso" }, 500);
    }

    let pinCorrecto = false;
    if (storedCode) {
      const pepper = Deno.env.get("ACCESS_CODE_PEPPER");
      if (!pepper) {
        return respond({ error: "Configuración incompleta" }, 500);
      }
      pinCorrecto = constantTimeEqual(
        await hashAccessCode(codigo, pepper),
        storedCode.code_hash,
      );
    } else {
      const legacyCode = Deno.env.get(`${usuario}_ACCESS_CODE`);
      if (!legacyCode) {
        return respond({ error: "Configuración incompleta" }, 500);
      }
      pinCorrecto = codigo === legacyCode;
    }

    const { data: permitido, error: limitError } = await supabase.rpc(
      "check_login_attempt",
      {
        p_username: usuario,
        p_successful: pinCorrecto,
      },
    );
    if (limitError) {
      console.error("No se pudo aplicar el límite de intentos:", limitError);
      return respond({ error: "No se pudo validar el acceso" }, 500);
    }
    if (!permitido) {
      return respond({ error: "Demasiados intentos. Espera 15 minutos." }, 429);
    }
    if (!pinCorrecto) {
      return respond({ error: "Código incorrecto" }, 401);
    }

    const { data, error } = await supabase.auth.admin.generateLink({
      type: "magiclink",
      email: emails[usuario],
    });
    if (error || !data.properties?.hashed_token) {
      console.error("No se pudo crear el enlace de acceso:", error);
      return respond({ error: "No se pudo iniciar la sesión" }, 500);
    }

    return respond({
      success: true,
      usuario,
      token_hash: data.properties.hashed_token,
      type: "magiclink",
    });
  } catch (error) {
    console.error("Error en el acceso a la bitácora:", error);
    return respond({ error: "Solicitud inválida" }, 400);
  }
});
