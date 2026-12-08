/**
 * Fotos referenciales de banco para el blog: Magnific (antes Freepik), API v1
 * (https://docs.magnific.com, cabecera `x-magnific-api-key`).
 *
 * Regla del dueño: SOLO fotografías reales, nunca imágenes generadas con IA.
 * Se cumple en tres capas, y ante la duda se rechaza:
 *   1. La búsqueda siempre lleva `filters[content_type][photo]=1` y
 *      `filters[ai-generated][excluded]=1`, y descarta títulos que hablan de IA.
 *   2. Antes de descargar, la ficha (`GET /v1/resources/{id}`) tiene que decir
 *      `type: "photo"` e `is_ai_generated: false` (si falta el dato, se rechaza),
 *      sin prompt, sin modelo de IA y sin etiquetas de IA.
 *   3. La respuesta de descarga no puede traer `prompt` (variante de IA).
 *
 * La foto se copia a R2 (`blog-stock-mg<id>.<ext>`, la misma ruta pública que
 * el resto: /blog-photos/file/…) y se registra en BlogPhoto con
 * source = "magnific:<id>". Así el control de calidad la acepta como foto de la
 * tienda pero la reconoce como referencial (validate.ts): nunca de portada y
 * siempre con un pie de foto que diga "referencial".
 */
import { Bindings } from "../../types/types";
import * as store from "./store";
import { fold } from "./markdown";

const DEFAULT_BASE = "https://api.magnific.com";
/** Lado mayor de la descarga: 1500 px ("medium") basta para la columna de 720 px a 2x. */
const DOWNLOAD_SIZE = "medium";
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_THUMB_BYTES = 1024 * 1024;
const PAGE_SIZE = 20;

