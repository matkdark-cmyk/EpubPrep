import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import JSZip from 'jszip';
import sharp from 'sharp';
import type { EpubBook, EpubCover, EpubReadError, ScanResult, SeriesStandard } from '../../src/types/epub.ts';

// Prevent libvips/sharp from caching file handles on Windows
sharp.cache(false);

type XmlNode = Record<string, unknown>;

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  isArray: (tagName) =>
    [
      'rootfile',
      'title',
      'creator',
      'description',
      'publisher',
      'date',
      'identifier',
      'language',
      'meta',
      'item',
      'itemref',
      'reference',
    ].includes(tagName),
});

function toArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function getText(node: unknown): string {
  if (typeof node === 'string') return node.trim();
  if (typeof node === 'number') return String(node);
  if (node && typeof node === 'object' && '#text' in node) {
    const raw = (node as XmlNode)['#text'];
    return typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : '';
  }
  return '';
}

function getAttr(node: unknown, attrName: string): string {
  if (!node || typeof node !== 'object') return '';
  const record = node as XmlNode;
  const direct = record[`@_${attrName}`];
  if (typeof direct === 'string') return direct.trim();
  // Fallback in case a prefixed attribute survived
  for (const [key, val] of Object.entries(record)) {
    if (key.startsWith('@_') && key.endsWith(`:${attrName}`) && typeof val === 'string') {
      return val.trim();
    }
  }
  return '';
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&laquo;/gi, '«')
    .replace(/&raquo;/gi, '»')
    .replace(/&hellip;/gi, '…')
    .replace(/&ldquo;|&rdquo;/gi, '"')
    .replace(/&lsquo;|&rsquo;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function cleanDescription(raw: string): string {
  if (!raw) return '';
  const withLineBreaks = raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');
  return decodeHtmlEntities(withLineBreaks)
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const SPANISH_SYNOPSIS_STOPWORDS = new Set([
  'el',
  'la',
  'los',
  'las',
  'del',
  'una',
  'uno',
  'unos',
  'unas',
  'con',
  'por',
  'para',
  'pero',
  'como',
  'mas',
  'más',
  'sobre',
  'entre',
  'hasta',
  'desde',
  'cuando',
  'donde',
  'quien',
  'anos',
  'años',
  'vida',
  'mundo',
  'historia',
  'despues',
  'después',
  'tambien',
  'también',
  'aunque',
  'todo',
  'todos',
  'esta',
  'este',
  'habia',
  'había',
  'hacia',
  'contra',
  'durante',
  'mismo',
  'su',
  'sus',
  'se',
  'al',
  'es',
  'son',
  'fue',
  'era',
]);

const ENGLISH_SYNOPSIS_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'that',
  'with',
  'from',
  'this',
  'his',
  'her',
  'their',
  'have',
  'has',
  'had',
  'not',
  'but',
  'what',
  'all',
  'were',
  'when',
  'there',
  'been',
  'into',
  'who',
  'will',
  'more',
  'about',
  'which',
  'after',
  'world',
  'story',
  'life',
  'years',
  'young',
  'between',
  'through',
  'against',
  'during',
  'before',
  'without',
  'around',
  'within',
  'while',
  'where',
  'would',
  'could',
]);

