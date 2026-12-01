import fs from 'node:fs/promises';
import path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import JSZip from 'jszip';

export type EpubInternalReadMode = 'structural' | 'excerpt';

export const MAX_EXCERPT_CHARS = 4500;

export interface EpubTocEntry {
  title: string;
  href?: string;
  level: number;
}

export interface EpubStructuralInternals {
  filePath: string;
  fileName: string;
  mode: 'structural';
  opfPath: string;
  contentOpf: string;
  tocSourcePath: string | null;
  tocRaw: string;
  tocEntries: EpubTocEntry[];
  sinopsisPath: string | null;
  sinopsis: string;
  infoPath: string | null;
  info: string;
  portadillaPath: string | null;
  portadilla: string;
  chapterTitles: string[];
}

export interface EpubExcerptInternals {
  filePath: string;
  fileName: string;
  mode: 'excerpt';
  opfPath: string;
  sinopsisPath: string | null;
  sinopsis: string;
  excerptText: string;
  charCount: number;
  truncated: boolean;
  chaptersSampled: string[];
  chapterTitles: string[];
}

export type EpubInternalsResult = EpubStructuralInternals | EpubExcerptInternals;

type XmlNode = Record<string, unknown>;

interface ManifestItem {
  id: string;
  href: string;
  resolvedPath: string;
  mediaType: string;
  properties: string;
}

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
      'navPoint',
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
  for (const [key, val] of Object.entries(record)) {
    if (key.startsWith('@_') && key.endsWith(`:${attrName}`) && typeof val === 'string') {
      return val.trim();
    }
  }
  return '';
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  mdash: '—',
  ndash: '–',
  laquo: '«',
  raquo: '»',
  hellip: '…',
  ldquo: '"',
  rdquo: '"',
  lsquo: "'",
  rsquo: "'",
  iexcl: '¡',
  iquest: '¿',
  ordf: 'ª',
  ordm: 'º',
  deg: '°',
  copy: '©',
  reg: '®',
  euro: '€',
  aacute: 'á',
  eacute: 'é',
  iacute: 'í',
  oacute: 'ó',
  uacute: 'ú',
  ntilde: 'ñ',
  uuml: 'ü',
  Aacute: 'Á',
  Eacute: 'É',
  Iacute: 'Í',
  Oacute: 'Ó',
  Uacute: 'Ú',
  Ntilde: 'Ñ',
  Uuml: 'Ü',
};

export function decodeHtmlEntities(input: string): string {
  if (!input) return '';
  return input
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&([a-zA-Z]+);/g, (full, name: string) => {
      if (name in NAMED_HTML_ENTITIES) {
        return NAMED_HTML_ENTITIES[name];
      }
      const lower = name.toLowerCase();
      if (lower in NAMED_HTML_ENTITIES) {
        return NAMED_HTML_ENTITIES[lower];
      }
      return full;
    });
}

export function stripHtmlToPlainText(rawHtml: string): string {
  if (!rawHtml) return '';

  const withoutNonTextBlocks = rawHtml
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ');

  const withBreaks = withoutNonTextBlocks
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|blockquote|section|article|tr|header|footer)>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ');

  const decoded = decodeHtmlEntities(withBreaks);

  return decoded
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normalizeZipPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+/, '');
}

function stripFragment(href: string): string {
  const hashIndex = href.indexOf('#');
  const queryIndex = href.indexOf('?');
  let end = href.length;
  if (hashIndex !== -1) end = Math.min(end, hashIndex);
  if (queryIndex !== -1) end = Math.min(end, queryIndex);
  return href.slice(0, end);
}

function resolveZipRelativePath(baseFilePath: string, relativeHref: string): string {
  const cleanHref = stripFragment(
    (() => {
      try {
        return decodeURIComponent(relativeHref);
      } catch {
        return relativeHref;
      }
    })(),
  );
  if (!cleanHref) return '';
  const baseDir = path.posix.dirname(normalizeZipPath(baseFilePath));
  const joined = baseDir === '.' ? cleanHref : path.posix.join(baseDir, cleanHref);
  return normalizeZipPath(joined);
}

function findZipFileCaseInsensitive(zip: JSZip, targetPath: string): JSZip.JSZipObject | null {
  const normalized = normalizeZipPath(targetPath);
  if (!normalized) return null;

  const direct = zip.file(normalized);
  if (direct && !direct.dir) return direct;

  const lowerTarget = normalized.toLowerCase();
  for (const [entryName, entry] of Object.entries(zip.files)) {
    if (!entry.dir && normalizeZipPath(entryName).toLowerCase() === lowerTarget) {
      return entry;
    }
  }
  return null;
}