/** Clave de R2 de las fotos de banco: el validador las distingue por este prefijo. */
const STOCK_KEY = /\/blog-photos\/file\/blog-stock-[a-z0-9-]+\.(jpg|png|webp)$/;
export const isStockPhotoUrl = (url: string) => STOCK_KEY.test(url.split(/[?#]/)[0]);
export const isStockSource = (source: string | null | undefined) => Boolean(source?.startsWith("magnific:"));

/** Pie de foto obligatorio de una foto referencial (debe contener "referencial"). */
export const stockCaption = (author: string | null) =>
  author ? `Foto referencial · ${author} / Magnific` : "Foto referencial · Magnific";

/** Texto que delata una imagen generada con IA (título, etiquetas, nombre). */
const AI_WORDS =
  /\b(ai[- ]?generated|generated (by|with) ai|generative ai|ia generativa|generad[ao]s? (con|por) (la )?(ia|inteligencia artificial)|inteligencia artificial|artificial intelligence|midjourney|stable diffusion|dall-?e|firefly|imagen (ia|ai)|ai image|ai art|arte (ia|ai))\b/;
const looksAi = (text: string | null | undefined) => Boolean(text && AI_WORDS.test(fold(text)));

export class StockError extends Error {}

type Json = Record<string, any>;

function apiError(status: number, body: Json | null): StockError {
  const raw = String(body?.message || body?.error?.message || body?.detail || "");
  if (status === 401) return new StockError("Magnific rechazó la clave de API (MAGNIFIC_API_KEY): avísale al dueño.");
  if (status === 403 && /premium/i.test(raw))
    return new StockError("Esa foto es premium y la cuenta de Magnific no puede descargarla. Elige otra.");
  if (status === 403) return new StockError("Magnific no permite esta operación con la clave configurada (403).");
  if (status === 404) return new StockError("Esa foto no existe en Magnific (revisa el id de buscar_fotos_stock).");
  if (status === 429 && /download/i.test(raw))
    return new StockError("Se alcanzó el límite de descargas de Magnific de la cuenta. Usa fotos propias o prueba más tarde.");
  if (status === 429) return new StockError("Magnific está limitando las peticiones (429). Espera unos segundos y reintenta.");
  return new StockError(`Magnific respondió con un error ${status}${raw ? `: ${raw.slice(0, 160)}` : ""}.`);
}

async function api(env: Bindings, path: string, params: Record<string, string> = {}): Promise<Json> {
  const key = env.MAGNIFIC_API_KEY;
  if (!key) {
    throw new StockError(
      "Las fotos de Magnific no están configuradas: falta el secreto MAGNIFIC_API_KEY del Worker. Avísale al dueño."
    );
  }
  const url = new URL(path, env.MAGNIFIC_API_BASE || DEFAULT_BASE);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url.toString(), {
    headers: { "x-magnific-api-key": key, Accept: "application/json", "Accept-Language": "es-ES" },
  }).catch(() => null);
  if (!res) throw new StockError("No se pudo conectar con Magnific. Reintenta en unos segundos.");
  const body = (await res.json().catch(() => null)) as Json | null;
  if (!res.ok) throw apiError(res.status, body);
  if (!body || typeof body !== "object") throw new StockError("Magnific devolvió una respuesta vacía.");
  return body;
}

// ─── Búsqueda ────────────────────────────────────────────────────────────────

export interface StockSearch {
  query: string;
  orientation?: "horizontal" | "vertical" | "cuadrada";
  people?: "con" | "sin";
  page?: number;
}

const ORIENTATION: Record<string, string> = { horizontal: "landscape", vertical: "portrait", cuadrada: "square" };
const ORIENTATION_ES: Record<string, string> = {
  horizontal: "horizontal",
  vertical: "vertical",
  square: "cuadrada",
  panoramic: "panorámica",
};

export async function searchStock(env: Bindings, opts: StockSearch) {
  const params: Record<string, string> = {
    term: opts.query,
    limit: String(PAGE_SIZE),
    page: String(Math.min(Math.max(Math.round(opts.page || 1), 1), 100)),
    order: "relevance",
    // Siempre: solo fotografías y sin imágenes generadas con IA.
    "filters[content_type][photo]": "1",
    "filters[ai-generated][excluded]": "1",
  };
  if (opts.orientation && ORIENTATION[opts.orientation]) params[`filters[orientation][${ORIENTATION[opts.orientation]}]`] = "1";
  if (opts.people === "sin") params["filters[people][exclude]"] = "1";
  if (opts.people === "con") params["filters[people][include]"] = "1";

  const body = await api(env, "/v1/resources", params);
  const items: Json[] = Array.isArray(body.data) ? body.data : [];
  let hidden = 0;
  const photos = items
    .filter((r) => {
      const ok =
        Number.isInteger(r?.id) &&
        (!r.image?.type || r.image.type === "photo") &&
        !looksAi(r.title) &&
        !(r.related?.keywords || []).some((k: unknown) => looksAi(String(k)));
      if (!ok) hidden++;
      return ok;
    })
    .map((r) => ({
      id: r.id as number,
      titulo: String(r.title || ""),
      autor: r.author?.name ? String(r.author.name) : null,
      orientacion: ORIENTATION_ES[r.image?.orientation] || "desconocida",
      licencia: Array.isArray(r.licenses) && r.licenses[0]?.type ? String(r.licenses[0].type) : null,
      vista_previa: String(r.image?.source?.url || ""),
    }));
  const meta = body.meta || {};
  return {
    pagina: Number(meta.current_page) || Number(params.page),
    ultima_pagina: Number(meta.last_page) || null,
    total: Number(meta.total) || photos.length,
    descartadas_por_ia: hidden,
    fotos: photos,
  };
}

// ─── Importación ─────────────────────────────────────────────────────────────

/** Motivos por los que una ficha de Magnific no es una fotografía real (vacío = aceptada). */
export function notRealReasons(d: Json): string[] {
  const reasons: string[] = [];
  if (d.type !== "photo") reasons.push(`no es una fotografía (tipo "${d.type ?? "desconocido"}")`);
  if (d.vertical && d.vertical !== "photo") reasons.push(`está en la sección "${d.vertical}", no en fotos`);
  if (d.is_ai_generated !== false)
    reasons.push(d.is_ai_generated === true ? "Magnific la marca como generada con IA" : "Magnific no confirma que no sea IA");
  if (d.has_prompt === true) reasons.push("tiene un prompt de IA");
  if (d.model_type || d.model_subtype) reasons.push(`la generó un modelo de IA (${d.model_type || d.model_subtype})`);
  if (looksAi(d.name) || looksAi(d.title)) reasons.push("su título habla de IA");
  const tags: Json[] = Array.isArray(d.related_tags) ? d.related_tags : [];
  if (tags.some((t) => looksAi(t?.name) || looksAi(String(t?.slug || "").replace(/-/g, " "))))
    reasons.push("tiene etiquetas de IA");
  return reasons;
}

/** Tipo real del archivo por sus primeros bytes (no por la cabecera HTTP). */
export function sniffImage(b: Uint8Array): { ext: "jpg" | "png" | "webp"; mime: string } | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", mime: "image/jpeg" };
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { ext: "png", mime: "image/png" };
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length > 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { ext: "webp", mime: "image/webp" };
  return null;
}

/** Ancho y alto leídos de la cabecera de un JPEG, PNG o WebP. */
export function imageSize(b: Uint8Array): { width: number; height: number } | null {
  const kind = sniffImage(b)?.ext;
  const be16 = (i: number) => (b[i] << 8) | b[i + 1];
  const le16 = (i: number) => b[i] | (b[i + 1] << 8);
  const le24 = (i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
  if (kind === "png" && b.length >= 24) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    return { width: dv.getUint32(16), height: dv.getUint32(20) };
  }
  if (kind === "jpg") {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1];
      if (marker === 0xff) {
        i++; // relleno
        continue;
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2; // marcadores sin longitud
        continue;
      }
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) return { height: be16(i + 5), width: be16(i + 7) };
      if (marker === 0xd9 || marker === 0xda) return null;
      i += 2 + be16(i + 2);
    }
    return null;
  }
  if (kind === "webp" && b.length >= 30) {
    const chunk = String.fromCharCode(...b.subarray(12, 16));
    if (chunk === "VP8X") return { width: 1 + le24(24), height: 1 + le24(27) };
    if (chunk === "VP8 ") return { width: le16(26) & 0x3fff, height: le16(28) & 0x3fff };
    if (chunk === "VP8L") {
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
  }
  return null;
}