export function detectSynopsisLanguage(text: string): 'es' | 'en' | 'unknown' {
  const cleaned = (text ?? '').trim().toLowerCase();
  if (!cleaned) return 'unknown';

  const tokens = cleaned
    .replace(/[^a-záéíóúüñ\s]/gi, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  let esScore = 0;
  let enScore = 0;

  for (const token of tokens) {
    if (SPANISH_SYNOPSIS_STOPWORDS.has(token)) esScore += 1;
    if (ENGLISH_SYNOPSIS_STOPWORDS.has(token)) enScore += 1;
  }

  if (/[áéíóúñ¿¡]/i.test(cleaned)) {
    esScore += 2;
  }

  if (enScore >= 2 && enScore > esScore) return 'en';
  if (esScore >= 2 && esScore >= enScore) return 'es';
  return 'unknown';
}

export function isSynopsisContaminated(text: string): boolean {
  const trimmed = (text ?? '').trim();
  if (!trimmed) return false;

  if (
    /\b(?:epublibre|lectulandia|bajui|espamobi|exvagos|papyrefb2|z-library|zlibrary|anna'?s\s*archive|converted\s+by\s+calibre|calibre-ebook\.com|ebook\s+generado\s+con|sin\s+sinopsis\s+disponible|no\s+description\s+available|description\s+not\s+available|lorem\s+ipsum)\b/i.test(
      trimmed
    )
  ) {
    return true;
  }

  if (/(?:@page\s*\{|font-family\s*:|margin-bottom\s*:|text-indent\s*:|xmlns:\w+\s*=)/i.test(trimmed)) {
    return true;
  }

  if (/^(?:sinopsis|synopsis|resumen|pendiente|n\/a|none|unknown|null|undefined)[.:\s]*$/i.test(trimmed)) {
    return true;
  }

  return false;
}

export function isSpanishLanguageTag(lang: string | undefined | null, fallbackTitle?: string): boolean {
  const norm = (lang ?? '').trim().toLowerCase();
  if (norm === 'es' || norm.startsWith('es-') || norm.startsWith('es_') || norm === 'spa') {
    return true;
  }
  if (!norm && fallbackTitle && detectSynopsisLanguage(fallbackTitle) === 'es') {
    return true;
  }
  return false;
}

export function shouldRescueInternalSynopsis(
  description: string,
  bookLanguage: string,
  bookTitle?: string
): {
  shouldRescue: boolean;
  reason?: 'empty' | 'english_in_spanish_book' | 'contaminated';
} {
  const trimmed = (description ?? '').trim();
  if (!trimmed) {
    return { shouldRescue: true, reason: 'empty' };
  }
  if (isSynopsisContaminated(trimmed)) {
    return { shouldRescue: true, reason: 'contaminated' };
  }
  if (isSpanishLanguageTag(bookLanguage, bookTitle) && detectSynopsisLanguage(trimmed) === 'en') {
    return { shouldRescue: true, reason: 'english_in_spanish_book' };
  }
  return { shouldRescue: false };
}

export function extractCleanSynopsisFromXhtml(
  xhtml: string,
  options?: { bookTitle?: string; bookAuthor?: string }
): string {
  if (!xhtml || !xhtml.trim()) return '';

  // Remove XML/HTML comments, <head>, <style>, <script>, <svg>, and headings (<h1>..<h6>)
  let body = xhtml
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<h[1-6]\b[^>]*>[\s\S]*?<\/h[1-6]>/gi, '\n\n');

  // Turn block boundaries into paragraph breaks
  body = body
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|blockquote|section|article|tr)>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ');

  const decoded = decodeHtmlEntities(body).replace(/\r\n/g, '\n');
  const normTitle = (options?.bookTitle ?? '').trim().toLowerCase();
  const normAuthor = (options?.bookAuthor ?? '').trim().toLowerCase();

  const rawParagraphs = decoded
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const cleanParagraphs: string[] = [];
  for (const para of rawParagraphs) {
    const lower = para.toLowerCase();
    // Skip boilerplate headers
    if (
      /^(?:sinopsis|synopsis|resumen|argumento|contraportada|informaci[oó]n|acerca\s+de(?:l\s+libro)?|nota\s+editorial)[:.]?$/i.test(
        para
      )
    ) {
      continue;
    }
    // Skip technical/editorial credit lines commonly found in info.xhtml / sinopsis.xhtml
    if (
      /^(?:t[ií]tulo\s+original|editor\s+digital|aportaci[oó]n|correcci[oó]n|diseño\s+de\s+cubierta|traducci[oó]n|traductor|ilustraci[oó]n|epub\s+base|fecha\s+de\s+publicaci[oó]n|isbn|dep[oó]sito\s+legal|©|copyright|todos\s+los\s+derechos\s+reservados)\b/i.test(
        para
      )
    ) {
      continue;
    }
    // Skip piracy watermarks
    if (
      /\b(?:epublibre|lectulandia|bajui|espamobi|exvagos|papyrefb2|z-library|zlibrary|calibre-ebook\.com)\b/i.test(
        para
      )
    ) {
      continue;
    }
    if (normTitle && lower === normTitle) continue;
    if (normAuthor && lower === normAuthor) continue;

    cleanParagraphs.push(para);
  }

  return cleanParagraphs.join('\n\n').trim();
}

