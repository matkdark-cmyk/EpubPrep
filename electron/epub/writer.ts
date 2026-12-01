import crypto from 'node:crypto';
import fsSync, { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import JSZip from 'jszip';
import sharp from 'sharp';
import {
  extractInternalSynopsisFromZip,
  readEpubFile,
  shouldRescueInternalSynopsis,
} from './reader.ts';
import type { FetchLike } from '../providers/appleBooks.ts';
import { testDirectoryAccessPath } from '../utils/fsCheck.ts';
import { isPathInsideDirectory } from '../utils/safeFileOps.ts';
import type {
  AppSettings,
  BookDraft,
  EpubBook,
  ExportBatchSummary,
  ExportBookRequest,
  ExportBookResult,
  ExportProgressEvent,
  ExportStage,
  SelectedCoverDraft,
} from '../../src/types/epub.ts';

type XmlNode = Record<string, unknown>;

const TEMP_EPUB_PREFIX = 'epubprep-';
const activeTempFiles = new Set<string>();

/**
 * Synchronously removes any active temporary EPUB files created during this session.
 * Intended for Electron before-quit / will-quit shutdown hooks.
 */
export function cleanupTempFilesSync(): number {
  let removed = 0;
  for (const tempPath of Array.from(activeTempFiles)) {
    try {
      if (fsSync.existsSync(tempPath)) {
        fsSync.unlinkSync(tempPath);
        removed += 1;
      }
    } catch {
      // Ignore locked or already removed temp files during shutdown
    } finally {
      activeTempFiles.delete(tempPath);
    }
  }
  return removed;
}

/**
 * Cleans orphaned epubprep-*.epub temporary files from a directory (defaults to os.tmpdir()).
 */
export async function cleanupOrphanedTempFiles(
  targetDir: string = os.tmpdir(),
  maxAgeMs = 0
): Promise<number> {
  let removed = 0;
  try {
    const entries = await fs.readdir(targetDir, { withFileTypes: true });
    const now = Date.now();
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!entry.name.startsWith(TEMP_EPUB_PREFIX) || !entry.name.endsWith('.epub')) continue;
      const fullPath = path.join(targetDir, entry.name);
      if (activeTempFiles.has(fullPath)) continue;
      if (maxAgeMs > 0) {
        const stat = await fs.stat(fullPath).catch(() => null);
        if (!stat || now - stat.mtimeMs < maxAgeMs) continue;
      }
      await fs.unlink(fullPath).catch(() => undefined);
      removed += 1;
    }
  } catch {
    // Directory unreadable or unavailable; ignore cleanly
  }
  return removed;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  isArray: (tagName) => ['meta', 'item', 'identifier', 'creator', 'title'].includes(tagName),
});

const WINDOWS_RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function getAttr(node: unknown, attrName: string): string {
  if (!node || typeof node !== 'object') return '';
  const rec = node as XmlNode;
  const direct = rec[`@_${attrName}`];
  if (typeof direct === 'string') return direct.trim();
  for (const [k, v] of Object.entries(rec)) {
    if (k.startsWith('@_') && k.endsWith(`:${attrName}`) && typeof v === 'string') {
      return v.trim();
    }
  }
  return '';
}

function normalizeZipPath(zipPath: string): string {
  const cleaned = zipPath.replace(/\\/g, '/').replace(/^\/+/, '');
  try {
    return decodeURIComponent(cleaned);
  } catch {
    return cleaned;
  }
}

function resolveRelativePath(baseFilePath: string, relativeHref: string): string {
  const baseDir = path.posix.dirname(normalizeZipPath(baseFilePath));
  const cleanHref = normalizeZipPath(relativeHref.split('#')[0].split('?')[0]);
  if (baseDir === '.' || baseDir === '') {
    return path.posix.normalize(cleanHref).replace(/^\/+/, '');
  }
  return path.posix.normalize(path.posix.join(baseDir, cleanHref)).replace(/^\/+/, '');
}

function findZipEntryKey(zip: JSZip, targetPath: string): string | null {
  const normalized = normalizeZipPath(targetPath);
  if (zip.files[normalized] && !zip.files[normalized].dir) return normalized;

  const lower = normalized.toLowerCase();
  for (const [key, entry] of Object.entries(zip.files)) {
    if (!entry.dir && normalizeZipPath(key).toLowerCase() === lower) {
      return key;
    }
  }
  return null;
}

export function sanitizeWindowsFilenameSegment(input: string): string {
  const cleaned = input
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '');

  if (!cleaned) return '';
  if (WINDOWS_RESERVED_NAMES.has(cleaned.toUpperCase())) {
    return `${cleaned}_`;
  }
  return cleaned;
}

