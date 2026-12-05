/**
 * Lectura del Markdown de los artículos del blog (subconjunto que dibuja el
 * frontend en components/blog/ArticleBody.tsx, con su propio parser en
 * jandrea/lib/blogMarkdown.ts). Aquí solo se extrae lo necesario para validar:
 * títulos, fotos, enlaces, bloques de productos y el recuento de palabras.
 *
 * Sintaxis admitida (la misma que explica la guía de redacción, src/mcp/guide.ts):
 *   ## Título de sección          ### Subtítulo
 *   párrafos separados por una línea en blanco
 *   **negrita**  *cursiva*  [texto](/ruta-interna)
 *   - viñetas                      1. pasos numerados
 *   ![descripción](https://… "pie de foto opcional")   (sola en su línea)
 *   > **Consejo:** texto           (recuadro destacado)
 *   | tabla | con | barras |       (primera fila = encabezados, luego |---|)
 *   [[productos: slug-1, slug-2, slug-3]]   (tarjetas de productos del catálogo)
 */

export interface MdImage {
  alt: string;
  url: string;
  caption: string | null;
  line: number;
}

export interface MdLink {
  text: string;
  href: string;
}

export interface MdHeading {
  level: number;
  text: string;
  line: number;
}

const IMAGE_LINE = /^!\[([^\]]*)\]\(\s*(\S+?)(?:\s+"([^"]*)")?\s*\)\s*$/;
const PRODUCTS_LINE = /^\[\[\s*productos\s*:\s*([^\]]*)\]\]\s*$/i;
const HEADING_LINE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const LINK = /(^|[^!])\[([^\]]+)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
/** Cualquier etiqueta HTML: el cuerpo es Markdown puro. */
const RAW_HTML = /<\/?[a-z][a-z0-9-]*(\s[^>]*)?\/?>/i;

export function lines(body: string): string[] {
  return body.replace(/\r\n?/g, "\n").split("\n");
}

export function images(body: string): MdImage[] {
  const out: MdImage[] = [];
  lines(body).forEach((raw, i) => {
    const m = raw.trim().match(IMAGE_LINE);
    if (m) out.push({ alt: m[1].trim(), url: m[2], caption: m[3]?.trim() || null, line: i + 1 });
  });
  return out;
}

/** Imágenes escritas dentro de un párrafo (no admitidas: deben ir solas en su línea). */
export function inlineImages(body: string): number {
  return lines(body).filter((l) => /!\[[^\]]*\]\(/.test(l) && !IMAGE_LINE.test(l.trim())).length;
}

export function links(body: string): MdLink[] {
  const out: MdLink[] = [];
  for (const raw of lines(body)) {
    if (IMAGE_LINE.test(raw.trim())) continue;
    for (const m of raw.matchAll(LINK)) out.push({ text: m[2].trim(), href: m[3] });
  }
  return out;
}

export function headings(body: string): MdHeading[] {
  const out: MdHeading[] = [];
  lines(body).forEach((raw, i) => {
    const m = raw.match(HEADING_LINE);
    if (m) out.push({ level: m[1].length, text: m[2].trim(), line: i + 1 });
  });
  return out;
}

/** Slugs de todos los bloques [[productos: …]] del cuerpo. */
export function productBlocks(body: string): string[][] {
  const out: string[][] = [];
  for (const raw of lines(body)) {
    const m = raw.trim().match(PRODUCTS_LINE);
    if (m) out.push(m[1].split(",").map((s) => s.trim()).filter(Boolean));
  }
  return out;
}

export function hasRawHtml(body: string): boolean {
  return RAW_HTML.test(body);
}

/** Texto visible del cuerpo, sin sintaxis Markdown, fotos ni bloques de productos. */
export function plainText(body: string): string {
  return lines(body)
    .filter((l) => !IMAGE_LINE.test(l.trim()) && !PRODUCTS_LINE.test(l.trim()))
    .filter((l) => !/^\s*\|?\s*:?-{3,}/.test(l)) // separador de tablas
    .map((l) =>
      l
        .replace(LINK, (_m, pre, text) => `${pre}${text}`)
        .replace(/^#{1,6}\s+/, "")
        .replace(/^\s*>\s?/, "")
        .replace(/^\s*(?:[-*+]|\d+\.)\s+/, "")
        .replace(/[*_`|]/g, " ")
    )
    .join("\n");
}

export function countWords(text: string): number {
  return (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length;
}

/** Las primeras `n` palabras del texto visible (para comprobar la palabra clave al inicio). */
export function firstWords(body: string, n: number): string {
  const words = plainText(body).match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || [];
  return words.slice(0, n).join(" ");
}

/** Minúsculas y sin tildes, para comparar palabras clave. */
export function fold(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
}

/** Mismo algoritmo que jandrea/lib/slug.js (`formatWords`): URLs de productos y categorías. */
export function formatWords(text: unknown): string {
  return String(text ?? "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}
