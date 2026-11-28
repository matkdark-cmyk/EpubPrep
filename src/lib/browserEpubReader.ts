import { XMLParser } from 'fast-xml-parser';
import JSZip from 'jszip';
import type { EpubBook, EpubCover, EpubReadError, ScanResult, SeriesStandard } from '../types/epub.ts';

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
  for (const [key, val] of Object.entries(record)) {
    if (key.startsWith('@_') && key.endsWith(`:${attrName}`) && typeof val === 'string') {
      return val.trim();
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

function findZipEntry(zip: JSZip, targetPath: string): JSZip.JSZipObject | null {
  const normalized = normalizeZipPath(targetPath);
  const exact = zip.file(normalized) ?? zip.file(targetPath.replace(/\\/g, '/').replace(/^\/+/, ''));
  if (exact) return exact;

  const lowerTarget = normalized.toLowerCase();
  for (const [entryPath, entry] of Object.entries(zip.files)) {
    if (!entry.dir && normalizeZipPath(entryPath).toLowerCase() === lowerTarget) {
      return entry;
    }
  }
  return null;
}

function resolveRelativePath(baseFilePath: string, relativeHref: string): string {
  const cleanBase = normalizeZipPath(baseFilePath);
  const lastSlash = cleanBase.lastIndexOf('/');
  const baseSegments = lastSlash >= 0 ? cleanBase.slice(0, lastSlash).split('/').filter(Boolean) : [];
  const cleanHref = normalizeZipPath(relativeHref.split('#')[0].split('?')[0]);
  const hrefSegments = cleanHref.split('/').filter(Boolean);

  const stack = [...baseSegments];
  for (const seg of hrefSegments) {
    if (seg === '.') continue;
    if (seg === '..') {
      stack.pop();
    } else {
      stack.push(seg);
    }
  }
  return stack.join('/');
}

function inferMimeType(href: string, manifestMime: string): string {
  if (manifestMime && manifestMime.startsWith('image/')) return manifestMime.toLowerCase();
  const lower = href.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  return 'image/jpeg';
}

function cleanDescription(raw: string): string {
  if (!raw) return '';
  const textarea = document.createElement('textarea');
  textarea.innerHTML = raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');
  return textarea.value
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function measureImageDataUrl(dataUrl: string): Promise<{ width: number | null; height: number | null }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth || null, height: img.naturalHeight || null });
    img.onerror = () => resolve({ width: null, height: null });
    img.src = dataUrl;
  });
}