export function buildSafeOutputFileName(template: string, draft: BookDraft): string {
  const author = sanitizeWindowsFilenameSegment(draft.author || 'Autor desconocido');
  const series = sanitizeWindowsFilenameSegment(draft.series);
  const title = sanitizeWindowsFilenameSegment(draft.title || 'Sin título');

  let formattedIndex = '';
  const rawIdx = draft.seriesIndex.trim().replace(',', '.');
  if (rawIdx) {
    const num = Number(rawIdx);
    if (Number.isInteger(num) && num >= 0 && num < 10) {
      formattedIndex = `0${num}`;
    } else {
      formattedIndex = sanitizeWindowsFilenameSegment(rawIdx);
    }
  }

  const seriesPart = series
    ? `${series}${formattedIndex ? ` ${formattedIndex}` : ''} - `
    : '';

  const baseTemplate = template.trim() || '{author} - {series_part}{title}.epub';
  let rendered = baseTemplate
    .replace(/\{author\}/gi, author)
    .replace(/\{series_part\}/gi, seriesPart)
    .replace(/\{series\}/gi, series)
    .replace(/\{series_index\}/gi, formattedIndex)
    .replace(/\{title\}/gi, title)
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+-\s+-\s+/g, ' - ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^\s*-\s*/, '')
    .trim();

  const withoutExt = rendered.replace(/\.epub$/i, '').replace(/\.+$/, '').trim();
  const truncated = (withoutExt || 'libro').slice(0, 175).trim();
  const safeBase = WINDOWS_RESERVED_NAMES.has(truncated.toUpperCase())
    ? `${truncated}_`
    : truncated;

  return `${safeBase}.epub`;
}

/**
 * Verifies at the raw ZIP binary header level that:
 * 1) Entry #1 starts with PK\x03\x04
 * 2) Compression method === 0 (STORE, uncompressed)
 * 3) Filename === "mimetype"
 * 4) Payload === "application/epub+zip"
 */
export function verifyMimetypeFirstAndStored(zipBuffer: Buffer): void {
  if (zipBuffer.byteLength < 60) {
    throw new Error('El archivo EPUB generado está truncado o demasiado pequeño.');
  }
  // Local file header signature 0x04034b50
  if (
    zipBuffer[0] !== 0x50 ||
    zipBuffer[1] !== 0x4b ||
    zipBuffer[2] !== 0x03 ||
    zipBuffer[3] !== 0x04
  ) {
    throw new Error('Firma ZIP inválida en el EPUB generado.');
  }

  const compressionMethod = zipBuffer.readUInt16LE(8);
  const fileNameLength = zipBuffer.readUInt16LE(26);
  const extraFieldLength = zipBuffer.readUInt16LE(28);
  const fileName = zipBuffer.subarray(30, 30 + fileNameLength).toString('utf8');

  if (fileName !== 'mimetype') {
    throw new Error(`La primera entrada del EPUB debe ser "mimetype" (encontrado: "${fileName}").`);
  }
  if (compressionMethod !== 0) {
    throw new Error(
      `La entrada "mimetype" debe almacenarse sin compresión (STORE=0), pero se usó método ${compressionMethod}.`
    );
  }

  const dataOffset = 30 + fileNameLength + extraFieldLength;
  const content = zipBuffer.subarray(dataOffset, dataOffset + 20).toString('utf8');
  if (content !== 'application/epub+zip') {
    throw new Error('El contenido de "mimetype" no coincide con "application/epub+zip".');
  }
}

export async function createSafeBackup(sourcePath: string, backupDir: string): Promise<string> {
  if (!backupDir.trim()) {
    throw new Error('No hay una carpeta local de respaldo configurada.');
  }

  await fs.mkdir(backupDir, { recursive: true });
  const sourceStat = await fs.stat(sourcePath);

  const ext = path.extname(sourcePath);
  const baseName = path.basename(sourcePath, ext);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

  let candidatePath = path.join(backupDir, `${baseName}${ext}`);
  let attempt = 0;

  while (true) {
    try {
      await fs.copyFile(sourcePath, candidatePath, fsConstants.COPYFILE_EXCL);
      const backupStat = await fs.stat(candidatePath);
      if (backupStat.size !== sourceStat.size) {
        await fs.unlink(candidatePath).catch(() => undefined);
        throw new Error('El tamaño de la copia de respaldo no coincide con el original.');
      }
      return candidatePath;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'EEXIST') {
        attempt += 1;
        candidatePath = path.join(
          backupDir,
          attempt === 1 ? `${baseName} (${stamp})${ext}` : `${baseName} (${stamp}-${attempt})${ext}`
        );
        if (attempt > 50) {
          throw new Error('No se pudo asignar un nombre único para la copia de respaldo.');
        }
        continue;
      }
      throw error;
    }
  }
}