async function resolveOpfPath(zip: JSZip): Promise<string> {
  const containerEntry = findZipFileCaseInsensitive(zip, 'META-INF/container.xml');
  if (containerEntry) {
    try {
      const containerXml = await containerEntry.async('text');
      const parsed = xmlParser.parse(containerXml) as XmlNode;
      const container = (parsed.container ?? {}) as XmlNode;
      const rootfiles = (container.rootfiles ?? {}) as XmlNode;
      const rootfileList = toArray(rootfiles.rootfile);
      for (const rf of rootfileList) {
        const fullPath = getAttr(rf, 'full-path');
        if (fullPath && findZipFileCaseInsensitive(zip, fullPath)) {
          return normalizeZipPath(fullPath);
        }
      }
    } catch {
      // Fallback to scanning .opf below
    }
  }

  for (const [entryName, entry] of Object.entries(zip.files)) {
    if (!entry.dir && entryName.toLowerCase().endsWith('.opf')) {
      return normalizeZipPath(entryName);
    }
  }

  throw new Error('No se encontró el archivo content.opf dentro del EPUB.');
}

function parseManifestAndSpine(
  opfXml: string,
  opfPath: string,
): {
  manifestItems: ManifestItem[];
  manifestById: Map<string, ManifestItem>;
  spineItems: ManifestItem[];
  ncxId: string;
  opfDescription: string;
} {
  const parsed = xmlParser.parse(opfXml) as XmlNode;
  const pkg = (parsed.package ?? {}) as XmlNode;
  const metadata = (pkg.metadata ?? {}) as XmlNode;
  const manifestNode = (pkg.manifest ?? {}) as XmlNode;
  const spineNode = (pkg.spine ?? {}) as XmlNode;

  const descriptions = toArray(metadata.description)
    .map(getText)
    .filter(Boolean);
  const opfDescription = descriptions.length > 0 ? stripHtmlToPlainText(descriptions[0]) : '';

  const manifestItems: ManifestItem[] = [];
  const manifestById = new Map<string, ManifestItem>();

  for (const rawItem of toArray(manifestNode.item)) {
    const id = getAttr(rawItem, 'id');
    const href = getAttr(rawItem, 'href');
    const mediaType = getAttr(rawItem, 'media-type');
    const properties = getAttr(rawItem, 'properties');
    if (!href) continue;
    const resolvedPath = resolveZipRelativePath(opfPath, href);
    const item: ManifestItem = {
      id,
      href,
      resolvedPath,
      mediaType,
      properties,
    };
    manifestItems.push(item);
    if (id) {
      manifestById.set(id, item);
    }
  }

  const spineItems: ManifestItem[] = [];
  for (const rawItemRef of toArray(spineNode.itemref)) {
    const idref = getAttr(rawItemRef, 'idref');
    if (!idref) continue;
    const target = manifestById.get(idref);
    if (target) {
      spineItems.push(target);
    }
  }

  const ncxId = getAttr(spineNode, 'toc');

  return {
    manifestItems,
    manifestById,
    spineItems,
    ncxId,
    opfDescription,
  };
}