async function readBrowserEpubFile(file: File): Promise<EpubBook> {
  const arrayBuffer = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(arrayBuffer);
  const warnings: string[] = [];

  let opfPath = '';
  const containerEntry = findZipEntry(zip, 'META-INF/container.xml');
  if (containerEntry) {
    try {
      const containerParsed = xmlParser.parse(await containerEntry.async('string')) as XmlNode;
      const container = containerParsed.container as XmlNode | undefined;
      const rootfiles = container?.rootfiles as XmlNode | undefined;
      const rootfileList = toArray(rootfiles?.rootfile as XmlNode | XmlNode[] | undefined);
      const preferred =
        rootfileList.find(
          (rf) => getAttr(rf, 'media-type').toLowerCase() === 'application/oebps-package+xml'
        ) ?? rootfileList[0];
      opfPath = getAttr(preferred, 'full-path');
    } catch {
      warnings.push('No se pudo parsear META-INF/container.xml; se buscó el OPF directamente.');
    }
  }

  let opfEntry = opfPath ? findZipEntry(zip, opfPath) : null;
  if (!opfEntry) {
    const fallback = Object.entries(zip.files).find(
      ([name, entry]) => !entry.dir && name.toLowerCase().endsWith('.opf')
    );
    if (fallback) {
      opfPath = fallback[0];
      opfEntry = fallback[1];
    }
  }
  if (!opfEntry) {
    throw new Error('No se encontró ningún archivo .opf válido dentro del EPUB.');
  }

  const opfParsed = xmlParser.parse(await opfEntry.async('string')) as XmlNode;
  const pkg = (opfParsed.package ?? {}) as XmlNode;
  const epubVersion = getAttr(pkg, 'version') || '2.0';
  const metadata = (pkg.metadata ?? {}) as XmlNode;
  const manifest = (pkg.manifest ?? {}) as XmlNode;

  const metas = toArray(metadata.meta as XmlNode | XmlNode[] | undefined);
  const manifestItems = toArray(manifest.item as XmlNode | XmlNode[] | undefined);

  const refinesById = new Map<string, XmlNode[]>();
  for (const meta of metas) {
    const refines = getAttr(meta, 'refines');
    if (refines.startsWith('#')) {
      const target = refines.slice(1);
      const list = refinesById.get(target) ?? [];
      list.push(meta);
      refinesById.set(target, list);
    }
  }

  const titles = toArray(metadata.title as unknown | unknown[]);
  const title = titles.map(getText).find(Boolean) ?? '';
  if (!title) warnings.push('Sin título en metadatos OPF');

  const creators = toArray(metadata.creator as unknown | unknown[]);
  const authors = Array.from(new Set(creators.map(getText).filter(Boolean)));
  if (authors.length === 0) warnings.push('Sin autor en metadatos OPF');

  // Series EPUB 3 & EPUB 2
  let epub3Series: string | null = null;
  let epub3Index: string | null = null;
  for (const meta of metas) {
    if (getAttr(meta, 'property').toLowerCase() === 'belongs-to-collection') {
      const name = getText(meta);
      if (!name) continue;
      const id = getAttr(meta, 'id');
      const refinements = id ? refinesById.get(id) ?? [] : [];
      const pos = refinements.find((m) => getAttr(m, 'property').toLowerCase() === 'group-position');
      epub3Series = name;
      epub3Index = pos ? getText(pos) || null : null;
      break;
    }
  }

  let epub2Series: string | null = null;
  let epub2Index: string | null = null;
  for (const meta of metas) {
    const name = getAttr(meta, 'name').toLowerCase();
    const content = getAttr(meta, 'content') || getText(meta);
    if (name === 'calibre:series' && content) epub2Series = content;
    if (name === 'calibre:series_index' && content) epub2Index = content;
  }

  let series: string | null = null;
  let seriesIndex: string | null = null;
  let seriesSource: SeriesStandard = null;
  if (epub3Series && epub2Series) {
    series = epub3Series;
    seriesIndex = epub3Index ?? epub2Index;
    seriesSource = 'both';
  } else if (epub3Series) {
    series = epub3Series;
    seriesIndex = epub3Index;
    seriesSource = 'epub3';
  } else if (epub2Series) {
    series = epub2Series;
    seriesIndex = epub2Index;
    seriesSource = 'epub2';
  }

  const description = cleanDescription(
    toArray(metadata.description as unknown | unknown[]).map(getText).find(Boolean) ?? ''
  );
  const publisher = toArray(metadata.publisher as unknown | unknown[]).map(getText).find(Boolean) ?? '';
  const date = toArray(metadata.date as unknown | unknown[]).map(getText).find(Boolean) ?? '';
  const language = toArray(metadata.language as unknown | unknown[]).map(getText).find(Boolean) ?? '';

  const identifiers = toArray(metadata.identifier as unknown | unknown[]);
  const isbn =
    identifiers
      .map((node) => {
        const raw = getText(node);
        const scheme = getAttr(node, 'scheme').toLowerCase();
        const stripped = raw.replace(/^urn:isbn:/i, '').trim();
        const digits = stripped.replace(/[-\s]/g, '');
        if (scheme.includes('isbn') || /^urn:isbn:/i.test(raw) || /^(97[89]\d{10}|\d{9}[\dXx])$/.test(digits)) {
          return stripped;
        }
        return '';
      })
      .find(Boolean) ?? '';

  // Cover lookup
  let cover: EpubCover | null = null;
  const byId = new Map<string, XmlNode>();
  for (const item of manifestItems) {
    const id = getAttr(item, 'id');
    if (id) byId.set(id, item);
  }

  let coverItem: XmlNode | undefined = manifestItems.find((item) =>
    /\bcover-image\b/i.test(getAttr(item, 'properties'))
  );
  if (!coverItem) {
    const coverMeta = metas.find((m) => getAttr(m, 'name').toLowerCase() === 'cover');
    const coverId = coverMeta ? getAttr(coverMeta, 'content') || getText(coverMeta) : '';
    if (coverId) coverItem = byId.get(coverId);
  }
  if (!coverItem) {
    coverItem = manifestItems.find((item) => {
      const mime = getAttr(item, 'media-type').toLowerCase();
      const id = getAttr(item, 'id').toLowerCase();
      const href = getAttr(item, 'href').toLowerCase();
      return mime.startsWith('image/') && (id.includes('cover') || href.includes('cover') || href.includes('portada'));
    });
  }

  if (coverItem) {
    const href = getAttr(coverItem, 'href');
    const fullHref = resolveRelativePath(opfPath, href);
    const coverEntry = findZipEntry(zip, fullHref);
    if (coverEntry) {
      const bytes = await coverEntry.async('uint8array');
      const base64 = await coverEntry.async('base64');
      const mimeType = inferMimeType(fullHref, getAttr(coverItem, 'media-type'));
      const dataUrl = `data:${mimeType};base64,${base64}`;
      const { width, height } = await measureImageDataUrl(dataUrl);
      cover = {
        dataUrl,
        mimeType,
        width,
        height,
        sizeBytes: bytes.byteLength,
        sizeKb: Math.round((bytes.byteLength / 1024) * 10) / 10,
        href: fullHref,
      };
    }
  } else {
    warnings.push('Sin portada incrustada');
  }

  const relativePath =
    'webkitRelativePath' in file && typeof file.webkitRelativePath === 'string' && file.webkitRelativePath
      ? file.webkitRelativePath
      : file.name;

  return {
    id: `${relativePath}-${file.size}-${file.lastModified}`,
    filePath: relativePath,
    fileName: file.name,
    fileSizeBytes: file.size,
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

export async function readBrowserEpubFiles(files: File[]): Promise<ScanResult> {
  const epubFiles = files.filter((file) => file.name.toLowerCase().endsWith('.epub'));
  const books: EpubBook[] = [];
  const errors: EpubReadError[] = [];

  for (const file of epubFiles) {
    try {
      const book = await readBrowserEpubFile(file);
      books.push(book);
    } catch (error) {
      errors.push({
        filePath: file.name,
        fileName: file.name,
        message: error instanceof Error ? error.message : 'Error al leer el archivo EPUB.',
      });
    }
  }

  return {
    books,
    errors,
    totalFound: epubFiles.length,
  };
}