async function fetchBytes(url: string, max: number): Promise<Uint8Array | null> {
  const res = await fetch(url).catch(() => null);
  if (!res?.ok) return null;
  const declared = Number(res.headers.get("Content-Length") || 0);
  if (declared > max) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  return bytes.length <= max ? bytes : null;
}

export interface StockImport {
  photo: store.BlogPhoto;
  /** true si ya estaba en la biblioteca (no se gastó otra descarga). */
  reused: boolean;
  caption: string;
}

export async function importStockPhoto(
  env: Bindings,
  origin: string,
  opts: { id: number; alt: string; tags: string[] }
): Promise<StockImport> {
  const photoId = `foto_mg${opts.id}`;
  const existing = await store.getPhoto(env.DB, photoId);
  if (existing) return { photo: existing, reused: true, caption: captionFromNotes(existing) };

  // 1. Ficha: tiene que ser una fotografía y no estar generada con IA.
  const detail = (await api(env, `/v1/resources/${opts.id}`)).data as Json | undefined;
  if (!detail || typeof detail !== "object") throw new StockError("Magnific no devolvió la ficha de esa foto.");
  const reasons = notRealReasons(detail);
  if (reasons.length) {
    throw new StockError(
      `Foto ${opts.id} rechazada: ${reasons.join("; ")}. Solo se aceptan fotografías reales (sin IA). Elige otra.`
    );
  }

  // 2. Descarga (cuenta como una descarga de la cuenta del dueño).
  const dl = (await api(env, `/v1/resources/${opts.id}/download`, { image_size: DOWNLOAD_SIZE })).data as Json | undefined;
  if (dl?.prompt) throw new StockError(`Foto ${opts.id} rechazada: la descarga es de una imagen generada con IA.`);
  if (!dl?.url) throw new StockError("Magnific no devolvió el enlace de descarga.");
  const bytes = await fetchBytes(String(dl.url), MAX_BYTES);
  if (!bytes) throw new StockError("No se pudo descargar el archivo de Magnific (o pesa más de 8 MB).");
  const type = sniffImage(bytes);
  if (!type) throw new StockError("El archivo descargado no es una foto JPG, PNG ni WebP.");

  // 3. R2 + miniatura (la vista previa de Magnific, para ver_fotos).
  const base = `blog-stock-mg${opts.id}`;
  const key = `${base}.${type.ext}`;
  await env.MY_BUCKET.put(key, bytes, { httpMetadata: { contentType: type.mime } });
  const previewUrl = detail.preview?.url ? String(detail.preview.url) : "";
  if (previewUrl) {
    const thumb = await fetchBytes(previewUrl, MAX_THUMB_BYTES);
    if (thumb && sniffImage(thumb)?.ext === "jpg") {
      await env.MY_BUCKET.put(`${base}-thumb.jpg`, thumb, { httpMetadata: { contentType: "image/jpeg" } });
    }
  }

  const size = imageSize(bytes) || scaledSize(detail.dimensions);
  const author = detail.author?.name ? String(detail.author.name) : null;
  const caption = stockCaption(author);
  const pageUrl = detail.url ? String(detail.url) : null;
  const tags = Array.from(new Set(["referencial", "stock", ...opts.tags])).slice(0, 20);
  await store.insertPhoto(env.DB, {
    id: photoId,
    url: `${origin}/blog-photos/file/${key}`,
    r2Key: key,
    width: size?.width ?? null,
    height: size?.height ?? null,
    alt: opts.alt,
    tags,
    approved: true,
    notes:
      `Foto referencial de banco (Magnific${author ? `, autor: ${author}` : ""}${pageUrl ? `, ${pageUrl}` : ""}). ` +
      `No es un trabajo de Jandrea: solo para ambiente o contexto, nunca de portada ni para mostrar un producto. ` +
      `Pie de foto obligatorio: "${caption}".`,
    source: `magnific:${opts.id}`,
    takenAt: null,
  });
  const photo = await store.getPhoto(env.DB, photoId);
  if (!photo) throw new StockError("La foto se descargó pero no se pudo registrar. Reintenta.");
  return { photo, reused: false, caption };
}

/** Si el archivo no trae su tamaño, el de la ficha reducido al lado mayor de la descarga. */
function scaledSize(d: Json | undefined) {
  const w = Number(d?.width);
  const h = Number(d?.height);
  if (!(w > 0 && h > 0)) return null;
  const k = Math.min(1, 1500 / Math.max(w, h));
  return { width: Math.round(w * k), height: Math.round(h * k) };
}

function captionFromNotes(p: store.BlogPhoto) {
  const m = p.notes?.match(/Pie de foto obligatorio: "([^"]+)"/);
  return m ? m[1] : stockCaption(null);
}