function findInternalXhtmlPath(
  zip: JSZip,
  manifestItems: ManifestItem[],
  stemPatterns: RegExp[],
): string | null {
  const htmlExtRegex = /\.(xhtml|html|htm|xml)$/i;

  for (const pattern of stemPatterns) {
    for (const item of manifestItems) {
      const baseName = path.posix.basename(item.resolvedPath);
      if (!htmlExtRegex.test(baseName)) continue;
      const stem = baseName.replace(htmlExtRegex, '');
      if (pattern.test(stem) && findZipFileCaseInsensitive(zip, item.resolvedPath)) {
        return item.resolvedPath;
      }
    }

    for (const [entryName, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      const normalized = normalizeZipPath(entryName);
      const baseName = path.posix.basename(normalized);
      if (!htmlExtRegex.test(baseName)) continue;
      const stem = baseName.replace(htmlExtRegex, '');
      if (pattern.test(stem)) {
        return normalized;
      }
    }
  }

  return null;
}

function parseNcxNavPoints(navPoints: unknown[], level = 1): EpubTocEntry[] {
  const entries: EpubTocEntry[] = [];
  for (const np of toArray(navPoints)) {
    if (!np || typeof np !== 'object') continue;
    const record = np as XmlNode;
    const navLabel = (record.navLabel ?? {}) as XmlNode;
    const rawTitle = getText(navLabel.text);
    const title = decodeHtmlEntities(rawTitle).replace(/\s+/g, ' ').trim();
    const contentNode = record.content;
    const href = getAttr(contentNode, 'src') || undefined;

    if (title) {
      entries.push({ title, href, level });
    }

    if (record.navPoint) {
      entries.push(...parseNcxNavPoints(toArray(record.navPoint), level + 1));
    }
  }
  return entries;
}

function parseNavXhtmlEntries(navHtml: string): EpubTocEntry[] {
  const entries: EpubTocEntry[] = [];
  const tocNavMatch =
    navHtml.match(/<nav\b[^>]*(?:epub:type|type|role)\s*=\s*["'][^"']*toc[^"']*["'][^>]*>([\s\S]*?)<\/nav>/i) ??
    navHtml.match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/i);

  const scopeHtml = tocNavMatch ? tocNavMatch[1] : navHtml;
  const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null = anchorRegex.exec(scopeHtml);

  while (match !== null) {
    const attrs = match[1] ?? '';
    const innerHtml = match[2] ?? '';
    const hrefMatch = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i);
    const href = hrefMatch ? decodeHtmlEntities(hrefMatch[1].trim()) : undefined;
    const title = stripHtmlToPlainText(innerHtml).replace(/\s+/g, ' ').trim();
    if (title) {
      entries.push({
        title,
        href,
        level: 1,
      });
    }
    match = anchorRegex.exec(scopeHtml);
  }

  return entries;
}

async function extractTableOfContents(
  zip: JSZip,
  manifestItems: ManifestItem[],
  manifestById: Map<string, ManifestItem>,
  ncxId: string,
): Promise<{
  tocSourcePath: string | null;
  tocRaw: string;
  tocEntries: EpubTocEntry[];
}> {
  // 1. Check EPUB 3 nav document first, or EPUB 2 NCX
  let navItem: ManifestItem | undefined = manifestItems.find((item) =>
    item.properties
      .toLowerCase()
      .split(/\s+/)
      .includes('nav'),
  );

  let ncxItem: ManifestItem | undefined =
    (ncxId ? manifestById.get(ncxId) : undefined) ??
    manifestItems.find(
      (item) =>
        item.mediaType.toLowerCase() === 'application/x-dtbncx+xml' ||
        item.resolvedPath.toLowerCase().endsWith('.ncx'),
    );

  if (!navItem) {
    navItem = manifestItems.find((item) => /^(nav|toc)\.(xhtml|html|htm)$/i.test(path.posix.basename(item.resolvedPath)));
  }

  // Try NCX if available
  if (ncxItem) {
    const entry = findZipFileCaseInsensitive(zip, ncxItem.resolvedPath);
    if (entry) {
      const raw = await entry.async('text');
      try {
        const parsed = xmlParser.parse(raw) as XmlNode;
        const ncx = (parsed.ncx ?? {}) as XmlNode;
        const navMap = (ncx.navMap ?? {}) as XmlNode;
        const tocEntries = parseNcxNavPoints(toArray(navMap.navPoint));
        if (tocEntries.length > 0 || !navItem) {
          return {
            tocSourcePath: entry.name,
            tocRaw: raw,
            tocEntries,
          };
        }
      } catch {
        if (!navItem) {
          return {
            tocSourcePath: entry.name,
            tocRaw: raw,
            tocEntries: [],
          };
        }
      }
    }
  }

  // Try EPUB 3 nav.xhtml
  if (navItem) {
    const entry = findZipFileCaseInsensitive(zip, navItem.resolvedPath);
    if (entry) {
      const raw = await entry.async('text');
      const tocEntries = parseNavXhtmlEntries(raw);
      return {
        tocSourcePath: entry.name,
        tocRaw: raw,
        tocEntries,
      };
    }
  }

  // Fallback scan in ZIP for any .ncx or nav.xhtml
  for (const [entryName, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const base = path.posix.basename(normalizeZipPath(entryName)).toLowerCase();
    if (base.endsWith('.ncx')) {
      const raw = await entry.async('text');
      try {
        const parsed = xmlParser.parse(raw) as XmlNode;
        const ncx = (parsed.ncx ?? {}) as XmlNode;
        const navMap = (ncx.navMap ?? {}) as XmlNode;
        const tocEntries = parseNcxNavPoints(toArray(navMap.navPoint));
        return {
          tocSourcePath: normalizeZipPath(entryName),
          tocRaw: raw,
          tocEntries,
        };
      } catch {
        return {
          tocSourcePath: normalizeZipPath(entryName),
          tocRaw: raw,
          tocEntries: [],
        };
      }
    }
  }

  for (const [entryName, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const base = path.posix.basename(normalizeZipPath(entryName)).toLowerCase();
    if (base === 'nav.xhtml' || base === 'nav.html' || base === 'toc.xhtml' || base === 'toc.html') {
      const raw = await entry.async('text');
      const tocEntries = parseNavXhtmlEntries(raw);
      return {
        tocSourcePath: normalizeZipPath(entryName),
        tocRaw: raw,
        tocEntries,
      };
    }
  }

  return {
    tocSourcePath: null,
    tocRaw: '',
    tocEntries: [],
  };
}

function extractHeadingFromXhtml(rawHtml: string): string {
  const withoutHead = rawHtml.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '');
  const headingMatch = withoutHead.match(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i);
  if (headingMatch?.[1]) {
    const clean = stripHtmlToPlainText(headingMatch[1]).replace(/\s+/g, ' ').trim();
    if (clean) return clean;
  }
  const titleMatch = rawHtml.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch?.[1]) {
    const clean = stripHtmlToPlainText(titleMatch[1]).replace(/\s+/g, ' ').trim();
    if (clean) return clean;
  }
  return '';
}

async function deriveChapterTitles(
  zip: JSZip,
  tocEntries: EpubTocEntry[],
  spineItems: ManifestItem[],
): Promise<string[]> {
  const seen = new Set<string>();
  const titles: string[] = [];

  for (const entry of tocEntries) {
    const clean = entry.title.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      titles.push(clean);
    }
  }

  if (titles.length > 0) {
    return titles;
  }

  // Fallback: extract headings from spine XHTML files
  for (const item of spineItems) {
    const zipEntry = findZipFileCaseInsensitive(zip, item.resolvedPath);
    if (!zipEntry) continue;
    const rawHtml = await zipEntry.async('text');
    const heading = extractHeadingFromXhtml(rawHtml);
    if (heading) {
      const key = heading.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        titles.push(heading);
      }
    }
  }

  return titles;
}