export async function extractInternalSynopsisFromZip(
  zip: JSZip,
  options?: { bookTitle?: string; bookAuthor?: string; bookLanguage?: string }
): Promise<string | null> {
  const candidates: Array<{ path: string; entry: JSZip.JSZipObject; priority: number }> = [];

  for (const [entryPath, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const normalizedPath = normalizeZipPath(entryPath);
    const baseName = path.posix.basename(normalizedPath);
    if (!/\.(?:xhtml|html|htm)$/i.test(baseName)) continue;

    const inTextDir = /(?:^|\/)text\//i.test(normalizedPath);
    if (/^(?:0*[_-]*)?(?:sinopsis|synopsis)(?:[_-]\d+)?\.(?:xhtml|html|htm)$/i.test(baseName)) {
      candidates.push({ path: normalizedPath, entry, priority: inTextDir ? 1 : 2 });
    } else if (
      /^(?:0*[_-]*)?(?:resumen|argumento|contraportada)(?:[_-]\d+)?\.(?:xhtml|html|htm)$/i.test(baseName)
    ) {
      candidates.push({ path: normalizedPath, entry, priority: inTextDir ? 3 : 4 });
    } else if (
      /^(?:0*[_-]*)?(?:info|informacion|cubierta_info)(?:[_-]\d+)?\.(?:xhtml|html|htm)$/i.test(baseName)
    ) {
      candidates.push({ path: normalizedPath, entry, priority: inTextDir ? 5 : 6 });
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.priority - b.priority || a.path.localeCompare(b.path));

  const requireSpanish = isSpanishLanguageTag(options?.bookLanguage, options?.bookTitle);

  for (const candidate of candidates) {
    try {
      const rawXhtml = await candidate.entry.async('string');
      const cleaned = extractCleanSynopsisFromXhtml(rawXhtml, {
        bookTitle: options?.bookTitle,
        bookAuthor: options?.bookAuthor,
      });
      if (cleaned.length < 25) continue;
      if (isSynopsisContaminated(cleaned)) continue;
      if (requireSpanish && detectSynopsisLanguage(cleaned) === 'en') continue;
      return cleaned;
    } catch {
      // Ignore unreadable XHTML entry and continue checking other candidates
    }
  }

  return null;
}

function normalizeZipPath(zipPath: string): string {
  const cleaned = zipPath.replace(/\\/g, '/').replace(/^\/+/, '');
  try {
    return decodeURIComponent(cleaned);
  } catch {
    return cleaned;
  }
}

function findZipEntry(zip: JSZip, targetPath: string): JSZip.JSZipObject | null {
  const normalized = normalizeZipPath(targetPath);
  const exact = zip.file(normalized);
  if (exact) return exact;

  const rawCleaned = targetPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const exactRaw = zip.file(rawCleaned);
  if (exactRaw) return exactRaw;

  const lowerTarget = normalized.toLowerCase();
  for (const [entryPath, entry] of Object.entries(zip.files)) {
    if (!entry.dir && normalizeZipPath(entryPath).toLowerCase() === lowerTarget) {
      return entry;
    }
  }
  return null;
}

function resolveRelativePath(baseFilePath: string, relativeHref: string): string {
  const baseDir = path.posix.dirname(normalizeZipPath(baseFilePath));
  const cleanHref = relativeHref.split('#')[0].split('?')[0];
  const decodedHref = normalizeZipPath(cleanHref);
  if (baseDir === '.' || baseDir === '') {
    return path.posix.normalize(decodedHref).replace(/^\/+/, '');
  }
  return path.posix.normalize(path.posix.join(baseDir, decodedHref)).replace(/^\/+/, '');
}

function inferMimeType(href: string, manifestMime: string, sharpFormat?: string): string {
  if (manifestMime && manifestMime.startsWith('image/')) {
    return manifestMime.toLowerCase();
  }
  if (sharpFormat) {
    if (sharpFormat === 'jpeg' || sharpFormat === 'jpg') return 'image/jpeg';
    if (sharpFormat === 'png') return 'image/png';
    if (sharpFormat === 'webp') return 'image/webp';
    if (sharpFormat === 'gif') return 'image/gif';
    if (sharpFormat === 'svg') return 'image/svg+xml';
  }
  const ext = path.posix.extname(href).toLowerCase();
  switch (ext) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.svg':
      return 'image/svg+xml';
    default:
      return 'image/jpeg';
  }
}

const UNVERIFIED_EXTERNAL_ID_PATTERN =
  /^(?:urn:)?(?:calibre|uuid|kobo|google|amazon|goodreads|mobi-asin)\b/i;

function extractIsbn(identifiers: unknown[]): string {
  const isbnCandidates: string[] = [];
  const fallbackCandidates: string[] = [];

  for (const node of identifiers) {
    const rawValue = getText(node);
    if (!rawValue) continue;
    const scheme = getAttr(node, 'scheme').toLowerCase();
    const idAttr = getAttr(node, 'id').toLowerCase();

    if (
      UNVERIFIED_EXTERNAL_ID_PATTERN.test(rawValue) ||
      UNVERIFIED_EXTERNAL_ID_PATTERN.test(scheme) ||
      /\b(?:calibre|uuid|kobo|google|amazon|goodreads|mobi-asin)\b/i.test(idAttr)
    ) {
      continue;
    }

    const stripped = rawValue.replace(/^urn:isbn:/i, '').trim();
    const digitsOnly = stripped.replace(/[-\s]/g, '');

    if (
      (scheme.includes('isbn') || idAttr.includes('isbn') || /^urn:isbn:/i.test(rawValue)) &&
      /^(97[89]\d{10}|\d{9}[\dXx])$/.test(digitsOnly)
    ) {
      isbnCandidates.push(stripped);
    } else if (/^(97[89]\d{10}|\d{9}[\dXx])$/.test(digitsOnly)) {
      fallbackCandidates.push(stripped);
    }
  }

  return isbnCandidates[0] ?? fallbackCandidates[0] ?? '';
}

function extractTitle(titles: unknown[], refinesById: Map<string, XmlNode[]>): string {
  if (titles.length === 0) return '';
  if (titles.length === 1) return getText(titles[0]);

  for (const titleNode of titles) {
    const id = getAttr(titleNode, 'id');
    if (id) {
      const refinements = refinesById.get(id) ?? [];
      const isMain = refinements.some(
        (m) => getAttr(m, 'property') === 'title-type' && getText(m).toLowerCase() === 'main'
      );
      if (isMain) {
        const text = getText(titleNode);
        if (text) return text;
      }
    }
  }

  for (const titleNode of titles) {
    const text = getText(titleNode);
    if (text) return text;
  }
  return '';
}

function extractAuthors(creators: unknown[], refinesById: Map<string, XmlNode[]>): string[] {
  const taggedAuthors: string[] = [];
  const allCreators: string[] = [];

  for (const creatorNode of creators) {
    const name = getText(creatorNode);
    if (!name) continue;
    allCreators.push(name);

    const directRole = getAttr(creatorNode, 'role').toLowerCase();
    const id = getAttr(creatorNode, 'id');
    const refinements = id ? refinesById.get(id) ?? [] : [];
    const refinedRole = refinements
      .find((m) => getAttr(m, 'property') === 'role')
      ? getText(refinements.find((m) => getAttr(m, 'property') === 'role')).toLowerCase()
      : '';

    const role = directRole || refinedRole;
    if (role === 'aut' || role === 'author') {
      taggedAuthors.push(name);
    }
  }

  const chosen = taggedAuthors.length > 0 ? taggedAuthors : allCreators;
  return Array.from(new Set(chosen));
}

function extractDate(dates: unknown[]): string {
  if (dates.length === 0) return '';
  for (const dateNode of dates) {
    const event = getAttr(dateNode, 'event').toLowerCase();
    if (event === 'publication' || event === 'original-publication') {
      const value = getText(dateNode);
      if (value) return value;
    }
  }
  for (const dateNode of dates) {
    const value = getText(dateNode);
    if (value) return value;
  }
  return '';
}

function extractSeries(
  metas: XmlNode[],
  refinesById: Map<string, XmlNode[]>
): { series: string | null; seriesIndex: string | null; seriesSource: SeriesStandard } {
  // EPUB 3: belongs-to-collection + collection-type="series" + group-position
  const epub3Candidates: Array<{ name: string; index: string | null; isExplicitSeries: boolean }> = [];

  for (const meta of metas) {
    const property = getAttr(meta, 'property').toLowerCase();
    if (property === 'belongs-to-collection') {
      const name = getText(meta);
      if (!name) continue;
      const id = getAttr(meta, 'id');
      const refinements = id ? refinesById.get(id) ?? [] : [];

      const typeNode = refinements.find(
        (m) => getAttr(m, 'property').toLowerCase() === 'collection-type'
      );
      const collectionType = typeNode ? getText(typeNode).toLowerCase() : '';
      const positionNode = refinements.find(
        (m) => getAttr(m, 'property').toLowerCase() === 'group-position'
      );
      const groupPosition = positionNode ? getText(positionNode) : null;

      epub3Candidates.push({
        name,
        index: groupPosition || null,
        isExplicitSeries: collectionType === 'series',
      });
    }
  }

  const epub3Selected =
    epub3Candidates.find((c) => c.isExplicitSeries) ?? epub3Candidates[0] ?? null;

  // EPUB 2: calibre:series & calibre:series_index
  let epub2Series: string | null = null;
  let epub2Index: string | null = null;

  for (const meta of metas) {
    const name = getAttr(meta, 'name').toLowerCase();
    const content = getAttr(meta, 'content') || getText(meta);
    if (name === 'calibre:series' && content) {
      epub2Series = content;
    } else if (name === 'calibre:series_index' && content) {
      epub2Index = content;
    }
  }

  const hasEpub3 = Boolean(epub3Selected?.name);
  const hasEpub2 = Boolean(epub2Series);

  if (hasEpub3 && hasEpub2) {
    return {
      series: epub3Selected!.name,
      seriesIndex: epub3Selected!.index ?? epub2Index,
      seriesSource: 'both',
    };
  }
  if (hasEpub3) {
    return {
      series: epub3Selected!.name,
      seriesIndex: epub3Selected!.index,
      seriesSource: 'epub3',
    };
  }
  if (hasEpub2) {
    return {
      series: epub2Series,
      seriesIndex: epub2Index,
      seriesSource: 'epub2',
    };
  }
  return {
    series: null,
    seriesIndex: null,
    seriesSource: null,
  };
}

async function resolveCoverItem(
  zip: JSZip,
  opfPath: string,
  metas: XmlNode[],
  manifestItems: XmlNode[],
  guideRefs: XmlNode[]
): Promise<{ href: string; mimeType: string; entry: JSZip.JSZipObject } | null> {
  const byId = new Map<string, XmlNode>();
  for (const item of manifestItems) {
    const id = getAttr(item, 'id');
    if (id) byId.set(id, item);
  }

  const tryManifestItem = (
    item: XmlNode | undefined
  ): { href: string; mimeType: string; entry: JSZip.JSZipObject } | null => {
    if (!item) return null;
    const href = getAttr(item, 'href');
    if (!href) return null;
    const mimeType = getAttr(item, 'media-type').toLowerCase();
    const fullPath = resolveRelativePath(opfPath, href);
    const entry = findZipEntry(zip, fullPath);
    if (!entry) return null;
    if (mimeType && !mimeType.startsWith('image/')) {
      return null;
    }
    return { href: fullPath, mimeType, entry };
  };

  // Strategy 1: EPUB 3 properties="cover-image"
  for (const item of manifestItems) {
    const properties = getAttr(item, 'properties');
    if (/\bcover-image\b/i.test(properties)) {
      const found = tryManifestItem(item);
      if (found) return found;
    }
  }

  // Strategy 2: EPUB 2 <meta name="cover" content="item-id" />
  for (const meta of metas) {
    if (getAttr(meta, 'name').toLowerCase() === 'cover') {
      const coverRef = getAttr(meta, 'content') || getText(meta);
      if (!coverRef) continue;
      const byManifestId = tryManifestItem(byId.get(coverRef));
      if (byManifestId) return byManifestId;

      // Some broken EPUBs put an href directly in content
      const directPath = resolveRelativePath(opfPath, coverRef);
      const directEntry = findZipEntry(zip, directPath);
      if (directEntry && /\.(jpe?g|png|webp|gif|svg)$/i.test(directPath)) {
        return { href: directPath, mimeType: '', entry: directEntry };
      }
    }
  }

  // Strategy 3: Manifest image item with "cover" or "portada" in id/href
  for (const item of manifestItems) {
    const mimeType = getAttr(item, 'media-type').toLowerCase();
    if (!mimeType.startsWith('image/')) continue;
    const id = getAttr(item, 'id').toLowerCase();
    const href = getAttr(item, 'href').toLowerCase();
    if (id.includes('cover') || id.includes('portada') || href.includes('cover') || href.includes('portada')) {
      const found = tryManifestItem(item);
      if (found) return found;
    }
  }

  // Strategy 4: <guide><reference type="cover" href="..." /></guide> (image or XHTML wrapper)
  for (const ref of guideRefs) {
    if (getAttr(ref, 'type').toLowerCase() !== 'cover') continue;
    const href = getAttr(ref, 'href');
    if (!href) continue;
    const fullPath = resolveRelativePath(opfPath, href);
    const entry = findZipEntry(zip, fullPath);
    if (!entry) continue;

    if (/\.(jpe?g|png|webp|gif|svg)$/i.test(fullPath)) {
      return { href: fullPath, mimeType: '', entry };
    }

    // Parse XHTML cover page to locate embedded <img src="..."> or SVG <image xlink:href="...">
    if (/\.(x?html?|xml)$/i.test(fullPath)) {
      const xhtml = await entry.async('string');
      const imgMatch =
        xhtml.match(/<img[^>]+src=["']([^"']+)["']/i) ??
        xhtml.match(/<image[^>]+(?:xlink:)?href=["']([^"']+)["']/i);
      if (imgMatch?.[1]) {
        const imgFullPath = resolveRelativePath(fullPath, imgMatch[1]);
        const imgEntry = findZipEntry(zip, imgFullPath);
        if (imgEntry) {
          return { href: imgFullPath, mimeType: '', entry: imgEntry };
        }
      }
    }
  }

  return null;
}

async function readImageDimensions(
  buffer: Buffer
): Promise<{ width: number | null; height: number | null; format?: string }> {
  try {
    const metadata = await sharp(buffer).metadata();
    return {
      width: typeof metadata.width === 'number' ? metadata.width : null,
      height: typeof metadata.height === 'number' ? metadata.height : null,
      format: metadata.format,
    };
  } catch {
    return { width: null, height: null };
  }
}

export async function parseEpubBuffer(
  buffer: Buffer,
  source: { filePath: string; fileName?: string }
): Promise<EpubBook> {
  const filePath = source.filePath;
  const fileName = source.fileName ?? path.basename(filePath);
  const warnings: string[] = [];

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch (error) {
    throw new Error(
      `El archivo no es un contenedor ZIP/EPUB válido (${error instanceof Error ? error.message : 'error de lectura'}).`
    );
  }

  // 1. Parse META-INF/container.xml to locate OPF
  let opfPath = '';
  const containerEntry = findZipEntry(zip, 'META-INF/container.xml');
  if (containerEntry) {
    try {
      const containerXml = await containerEntry.async('string');
      const containerParsed = xmlParser.parse(containerXml) as XmlNode;
      const container = containerParsed.container as XmlNode | undefined;
      const rootfiles = container?.rootfiles as XmlNode | undefined;
      const rootfileList = toArray(rootfiles?.rootfile as XmlNode | XmlNode[] | undefined);
      const preferredRootfile =
        rootfileList.find(
          (rf) => getAttr(rf, 'media-type').toLowerCase() === 'application/oebps-package+xml'
        ) ?? rootfileList[0];
      opfPath = getAttr(preferredRootfile, 'full-path');
    } catch {
      warnings.push('No se pudo parsear META-INF/container.xml; se buscó el archivo OPF directamente.');
    }
  } else {
    warnings.push('Falta META-INF/container.xml; se buscó el archivo OPF directamente.');
  }

  let opfEntry = opfPath ? findZipEntry(zip, opfPath) : null;
  if (!opfEntry) {
    const fallbackOpf = Object.entries(zip.files).find(
      ([entryName, entry]) => !entry.dir && entryName.toLowerCase().endsWith('.opf')
    );
    if (fallbackOpf) {
      opfPath = fallbackOpf[0];
      opfEntry = fallbackOpf[1];
    }
  }

  if (!opfEntry) {
    throw new Error('No se encontró ningún archivo .opf válido dentro del EPUB.');
  }

  // 2. Parse OPF
  const opfXml = await opfEntry.async('string');
  let opfParsed: XmlNode;
  try {
    opfParsed = xmlParser.parse(opfXml) as XmlNode;
  } catch (error) {
    throw new Error(
      `El archivo OPF está dañado o mal formado (${error instanceof Error ? error.message : 'XML inválido'}).`
    );
  }

  const pkg = (opfParsed.package ?? {}) as XmlNode;
  const epubVersion = getAttr(pkg, 'version') || '2.0';
  const metadata = (pkg.metadata ?? {}) as XmlNode;
  const manifest = (pkg.manifest ?? {}) as XmlNode;
  const guide = (pkg.guide ?? {}) as XmlNode;

  const metas = toArray(metadata.meta as XmlNode | XmlNode[] | undefined);
  const manifestItems = toArray(manifest.item as XmlNode | XmlNode[] | undefined);
  const guideRefs = toArray(guide.reference as XmlNode | XmlNode[] | undefined);

  // Build refines map for EPUB 3 metadata refinements (refines="#some-id")
  const refinesById = new Map<string, XmlNode[]>();
  for (const meta of metas) {
    const refines = getAttr(meta, 'refines');
    if (refines.startsWith('#')) {
      const targetId = refines.slice(1);
      const list = refinesById.get(targetId) ?? [];
      list.push(meta);
      refinesById.set(targetId, list);
    }
  }

  const titles = toArray(metadata.title as unknown | unknown[]);
  const creators = toArray(metadata.creator as unknown | unknown[]);
  const descriptions = toArray(metadata.description as unknown | unknown[]);
  const publishers = toArray(metadata.publisher as unknown | unknown[]);
  const dates = toArray(metadata.date as unknown | unknown[]);
  const identifiers = toArray(metadata.identifier as unknown | unknown[]);
  const languages = toArray(metadata.language as unknown | unknown[]);

  const title = extractTitle(titles, refinesById);
  if (!title) warnings.push('Sin título en metadatos OPF');

  const authors = extractAuthors(creators, refinesById);
  if (authors.length === 0) warnings.push('Sin autor en metadatos OPF');

  const { series, seriesIndex, seriesSource } = extractSeries(metas, refinesById);

  const rawDescription = descriptions.map(getText).find(Boolean) ?? '';
  let description = cleanDescription(rawDescription);
  const publisher = publishers.map(getText).find(Boolean) ?? '';
  const date = extractDate(dates);
  const isbn = extractIsbn(identifiers);
  const language = languages.map(getText).find(Boolean) ?? '';

  const rescueCheck = shouldRescueInternalSynopsis(description, language, title);
  if (rescueCheck.shouldRescue) {
    const rescuedSynopsis = await extractInternalSynopsisFromZip(zip, {
      bookTitle: title,
      bookAuthor: authors[0] ?? '',
      bookLanguage: language,
    });
    if (rescuedSynopsis) {
      description = rescuedSynopsis;
    } else if (
      rescueCheck.reason === 'contaminated' ||
      rescueCheck.reason === 'english_in_spanish_book'
    ) {
      description = '';
    }
  }

  // 3. Extract cover image and measure real pixel dimensions + size
  let cover: EpubCover | null = null;
  const resolvedCover = await resolveCoverItem(zip, opfPath, metas, manifestItems, guideRefs);
  if (resolvedCover) {
    try {
      const coverBuffer = await resolvedCover.entry.async('nodebuffer');
      const { width, height, format } = await readImageDimensions(coverBuffer);
      const mimeType = inferMimeType(resolvedCover.href, resolvedCover.mimeType, format);
      const sizeBytes = coverBuffer.byteLength;
      const sizeKb = Math.round((sizeBytes / 1024) * 10) / 10;
      const dataUrl = `data:${mimeType};base64,${coverBuffer.toString('base64')}`;

      cover = {
        dataUrl,
        mimeType,
        width,
        height,
        sizeBytes,
        sizeKb,
        href: resolvedCover.href,
      };
    } catch {
      warnings.push('No se pudo extraer la imagen de portada');
    }
  } else {
    warnings.push('Sin portada incrustada');
  }

  const spine = (pkg.spine ?? {}) as XmlNode;
  const spineRefs = toArray(spine.itemref as XmlNode | XmlNode[] | undefined);
  const manifestById = new Map<string, XmlNode>();
  for (const item of manifestItems) {
    const itemId = getAttr(item, 'id');
    if (itemId) manifestById.set(itemId, item);
  }

  let validChapterCount = 0;
  for (const ref of spineRefs) {
    const idref = getAttr(ref, 'idref');
    const manifestItem = idref ? manifestById.get(idref) : undefined;
    const href = manifestItem ? getAttr(manifestItem, 'href') : '';
    if (!href) continue;
    const zipTarget = resolveRelativePath(opfPath, href);
    const entry = findZipEntry(zip, zipTarget);
    if (entry) {
      validChapterCount += 1;
    }
  }
  if (validChapterCount === 0) {
    const htmlEntries = Object.entries(zip.files).filter(
      ([entryPath, entry]) =>
        !entry.dir && /\.(?:xhtml|html|htm)$/i.test(entryPath)
    );
    if (htmlEntries.length === 0) {
      warnings.push('Sin capítulos válidos en el EPUB');
    }
  }

  const id = crypto.createHash('sha1').update(filePath).digest('hex').slice(0, 16);

  return {
    id,
    filePath,
    fileName,
    fileSizeBytes: buffer.byteLength,
    opfPath: normalizeZipPath(opfPath),
    epubVersion,
    title,
    authors,
    authorDisplay: authors.join(', '),
    series,
    seriesIndex,
    seriesSource,
    description,
    publisher,
    date,
    isbn,
    language,
    cover,
    warnings,
  };
}

export async function readEpubFile(filePath: string): Promise<EpubBook> {
  const resolvedPath = path.resolve(filePath);
  const handle = await fs.open(resolvedPath, 'r');
  let buffer: Buffer;
  try {
    buffer = await handle.readFile();
  } finally {
    await handle.close();
  }
  return parseEpubBuffer(buffer, {
    filePath: resolvedPath,
    fileName: path.basename(resolvedPath),
  });
}

async function walkDirectory(dirPath: string, collected: Set<string>): Promise<void> {
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      await walkDirectory(fullPath, collected);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.epub')) {
      collected.add(path.resolve(fullPath));
    }
  }
}

