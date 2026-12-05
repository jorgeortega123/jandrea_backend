/**
 * Página de autorización del conector de Claude (OAuth 2.1, /authorize).
 * Claude.ai abre esta página al conectar el conector: el dueño escribe la clave
 * de administrador (LEADS_ADMIN_KEY, la misma de /admin) y autoriza.
 * El resto del protocolo (registro de clientes, tokens) lo hace OAuthProvider.
 */
import { Context } from "hono";
import { AuthorizationError, CimdFetchError, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { Bindings } from "../../types/types";
import { sameSecret } from "../lib/adminAuth";

type Ctx = Context<{ Bindings: Bindings }>;

const MAX_FAILS = 8;
const FAIL_WINDOW_S = 900;

const esc = (v: string) => v.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

const helpers = (c: Ctx) => (c.env as unknown as { OAUTH_PROVIDER: OAuthHelpers }).OAUTH_PROVIDER;

function page(title: string, inner: string, status = 200, headers?: Headers) {
  const h = headers ?? new Headers();
  h.set("Content-Type", "text/html; charset=utf-8");
  h.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
  h.set("X-Frame-Options", "DENY");
  h.set("Cache-Control", "no-store");
  const html = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>
  body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#fafafa;color:#18181b}
  main{max-width:440px;margin:8vh auto;padding:32px;background:#fff;border:1px solid #e4e4e7;border-radius:16px}
  h1{font-size:22px;margin:0 0 12px} p{line-height:1.5;color:#3f3f46;font-size:15px}
  label{display:block;font-weight:600;margin:20px 0 6px;font-size:14px}
  input[type=password]{width:100%;box-sizing:border-box;padding:12px;border:1px solid #d4d4d8;border-radius:10px;font-size:16px}
  .row{display:flex;gap:10px;margin-top:20px}
  button{flex:1;padding:12px;border-radius:10px;font-size:15px;font-weight:600;cursor:pointer;border:1px solid #18181b}
  .ok{background:#18181b;color:#fff} .no{background:#fff;color:#18181b}
  .err{background:#fef2f2;color:#991b1b;padding:10px 12px;border-radius:10px;font-size:14px}
  .warn{background:#fffbeb;color:#92400e;padding:10px 12px;border-radius:10px;font-size:14px}
  small{color:#71717a}
</style></head><body><main>${inner}</main></body></html>`;
  return new Response(html, { status, headers: h });
}

interface Shown {
  clientName: string;
  redirectHost: string;
  loopback: boolean;
}

function consentForm(handle: string, shown: Shown, error?: string) {
  return `
  <h1>Conectar ${esc(shown.clientName)} con el blog de Jandrea Art</h1>
  <p>Podrá leer el catálogo y la biblioteca de fotos, y crear, editar y publicar artículos del blog.
  El acceso se enviará a <strong>${esc(shown.redirectHost)}</strong>.</p>
  ${shown.loopback ? '<p class="warn">Esto envía el acceso a una aplicación en este computador. Continúa solo si acabas de iniciar la conexión desde ella.</p>' : ""}
  ${error ? `<p class="err">${esc(error)}</p>` : ""}
  <form method="post" action="/authorize">
    <input type="hidden" name="handle" value="${esc(handle)}">
    <input type="hidden" name="clientName" value="${esc(shown.clientName)}">
    <input type="hidden" name="redirectHost" value="${esc(shown.redirectHost)}">
    <input type="hidden" name="loopback" value="${shown.loopback ? "1" : ""}">
    <label for="key">Clave de administrador</label>
    <input id="key" name="key" type="password" autocomplete="current-password" required autofocus>
    <small>La misma que usas para entrar a /admin.</small>
    <div class="row">
      <button class="no" name="decision" value="deny" formnovalidate>Cancelar</button>
      <button class="ok" name="decision" value="approve">Autorizar</button>
    </div>
  </form>`;
}

function failure(err: unknown) {
  if (err instanceof AuthorizationError && err.redirectTo) {
    return Response.redirect(err.redirectTo, 302);
  }
  if (err instanceof AuthorizationError || err instanceof CimdFetchError) {
    const msg = err instanceof AuthorizationError ? err.description : "No se pudo verificar la aplicación.";
    return page(
      "No se pudo autorizar",
      `<h1>No se pudo autorizar</h1><p>${esc(msg)}</p><p>Vuelve a Claude e intenta conectar otra vez.</p>`,
      400
    );
  }
  throw err;
}

export async function authorizeGet(c: Ctx) {
  try {
    const oauth = helpers(c);
    const req = await oauth.parseAuthRequest(c.req.raw);
    const details = await oauth.describeConsent(req);
    const consent = await oauth.beginConsent(req);
    const shown: Shown = {
      clientName: details.clientDomain ? `${details.clientName} (${details.clientDomain})` : details.clientName || "Claude",
      redirectHost: details.redirectHost,
      loopback: Boolean(details.redirectIsLoopback),
    };
    return page("Autorizar conector", consentForm(consent.handle, shown), 200, consent.headers);
  } catch (err) {
    return failure(err);
  }
}

export async function authorizePost(c: Ctx) {
  try {
    const oauth = helpers(c);
    const form = await c.req.formData();
    const handle = String(form.get("handle") || "");
    const shown: Shown = {
      clientName: String(form.get("clientName") || "Claude").slice(0, 120),
      redirectHost: String(form.get("redirectHost") || "").slice(0, 200),
      loopback: Boolean(form.get("loopback")),
    };

    if (form.get("decision") !== "approve") {
      const denied = await oauth.denyConsent(c.req.raw, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }

    const expected = c.env.LEADS_ADMIN_KEY;
    if (!expected) return page("Sin configurar", "<h1>Falta configurar la clave de administrador</h1>", 503);

    const ip = c.req.header("CF-Connecting-IP") || "local";
    const failKey = `authfail:${ip}`;
    const fails = Number((await c.env.OAUTH_KV.get(failKey)) || "0");
    if (fails >= MAX_FAILS) {
      return page("Demasiados intentos", "<h1>Demasiados intentos</h1><p>Espera 15 minutos y vuelve a intentarlo desde Claude.</p>", 429);
    }
    const key = String(form.get("key") || "").trim();
    if (!key || !(await sameSecret(key, expected))) {
      await c.env.OAUTH_KV.put(failKey, String(fails + 1), { expirationTtl: FAIL_WINDOW_S });
      return page("Autorizar conector", consentForm(handle, shown, "Clave incorrecta."), 401);
    }

    const approved = await oauth.approveConsent(c.req.raw, handle, { scope: ["blog"] });
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: "jandrea-admin",
      metadata: { label: "Blog de Jandrea Art" },
      scope: approved.request.scope,
      props: { role: "admin" },
    });
    approved.headers.set("Location", redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (err) {
    return failure(err);
  }
}