function isAuxiliaryFrontMatterPath(filePath: string): boolean {
  const baseName = path.posix.basename(filePath).toLowerCase();
  return /^(cover|cubierta|portada|portadilla|titlepage|sinopsis|synopsis|info|creditos|colofon|copyright|legal|dedicatoria|agradecimientos|autor|biografia|nav|toc|indice)\b/i.test(
    baseName,
  );
}

function truncateCleanly(text: string, maxChars: number): { text: string; truncated: boolean } {
  const normalized = text.trim();
  if (normalized.length <= maxChars) {
    return { text: normalized, truncated: false };
  }

  const sliced = normalized.slice(0, maxChars);
  const lastSpace = Math.max(sliced.lastIndexOf(' '), sliced.lastIndexOf('\n'));
  const cleanCut = lastSpace > maxChars * 0.85 ? sliced.slice(0, lastSpace).trim() : sliced.trim();
  return {
    text: cleanCut.slice(0, maxChars),
    truncated: true,
  };
}

/**
 * Abre un archivo .epub en modo solo lectura, extrae su estructura interna o un extracto en texto plano,
 * y cierra siempre el descriptor de archivo dentro de un bloque finally para evitar bloqueos en Windows.
 */
export async function readEpubInternals(
  filePath: string,
  mode: 'structural',
): Promise<EpubStructuralInternals>;
export async function readEpubInternals(
  filePath: string,
  mode: 'excerpt',
): Promise<EpubExcerptInternals>;
export async function readEpubInternals(
  filePath: string,
  mode: EpubInternalReadMode,
): Promise<EpubInternalsResult>;
export async function readEpubInternals(
  filePath: string,
  mode: EpubInternalReadMode,
): Promise<EpubInternalsResult> {
  let fileHandle: fs.FileHandle | null = null;
  let zip: JSZip | null = null;

  try {
    fileHandle = await fs.open(filePath, 'r');
    const fileBuffer = await fileHandle.readFile();
    await fileHandle.close();
    fileHandle = null;

    zip = await JSZip.loadAsync(fileBuffer);

    const opfPath = await resolveOpfPath(zip);
    const opfEntry = findZipFileCaseInsensitive(zip, opfPath);
    if (!opfEntry) {
      throw new Error(`No se pudo leer ${opfPath} dentro del EPUB.`);
    }
    const contentOpf = await opfEntry.async('text');

    const { manifestItems, manifestById, spineItems, ncxId, opfDescription } = parseManifestAndSpine(
      contentOpf,
      opfPath,
    );

    const { tocSourcePath, tocRaw, tocEntries } = await extractTableOfContents(
      zip,
      manifestItems,
      manifestById,
      ncxId,
    );

    const sinopsisPath = findInternalXhtmlPath(zip, manifestItems, [
      /^sinopsis$/i,
      /^synopsis$/i,
      /sinopsis/i,
      /synopsis/i,
      /^resumen$/i,
      /^contraportada$/i,
    ]);

    const infoPath = findInternalXhtmlPath(zip, manifestItems, [
      /^info$/i,
      /^informacion$/i,
      /info/i,
      /^creditos$/i,
      /^colofon$/i,
      /^copyright$/i,
    ]);

    const portadillaPath = findInternalXhtmlPath(zip, manifestItems, [
      /^portadilla$/i,
      /^titlepage$/i,
      /^title[_-]?page$/i,
      /portadilla/i,
      /^titulo$/i,
    ]);

    const readCleanXhtml = async (entryPath: string | null): Promise<string> => {
      if (!entryPath || !zip) return '';
      const entry = findZipFileCaseInsensitive(zip, entryPath);
      if (!entry) return '';
      const raw = await entry.async('text');
      return stripHtmlToPlainText(raw);
    };

    const [sinopsisFromXhtml, infoText, portadillaText, chapterTitles] = await Promise.all([
      readCleanXhtml(sinopsisPath),
      mode === 'structural' ? readCleanXhtml(infoPath) : Promise.resolve(''),
      mode === 'structural' ? readCleanXhtml(portadillaPath) : Promise.resolve(''),
      deriveChapterTitles(zip, tocEntries, spineItems),
    ]);

    const sinopsisText = sinopsisFromXhtml || opfDescription;

    if (mode === 'structural') {
      return {
        filePath,
        fileName: path.basename(filePath),
        mode: 'structural',
        opfPath,
        contentOpf,
        tocSourcePath,
        tocRaw,
        tocEntries,
        sinopsisPath,
        sinopsis: sinopsisText,
        infoPath,
        info: infoText,
        portadillaPath,
        portadilla: portadillaText,
        chapterTitles,
      };
    }

    // mode === 'excerpt'
    const chaptersSampled: string[] = [];
    const textChunks: string[] = [];
    let currentLength = 0;

    if (sinopsisText) {
      const synopsisBlock = `SINOPSIS:\n${sinopsisText}`;
      textChunks.push(synopsisBlock);
      currentLength += synopsisBlock.length;
    }

    const excludedPaths = new Set<string>(
      [sinopsisPath, infoPath, portadillaPath, tocSourcePath]
        .filter((p): p is string => Boolean(p))
        .map((p) => normalizeZipPath(p).toLowerCase()),
    );

    const primaryCandidates = spineItems.filter((item) => {
      const lower = normalizeZipPath(item.resolvedPath).toLowerCase();
      if (excludedPaths.has(lower)) return false;
      return !isAuxiliaryFrontMatterPath(lower);
    });

    const fallbackCandidates = spineItems.filter((item) => {
      const lower = normalizeZipPath(item.resolvedPath).toLowerCase();
      return !excludedPaths.has(lower);
    });

    const spineCandidates = primaryCandidates.length > 0 ? primaryCandidates : fallbackCandidates;

    for (const item of spineCandidates) {
      if (currentLength >= MAX_EXCERPT_CHARS) break;
      const entry = findZipFileCaseInsensitive(zip, item.resolvedPath);
      if (!entry) continue;

      const rawXhtml = await entry.async('text');
      const plain = stripHtmlToPlainText(rawXhtml);
      if (plain.length < 40) continue;

      chaptersSampled.push(item.resolvedPath);
      textChunks.push(plain);
      currentLength += plain.length + 2;
    }

    const combinedText = textChunks.join('\n\n');
    const { text: excerptText, truncated } = truncateCleanly(combinedText, MAX_EXCERPT_CHARS);

    return {
      filePath,
      fileName: path.basename(filePath),
      mode: 'excerpt',
      opfPath,
      sinopsisPath,
      sinopsis: sinopsisText,
      excerptText,
      charCount: excerptText.length,
      truncated,
      chaptersSampled,
      chapterTitles,
    };
  } finally {
    if (fileHandle !== null) {
      try {
        await fileHandle.close();
      } catch {
        // Ignore close errors if handle was already closed
      }
      fileHandle = null;
    }
    if (zip !== null) {
      zip.files = {};
      zip = null;
    }
  }
}