export async function collectEpubFiles(inputPaths: string[]): Promise<string[]> {
  const collected = new Set<string>();

  for (const rawPath of inputPaths) {
    if (!rawPath || typeof rawPath !== 'string') continue;
    const resolved = path.resolve(rawPath);
    try {
      const stat = await fs.stat(resolved);
      if (stat.isDirectory()) {
        await walkDirectory(resolved, collected);
      } else if (stat.isFile() && resolved.toLowerCase().endsWith('.epub')) {
        collected.add(resolved);
      }
    } catch {
      // Ignore unreachable paths cleanly
    }
  }

  return Array.from(collected).sort((a, b) => a.localeCompare(b, 'es'));
}

export async function scanEpubPaths(inputPaths: string[]): Promise<ScanResult> {
  const epubFiles = await collectEpubFiles(inputPaths);
  const books: EpubBook[] = [];
  const errors: EpubReadError[] = [];

  for (const epubFile of epubFiles) {
    try {
      const book = await readEpubFile(epubFile);
      books.push(book);
    } catch (error) {
      errors.push({
        filePath: epubFile,
        fileName: path.basename(epubFile),
        message: error instanceof Error ? error.message : 'Error desconocido al leer el EPUB.',
      });
    }
  }

  return {
    books,
    errors,
    totalFound: epubFiles.length,
  };
}