async function resolveCoverImageBuffer(
  selectedCover: SelectedCoverDraft,
  fetchFn: FetchLike
): Promise<Buffer> {
  if (selectedCover.localPath) {
    return fs.readFile(selectedCover.localPath);
  }

  if (selectedCover.dataUrl) {
    const match = selectedCover.dataUrl.match(/^data:[^;]+;base64,(.+)$/);
    if (!match?.[1]) {
      throw new Error('La portada local codificada en base64 no es válida.');
    }
    return Buffer.from(match[1], 'base64');
  }

  if (selectedCover.remoteUrl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetchFn(selectedCover.remoteUrl, {
        method: 'GET',
        signal: controller.signal,
        headers: { 'User-Agent': 'EpubPrep/0.4 (+desktop)' },
      });
      if (!response.ok) {
        throw new Error(`No se pudo descargar la portada remota (HTTP ${response.status}).`);
      }
      const arr = await response.arrayBuffer();
      return Buffer.from(arr);
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error('La portada seleccionada no contiene datos ni ruta descargable.');
}

async function optimizeCoverToJpeg(
  rawBuffer: Buffer
): Promise<{ buffer: Buffer; width: number; height: number }> {
  const optimized = await sharp(rawBuffer)
    .rotate()
    .resize({
      width: 1200,
      height: 1800,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer();

  const meta = await sharp(optimized).metadata();
  if (!meta.width || !meta.height) {
    throw new Error('No se pudieron validar las dimensiones de la portada optimizada.');
  }

  return {
    buffer: optimized,
    width: meta.width,
    height: meta.height,
  };
}

interface CoverManifestPlan {
  coverItemId: string;
  newHrefRelativeToOpf: string;
  newZipPath: string;
  oldZipPathToDelete: string | null;
  oldBasenameToReplace: string | null;
  newBasename: string;
  isNewItem: boolean;
}

function locateExistingCoverItem(
  metas: XmlNode[],
  manifestItems: XmlNode[]
): { id: string; href: string } | null {
  const byId = new Map<string, XmlNode>();
  for (const item of manifestItems) {
    const id = getAttr(item, 'id');
    if (id) byId.set(id, item);
  }

  for (const item of manifestItems) {
    if (/\bcover-image\b/i.test(getAttr(item, 'properties'))) {
      const id = getAttr(item, 'id');
      const href = getAttr(item, 'href');
      if (id && href) return { id, href };
    }
  }

  for (const meta of metas) {
    if (getAttr(meta, 'name').toLowerCase() === 'cover') {
      const refId = getAttr(meta, 'content');
      const item = refId ? byId.get(refId) : undefined;
      if (item && getAttr(item, 'media-type').toLowerCase().startsWith('image/')) {
        return { id: refId, href: getAttr(item, 'href') };
      }
    }
  }

  for (const item of manifestItems) {
    const mime = getAttr(item, 'media-type').toLowerCase();
    const id = getAttr(item, 'id');
    const href = getAttr(item, 'href');
    if (
      mime.startsWith('image/') &&
      (id.toLowerCase().includes('cover') ||
        href.toLowerCase().includes('cover') ||
        href.toLowerCase().includes('portada'))
    ) {
      return { id, href };
    }
  }

  return null;
}

function planCoverReplacement(
  opfPath: string,
  metas: XmlNode[],
  manifestItems: XmlNode[]
): CoverManifestPlan {
  const existing = locateExistingCoverItem(metas, manifestItems);
  if (existing) {
    const oldZipPath = resolveRelativePath(opfPath, existing.href);
    const oldExt = path.posix.extname(existing.href).toLowerCase();
    const isAlreadyJpg = oldExt === '.jpg' || oldExt === '.jpeg';

    const newHref = isAlreadyJpg
      ? existing.href
      : `${existing.href.slice(0, existing.href.length - oldExt.length)}.jpg`;
    const newZipPath = resolveRelativePath(opfPath, newHref);

    return {
      coverItemId: existing.id,
      newHrefRelativeToOpf: newHref,
      newZipPath,
      oldZipPathToDelete: isAlreadyJpg ? null : oldZipPath,
      oldBasenameToReplace: isAlreadyJpg ? null : path.posix.basename(existing.href),
      newBasename: path.posix.basename(newHref),
      isNewItem: false,
    };
  }

  const newHref = 'images/epubprep-cover.jpg';
  return {
    coverItemId: 'epubprep-cover-image',
    newHrefRelativeToOpf: newHref,
    newZipPath: resolveRelativePath(opfPath, newHref),
    oldZipPathToDelete: null,
    oldBasenameToReplace: null,
    newBasename: 'epubprep-cover.jpg',
    isNewItem: true,
  };
}

function updateManifestForCover(
  opfXml: string,
  plan: CoverManifestPlan,
  isEpub3: boolean
): string {
  const manifestMatch = opfXml.match(/<manifest\b[^>]*>[\s\S]*?<\/manifest>/i);
  if (!manifestMatch) {
    throw new Error('El archivo OPF no contiene una sección <manifest> válida.');
  }

  const originalManifest = manifestMatch[0];
  let updatedManifest = originalManifest;

  // Strip stray cover-image property from other manifest items so only one cover-image exists
  updatedManifest = updatedManifest.replace(
    /(<item\b[^>]*?\bproperties\s*=\s*["'])([^"']*)(["'][^>]*>)/gi,
    (_m, pre: string, props: string, post: string) => {
      const cleaned = props
        .split(/\s+/)
        .filter((p) => p && p.toLowerCase() !== 'cover-image')
        .join(' ');
      return cleaned ? `${pre}${cleaned}${post}` : `${pre}${post}`.replace(/\s*properties\s*=\s*["']["']/i, '');
    }
  );

  if (plan.isNewItem) {
    const propsAttr = isEpub3 ? ' properties="cover-image"' : '';
    const newItemXml = `    <item id="${escapeXml(plan.coverItemId)}" href="${escapeXml(plan.newHrefRelativeToOpf)}" media-type="image/jpeg"${propsAttr}/>\n  </manifest>`;
    updatedManifest = updatedManifest.replace(/<\/manifest>/i, newItemXml);
  } else {
    const escapedId = plan.coverItemId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const itemRegex = new RegExp(`<item\\b[^>]*\\bid\\s*=\\s*["']${escapedId}["'][^>]*\\/?>`, 'i');
    if (itemRegex.test(updatedManifest)) {
      updatedManifest = updatedManifest.replace(itemRegex, (itemTag) => {
        let nextTag = itemTag;
        if (/\bhref\s*=\s*["'][^"']*["']/i.test(nextTag)) {
          nextTag = nextTag.replace(
            /\bhref\s*=\s*["'][^"']*["']/i,
            `href="${escapeXml(plan.newHrefRelativeToOpf)}"`
          );
        }
        if (/\bmedia-type\s*=\s*["'][^"']*["']/i.test(nextTag)) {
          nextTag = nextTag.replace(
            /\bmedia-type\s*=\s*["'][^"']*["']/i,
            'media-type="image/jpeg"'
          );
        }
        if (isEpub3) {
          if (/\bproperties\s*=\s*["'][^"']*["']/i.test(nextTag)) {
            nextTag = nextTag.replace(
              /\bproperties\s*=\s*["']([^"']*)["']/i,
              (_m, p: string) => {
                const list = p.split(/\s+/).filter(Boolean);
                if (!list.includes('cover-image')) list.push('cover-image');
                return `properties="${list.join(' ')}"`;
              }
            );
          } else {
            nextTag = nextTag.replace(/(\s*\/?>)$/, ' properties="cover-image"$1');
          }
        }
        return nextTag;
      });
    }
  }

  return opfXml.replace(originalManifest, updatedManifest);
}

export function formatSeriesIndexTwoDigits(rawIndex: string): string {
  const trimmed = rawIndex.trim().replace(',', '.');
  if (!trimmed) return '';
  const match = trimmed.match(/^0*(\d+)(?:\.(\d+))?$/);
  if (match) {
    const intPart = match[1].padStart(2, '0');
    return match[2] ? `${intPart}.${match[2]}` : intPart;
  }
  return trimmed;
}

export function updateMetadataBlock(
  opfXml: string,
  draft: BookDraft,
  _uniqueIdentifierId: string = 'BookId',
  coverItemIdToWrite: string | null = null
): string {
  // Ensure <package> points unique-identifier to "BookId"
  const normalizedOpfXml = opfXml.replace(/<package\b[^>]*>/i, (pkgOpenTag) => {
    if (/\bunique-identifier\s*=\s*["'][^"']*["']/i.test(pkgOpenTag)) {
      return pkgOpenTag.replace(
        /\bunique-identifier\s*=\s*["'][^"']*["']/i,
        'unique-identifier="BookId"'
      );
    }
    return pkgOpenTag.replace(/>$/, ' unique-identifier="BookId">');
  });

  const metadataMatch = normalizedOpfXml.match(/(<metadata\b[^>]*>)([\s\S]*?)(<\/metadata>)/i);
  if (!metadataMatch) {
    throw new Error('El archivo OPF no contiene una sección <metadata> válida.');
  }

  let openTag = metadataMatch[1];
  let inner = metadataMatch[2];
  const closeTag = metadataMatch[3];

  // Ensure dc and opf namespaces are present on <metadata> or <package>
  if (!/xmlns:dc\s*=/i.test(normalizedOpfXml)) {
    openTag = openTag.replace(/>$/, ' xmlns:dc="http://purl.org/dc/elements/1.1/">');
  }
  if (!/xmlns:opf\s*=/i.test(normalizedOpfXml)) {
    openTag = openTag.replace(/>$/, ' xmlns:opf="http://www.idpf.org/2007/opf">');
  }

  const titleTagRegex = /<(?:dc:)?title\b[^>]*>[\s\S]*?<\/(?:dc:)?title>/gi;
  const creatorTagRegex = /<(?:dc:)?creator\b[^>]*>[\s\S]*?<\/(?:dc:)?creator>/gi;
  const descriptionTagRegex = /<(?:dc:)?description\b[^>]*>[\s\S]*?<\/(?:dc:)?description>/gi;
  const publisherTagRegex = /<(?:dc:)?publisher\b[^>]*>[\s\S]*?<\/(?:dc:)?publisher>/gi;
  const dateTagRegex = /<(?:dc:)?date\b[^>]*>[\s\S]*?<\/(?:dc:)?date>/gi;
  const languageTagRegex = /<(?:dc:)?language\b[^>]*>[\s\S]*?<\/(?:dc:)?language>/gi;
  const selfClosingDcRegex =
    /<(?:dc:)?(?:title|creator|description|publisher|date|language|identifier)\b[^>]*\/>/gi;

  // 1. Remove replaced Dublin Core fields
  inner = inner
    .replace(titleTagRegex, '')
    .replace(creatorTagRegex, '')
    .replace(descriptionTagRegex, '')
    .replace(publisherTagRegex, '')
    .replace(dateTagRegex, '')
    .replace(languageTagRegex, '')
    .replace(selfClosingDcRegex, '');

  // 2. Remove Calibre <dc:contributor> traces (e.g., role="bkp" or mentioning calibre)
  inner = inner
    .replace(/<(?:dc:)?contributor\b[^>]*>[\s\S]*?<\/(?:dc:)?contributor>/gi, (fullTag) => {
      if (/\b(?:calibre|bkp)\b/i.test(fullTag)) {
        return '';
      }
      return fullTag;
    })
    .replace(/<(?:dc:)?contributor\b[^>]*\/>/gi, (fullTag) => {
      if (/\b(?:calibre|bkp)\b/i.test(fullTag)) {
        return '';
      }
      return fullTag;
    });

  // 3. Remove ALL old <dc:identifier> elements (calibre:*, duplicate uuid:*, kobo:*, google:*, amazon:*, goodreads:*, mobi-asin:*, old BookId, old ISBN)
  // We will write a freshly generated urn:uuid:... in BookId and a single clean ISBN if present.
  inner = inner.replace(/<(?:dc:)?identifier\b[^>]*>[\s\S]*?<\/(?:dc:)?identifier>/gi, '');

  // 4. Remove ALL previous Calibre <meta> tags (calibre:timestamp, calibre:series, calibre:series_index, calibre:title_sort, calibre:author_link_map, calibre:rating, calibre:user_metadata*, etc.)
  inner = inner
    .replace(/<meta\b[^>]*\b(?:name|property)\s*=\s*["']calibre:[^"']*["'][^>]*\/>/gi, '')
    .replace(
      /<meta\b[^>]*\b(?:name|property)\s*=\s*["']calibre:[^"']*["'][^>]*>[\s\S]*?<\/meta>/gi,
      ''
    );

  // 5. Remove ALL old EPUB 3 series/collection and sorting <meta> tags
  inner = inner
    .replace(
      /<meta\b[^>]*\bproperty\s*=\s*["'](?:belongs-to-collection|collection-type|group-position|file-as|title-type)["'][^>]*>[\s\S]*?<\/meta>/gi,
      ''
    )
    .replace(
      /<meta\b[^>]*\bproperty\s*=\s*["'](?:belongs-to-collection|collection-type|group-position|file-as|title-type)["'][^>]*\/>/gi,
      ''
    );

  // 6. Remove any orphaned <meta refines="..."> whose target #id no longer exists on any remaining element in <metadata>
  const remainingElementIds = new Set<string>();
  for (const idMatch of inner.matchAll(
    /<(?!meta\b)[a-zA-Z0-9:_-]+\b[^>]*\bid\s*=\s*["']([^"']+)["'][^>]*>/gi
  )) {
    if (idMatch[1]) remainingElementIds.add(idMatch[1].trim());
  }
  for (const metaIdMatch of inner.matchAll(
    /<meta\b(?![^>]*\brefines\s*=)[^>]*\bid\s*=\s*["']([^"']+)["'][^>]*>/gi
  )) {
    if (metaIdMatch[1]) remainingElementIds.add(metaIdMatch[1].trim());
  }

  inner = inner
    .replace(/<meta\b[^>]*\brefines\s*=\s*["']#?([^"']+)["'][^>]*>[\s\S]*?<\/meta>/gi, (fullTag, targetId: string) => {
      return remainingElementIds.has(targetId.trim()) ? fullTag : '';
    })
    .replace(/<meta\b[^>]*\brefines\s*=\s*["']#?([^"']+)["'][^>]*\/>/gi, (fullTag, targetId: string) => {
      return remainingElementIds.has(targetId.trim()) ? fullTag : '';
    });

  // Replace <meta name="cover" .../> if we are explicitly setting/updating the cover item ID
  if (coverItemIdToWrite) {
    inner = inner
      .replace(/<meta\b[^>]*\bname\s*=\s*["']cover["'][^>]*\/>/gi, '')
      .replace(/<meta\b[^>]*\bname\s*=\s*["']cover["'][^>]*>[\s\S]*?<\/meta>/gi, '');
  }

  // Build new clean metadata block lines
  const injected: string[] = [];

  // Regenerate a clean urn:uuid:... in BookId to avoid cache collisions in Calibre
  const freshBookUuid = crypto.randomUUID();
  injected.push(`    <dc:identifier id="BookId">urn:uuid:${freshBookUuid}</dc:identifier>`);

  const cleanTitle = draft.title.trim() || 'Sin título';
  const cleanSeries = draft.series.trim();
  const cleanSeriesIndex = draft.seriesIndex.trim().replace(',', '.');
  const effectiveIndex = cleanSeries ? cleanSeriesIndex || '1' : '';
  const paddedSeriesIndex = effectiveIndex ? formatSeriesIndexTwoDigits(effectiveIndex) : '';
  const titleSortValue = cleanSeries
    ? `${cleanSeries} ${paddedSeriesIndex} - ${cleanTitle}`
    : cleanTitle;

  injected.push(`    <dc:title id="epubprep-title">${escapeXml(cleanTitle)}</dc:title>`);
  injected.push(
    `    <meta refines="#epubprep-title" property="file-as">${escapeXml(titleSortValue)}</meta>`
  );
  injected.push(
    `    <meta name="calibre:title_sort" content="${escapeXml(titleSortValue)}" />`
  );

  const authorsList = draft.author
    .split(/\s*,\s*/)
    .map((a) => a.trim())
    .filter(Boolean);
  if (authorsList.length > 0) {
    authorsList.forEach((authorName, idx) => {
      injected.push(
        `    <dc:creator id="epubprep-author-${idx + 1}" opf:role="aut">${escapeXml(authorName)}</dc:creator>`
      );
    });
  }

  const cleanLang = draft.language.trim() || 'es';
  injected.push(`    <dc:language>${escapeXml(cleanLang)}</dc:language>`);

  if (draft.description.trim()) {
    injected.push(`    <dc:description>${escapeXml(draft.description.trim())}</dc:description>`);
  }
  if (draft.publisher.trim()) {
    injected.push(`    <dc:publisher>${escapeXml(draft.publisher.trim())}</dc:publisher>`);
  }
  if (draft.date.trim()) {
    injected.push(`    <dc:date>${escapeXml(draft.date.trim())}</dc:date>`);
  }

  const cleanIsbn = draft.isbn.trim();
  if (cleanIsbn) {
    injected.push(`    <dc:identifier opf:scheme="ISBN">${escapeXml(cleanIsbn)}</dc:identifier>`);
  }

  // Dual Series Standard: EPUB 2 (Calibre) + EPUB 3 (belongs-to-collection)
  if (cleanSeries) {
    // EPUB 2
    injected.push(`    <meta name="calibre:series" content="${escapeXml(cleanSeries)}" />`);
    injected.push(
      `    <meta name="calibre:series_index" content="${escapeXml(effectiveIndex)}" />`
    );
    // EPUB 3
    injected.push(
      `    <meta property="belongs-to-collection" id="series-id">${escapeXml(cleanSeries)}</meta>`
    );
    injected.push(
      `    <meta refines="#series-id" property="collection-type">series</meta>`
    );
    injected.push(
      `    <meta refines="#series-id" property="group-position">${escapeXml(effectiveIndex)}</meta>`
    );
  }

  if (coverItemIdToWrite) {
    injected.push(`    <meta name="cover" content="${escapeXml(coverItemIdToWrite)}" />`);
  }

  const cleanedRemaining = inner
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .join('\n');

  const combinedInner = [cleanedRemaining, injected.join('\n')]
    .filter(Boolean)
    .join('\n');

  const replacement = `${openTag}\n${combinedInner}\n  ${closeTag}`;
  return normalizedOpfXml.replace(metadataMatch[0], replacement);
}

async function resolveUniqueDestinationPath(destDir: string, fileName: string): Promise<string> {
  const ext = path.extname(fileName);
  const base = path.basename(fileName, ext);
  let candidate = path.join(destDir, fileName);
  let counter = 1;

  while (true) {
    try {
      await fs.access(candidate, fsConstants.F_OK);
      counter += 1;
      candidate = path.join(destDir, `${base} (${counter})${ext}`);
      if (counter > 100) {
        throw new Error('Demasiados archivos duplicados en la carpeta destino.');
      }
    } catch {
      return candidate;
    }
  }
}

export interface ProcessBookOptions {
  settings: AppSettings;
  fetchFn?: FetchLike;
  onStage?: (stage: ExportStage, message: string) => void;
}

export async function processAndExportSingleBook(
  request: ExportBookRequest,
  options: ProcessBookOptions
): Promise<ExportBookResult> {
  const { book, draft } = request;
  const { settings, onStage } = options;
  const fetchFn = options.fetchFn ?? fetch;

  let backupPath: string | undefined;
  let tempFilePath: string | undefined;

  try {
    // 0. Check destination NAS / ingest directory before touching anything
    const destCheck = await testDirectoryAccessPath(settings.nasIngestPath);
    if (!destCheck.ok) {
      throw new Error(`Destino NAS no accesible: ${destCheck.message}`);
    }

    // 1. Mandatory local backup before modifying anything
    onStage?.('backup', 'Creando respaldo local de seguridad…');
    backupPath = await createSafeBackup(book.filePath, settings.backupDir);

    // 2. Load source EPUB and prepare updated OPF + optional sharp-optimized JPEG cover
    onStage?.('packaging', 'Actualizando metadatos EPUB 2/3 y empaquetando…');
    const sourceBuffer = await fs.readFile(book.filePath);
    const inZip = await JSZip.loadAsync(sourceBuffer);

    const opfKey = findZipEntryKey(inZip, book.opfPath);
    if (!opfKey) {
      throw new Error(`No se encontró el archivo OPF (${book.opfPath}) dentro del EPUB original.`);
    }

    let opfXml = await inZip.files[opfKey].async('string');
    const parsedOpf = xmlParser.parse(opfXml) as XmlNode;
    const pkg = (parsedOpf.package ?? {}) as XmlNode;
    const epubVersion = getAttr(pkg, 'version') || '2.0';
    const isEpub3 = epubVersion.trim().startsWith('3');
    const uniqueIdentifierId = getAttr(pkg, 'unique-identifier');
    const metadataNode = (pkg.metadata ?? {}) as XmlNode;
    const manifestNode = (pkg.manifest ?? {}) as XmlNode;
    const metas = toArray(metadataNode.meta as XmlNode | XmlNode[] | undefined);
    const manifestItems = toArray(manifestNode.item as XmlNode | XmlNode[] | undefined);

    let coverPlan: CoverManifestPlan | null = null;
    let optimizedCover: { buffer: Buffer; width: number; height: number } | null = null;

    const shouldReplaceCover = Boolean(
      draft.selectedCover && draft.selectedCover.source !== 'original'
    );

    if (shouldReplaceCover && draft.selectedCover) {
      const rawCover = await resolveCoverImageBuffer(draft.selectedCover, fetchFn);
      optimizedCover = await optimizeCoverToJpeg(rawCover);
      coverPlan = planCoverReplacement(opfKey, metas, manifestItems);
      opfXml = updateManifestForCover(opfXml, coverPlan, isEpub3);
    }

    const existingCover = locateExistingCoverItem(metas, manifestItems);
    const coverMetaId = coverPlan?.coverItemId ?? existingCover?.id ?? null;

    // Rescue clean internal synopsis if draft.description is empty, English (in a Spanish book), or contaminated
    let effectiveDescription = draft.description.trim();
    const effectiveLang = draft.language.trim() || book.language || 'es';
    const effectiveTitle = draft.title.trim() || book.title;
    const rescueCheck = shouldRescueInternalSynopsis(
      effectiveDescription,
      effectiveLang,
      effectiveTitle
    );
    if (rescueCheck.shouldRescue) {
      const rescuedSynopsis = await extractInternalSynopsisFromZip(inZip, {
        bookTitle: effectiveTitle,
        bookAuthor: draft.author.trim() || book.authorDisplay,
        bookLanguage: effectiveLang,
      });
      if (rescuedSynopsis) {
        effectiveDescription = rescuedSynopsis;
      } else if (
        rescueCheck.reason === 'english_in_spanish_book' ||
        rescueCheck.reason === 'contaminated'
      ) {
        effectiveDescription = '';
      }
    }

    const effectiveDraft: BookDraft = {
      ...draft,
      description: effectiveDescription,
    };

    opfXml = updateMetadataBlock(opfXml, effectiveDraft, uniqueIdentifierId, coverMetaId);

    // Build brand-new EPUB ZIP with mimetype FIRST and UNCOMPRESSED (STORE)
    const outZip = new JSZip();
    outZip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });

    const oldCoverZipKey = coverPlan?.oldZipPathToDelete
      ? findZipEntryKey(inZip, coverPlan.oldZipPathToDelete)
      : null;

    for (const [entryKey, entry] of Object.entries(inZip.files)) {
      if (entry.dir) continue;
      if (normalizeZipPath(entryKey).toLowerCase() === 'mimetype') continue;
      if (oldCoverZipKey && entryKey === oldCoverZipKey) continue;

      if (entryKey === opfKey) {
        outZip.file(entryKey, opfXml, { compression: 'DEFLATE', compressionOptions: { level: 6 } });
        continue;
      }

      if (coverPlan && normalizeZipPath(entryKey).toLowerCase() === coverPlan.newZipPath.toLowerCase()) {
        // Replaced right below with optimized JPEG
        continue;
      }

      // If cover filename changed extension (e.g. cover.png -> cover.jpg), update XHTML cover wrappers cleanly
      if (
        coverPlan?.oldBasenameToReplace &&
        /\.(x?html?|svg)$/i.test(entryKey)
      ) {
        const xhtml = await entry.async('string');
        if (xhtml.includes(coverPlan.oldBasenameToReplace)) {
          const updatedXhtml = xhtml.split(coverPlan.oldBasenameToReplace).join(coverPlan.newBasename);
          outZip.file(entryKey, updatedXhtml, {
            compression: 'DEFLATE',
            compressionOptions: { level: 6 },
          });
          continue;
        }
      }

      const rawBytes = await entry.async('nodebuffer');
      const alreadyCompressed = /\.(jpe?g|png|webp|gif|woff2?)$/i.test(entryKey);
      outZip.file(entryKey, rawBytes, {
        compression: alreadyCompressed ? 'STORE' : 'DEFLATE',
        compressionOptions: alreadyCompressed ? undefined : { level: 6 },
      });
    }

    if (coverPlan && optimizedCover) {
      outZip.file(coverPlan.newZipPath, optimizedCover.buffer, { compression: 'STORE' });
    }

    const finalZipBuffer = await outZip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });

    // 3. Validate binary mimetype rule + write temp file + re-open with reader.ts
    onStage?.('validating', 'Validando integridad ZIP, mimetype y metadatos…');
    verifyMimetypeFirstAndStored(finalZipBuffer);

    const tempName = `${TEMP_EPUB_PREFIX}${crypto.randomUUID()}.epub`;
    tempFilePath = path.join(os.tmpdir(), tempName);
    activeTempFiles.add(tempFilePath);
    await fs.writeFile(tempFilePath, finalZipBuffer);

    const validated = await readEpubFile(tempFilePath);
    const expectedTitle = draft.title.trim() || 'Sin título';
    if (validated.title !== expectedTitle) {
      throw new Error(
        `Validación fallida: el título leído ("${validated.title}") no coincide con el esperado ("${expectedTitle}").`
      );
    }

    const expectedSeries = draft.series.trim();
    if (expectedSeries) {
      if (validated.series !== expectedSeries || validated.seriesSource !== 'both') {
        throw new Error(
          'Validación fallida: no se confirmaron las etiquetas de serie en ambos estándares (EPUB 2 y EPUB 3).'
        );
      }
      const expectedIdx = draft.seriesIndex.trim().replace(',', '.') || '1';
      if (validated.seriesIndex !== expectedIdx) {
        throw new Error(
          `Validación fallida: el índice de serie leído ("${validated.seriesIndex}") no coincide con "${expectedIdx}".`
        );
      }
    } else if (validated.series !== null) {
      throw new Error('Validación fallida: quedaron etiquetas de serie antiguas en el OPF.');
    }

    if (optimizedCover) {
      if (!validated.cover || validated.cover.mimeType !== 'image/jpeg') {
        throw new Error('Validación fallida: la nueva portada JPEG no quedó incrustada correctamente.');
      }
      if (
        (validated.cover.width ?? 0) > 1200 ||
        (validated.cover.height ?? 0) > 1800
      ) {
        throw new Error('Validación fallida: la portada excede el máximo de 1200×1800 px.');
      }
    }

    // 4. Clean Windows rename & verified transfer to NAS ingest
    onStage?.('transferring', 'Enviando y verificando archivo en la carpeta ingest del NAS…');
    const safeFileName = buildSafeOutputFileName(settings.renameTemplate, draft);
    const destinationPath = await resolveUniqueDestinationPath(settings.nasIngestPath, safeFileName);

    await fs.copyFile(tempFilePath, destinationPath);

    const destStat = await fs.stat(destinationPath);
    if (destStat.size !== finalZipBuffer.byteLength) {
      await fs.unlink(destinationPath).catch(() => undefined);
      throw new Error(
        `Error de verificación en el NAS: tamaño escrito (${destStat.size} B) distinto del esperado (${finalZipBuffer.byteLength} B).`
      );
    }

    let removedSource = false;
    if (settings.transferMode === 'move') {
      await fs.unlink(book.filePath);
      removedSource = true;
    }

    onStage?.('done', `Enviado correctamente como ${path.basename(destinationPath)}`);

    return {
      bookId: book.id,
      sourcePath: book.filePath,
      ok: true,
      stage: 'done',
      backupPath,
      outputFileName: path.basename(destinationPath),
      destinationPath,
      sizeBytes: destStat.size,
      removedSource,
      coverDimensions: optimizedCover
        ? { width: optimizedCover.width, height: optimizedCover.height }
        : validated.cover?.width && validated.cover?.height
          ? { width: validated.cover.width, height: validated.cover.height }
          : null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error inesperado al exportar el EPUB.';
    onStage?.('error', message);
    return {
      bookId: book.id,
      sourcePath: book.filePath,
      ok: false,
      stage: 'error',
      backupPath,
      error: message,
    };
  } finally {
    if (tempFilePath) {
      await fs.unlink(tempFilePath).catch(() => undefined);
      activeTempFiles.delete(tempFilePath);
    }
  }
}

export async function exportApprovedBatch(
  items: ExportBookRequest[],
  options: {
    settings: AppSettings;
    fetchFn?: FetchLike;
    onProgress?: (event: ExportProgressEvent) => void;
    duplicatesBaseDir?: string;
    excludedFilePaths?: Iterable<string>;
    excludedBookIds?: Iterable<string>;
  }
): Promise<ExportBatchSummary> {
  const results: ExportBookResult[] = [];
  const total = items.length;
  const excludedPathSet = new Set<string>(
    Array.from(options.excludedFilePaths ?? []).map((p) => path.resolve(p).toLowerCase())
  );
  const excludedIdSet = new Set<string>(options.excludedBookIds ?? []);
  const duplicatesBaseDir = options.duplicatesBaseDir?.trim() || '';

  for (let i = 0; i < total; i++) {
    const item = items[i];
    const bookTitle = item.draft.title.trim() || item.book.title || item.book.fileName;
    const resolvedSource = item.book.filePath ? path.resolve(item.book.filePath) : '';

    const isQuarantined =
      excludedIdSet.has(item.book.id) ||
      (resolvedSource && excludedPathSet.has(resolvedSource.toLowerCase())) ||
      (duplicatesBaseDir &&
        resolvedSource &&
        isPathInsideDirectory(resolvedSource, duplicatesBaseDir));

    if (isQuarantined) {
      const blockedMessage =
        'Bloqueado por seguridad: este archivo fue marcado como duplicado descartado o se encuentra en la carpeta de duplicados y jamás se copia al NAS.';
      options.onProgress?.({
        bookId: item.book.id,
        bookTitle,
        index: i + 1,
        total,
        stage: 'error',
        message: blockedMessage,
      });
      results.push({
        bookId: item.book.id,
        sourcePath: item.book.filePath,
        ok: false,
        stage: 'error',
        error: blockedMessage,
      });
      continue;
    }

    const result = await processAndExportSingleBook(item, {
      settings: options.settings,
      fetchFn: options.fetchFn,
      onStage: (stage, message) => {
        options.onProgress?.({
          bookId: item.book.id,
          bookTitle,
          index: i + 1,
          total,
          stage,
          message,
        });
      },
    });

    results.push(result);
  }

  const succeeded = results.filter((r) => r.ok).length;
  return {
    total,
    succeeded,
    failed: total - succeeded,
    results,
  };
}
