import type {
  BookNormalizationProposal,
  DetectedLanguage,
  EpubBook,
  FieldSuggestion,
  ProviderBookMatch,
  ProviderCoverCandidate,
  ProviderName,
  ProviderSearchStatus,
  SeriesOrderSource,
} from '../../src/types/epub.ts';
import type { EpubPrepDatabase } from '../db/sqlite.ts';
import { isSpanishLanguageTag, isSynopsisContaminated } from '../epub/reader.ts';
import { queryAllProviders } from '../providers/index.ts';
import { isVerifiedAuthorAndTitleMatch, type FetchLike } from '../providers/appleBooks.ts';

const SPANISH_STOPWORDS = new Set([
  'el',
  'la',
  'los',
  'las',
  'de',
  'del',
  'un',
  'una',
  'unos',
  'unas',
  'y',
  'o',
  'que',
  'en',
  'con',
  'por',
  'para',
  'sobre',
  'entre',
  'desde',
  'hacia',
  'hasta',
  'pero',
  'como',
  'cuando',
  'donde',
  'quien',
  'sus',
  'su',
  'mi',
  'mis',
  'sin',
  'tras',
  'durante',
  'tambien',
  'mas',
  'muy',
  'todo',
  'toda',
  'todos',
  'todas',
  'historia',
  'mundo',
  'vida',
  'anos',
  'novela',
  'libro',
  'mujer',
  'hombre',
  'familia',
  'ciudad',
  'secreto',
  'amor',
  'muerte',
  'noche',
  'tiempo',
  'esta',
  'este',
  'esto',
  'son',
  'era',
  'fue',
  'habia',
  'puede',
  'solo',
  'despues',
  'antes',
  'mientras',
]);

const ENGLISH_STOPWORDS = new Set([
  'the',
  'and',
  'of',
  'to',
  'in',
  'is',
  'that',
  'for',
  'it',
  'with',
  'as',
  'was',
  'were',
  'be',
  'this',
  'by',
  'from',
  'or',
  'an',
  'are',
  'but',
  'not',
  'have',
  'had',
  'has',
  'their',
  'his',
  'her',
  'they',
  'them',
  'she',
  'he',
  'who',
  'which',
  'when',
  'where',
  'what',
  'about',
  'into',
  'through',
  'between',
  'after',
  'before',
  'while',
  'would',
  'could',
  'should',
  'will',
  'must',
  'story',
  'world',
  'book',
  'novel',
  'years',
  'life',
  'dark',
  'magic',
  'secret',
  'young',
  'girl',
  'woman',
  'man',
  'family',
  'city',
  'king',
  'queen',
  'empire',
  'edition',
  'new',
  'one',
  'two',
]);

const JUNK_TAG_PATTERNS: RegExp[] = [
  /\[(?:lectulandia|epublibre|epub|e-?pub|esp|español|castellano|calibre|kobo|kindle|pdf|mobi|azw3|v?\d+(?:\.\d+)?|r\d+(?:\.\d+)?)\]/gi,
  /\((?:lectulandia|epublibre|epub|e-?pub|esp|español|castellano|calibre|kobo|kindle|v?\d+(?:\.\d+)?|r\d+(?:\.\d+)?)\)/gi,
  /\b(?:lectulandia|epublibre)\b/gi,
  /\b(?:epub|e-pub)\b/gi,
  /\br\d+\.\d+\b/gi,
];

export function collapseSpaces(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function cleanJunkTags(value: string): string {
  let result = value.replace(/\.epub$/i, '').replace(/_/g, ' ');
  for (const pattern of JUNK_TAG_PATTERNS) {
    result = result.replace(pattern, ' ');
  }
  result = result
    .replace(/\(\s*\)/g, ' ')
    .replace(/\[\s*\]/g, ' ')
    .replace(/\s+-\s*$/g, '')
    .replace(/^\s*-\s+/g, '');
  return collapseSpaces(result);
}

/**
 * Normalizes inconsistent author initials and whitespace:
 * - "E.L. James" / "E.L.James" -> "E. L. James"
 * - "J.R.R.  Tolkien" -> "J. R. R. Tolkien"
 * - "A.J." -> "A. J."
 */
export function normalizeAuthorInitials(author: string): string {
  let cleaned = cleanJunkTags(author);
  if (!cleaned) return '';

  // Ensure a space after every single-letter initial followed by another letter (e.g., J.R.R.Tolkien -> J. R. R. Tolkien)
  let previous = '';
  while (previous !== cleaned) {
    previous = cleaned;
    cleaned = cleaned.replace(/(^|[\s-])([A-Za-zÁÉÍÓÚÑ])\.(?=[A-Za-zÁÉÍÓÚÑ])/g, '$1$2. ');
  }
  // Remove spaces before periods in initials ("E . L ." -> "E. L.")
  cleaned = cleaned.replace(/\b([A-Za-zÁÉÍÓÚÑ])\s+\./g, '$1.');

  // Convert ALL CAPS names to readable Title Case while keeping initials uppercase
  const lettersOnly = cleaned.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, '');
  if (lettersOnly.length >= 4 && lettersOnly === lettersOnly.toUpperCase()) {
    cleaned = cleaned
      .toLowerCase()
      .replace(/(^|[\s-])([a-záéíóúñ])/g, (_, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`);
  }

  return collapseSpaces(cleaned);
}

export function normalizeAuthorList(authorsRaw: string): string {
  if (!authorsRaw.trim()) return '';
  const parts = authorsRaw
    .split(/\s*(?:;|,|&|\by\b)\s*/i)
    .map((part) => normalizeAuthorInitials(part))
    .filter(Boolean);

  // If splitting on comma broke "Apellido, Nombre" single author? Detect only if original had no ";" and 2 single-word tokens
  return Array.from(new Set(parts)).join(', ');
}

export function normalizeSeriesIndex(rawIndex: string | null | undefined): string | null {
  if (!rawIndex) return null;
  const trimmed = rawIndex.trim().replace(',', '.');
  const match = trimmed.match(/^0*(\d+(?:\.\d+)?)$/);
  if (!match) return trimmed || null;
  const num = Number(match[1]);
  if (!Number.isFinite(num)) return trimmed;
  return Number.isInteger(num) ? String(num) : String(num);
}

export interface SeriesExtractionResult {
  cleanTitle: string;
  series: string | null;
  seriesIndex: string | null;
}

/**
 * Extracts series name and index from titles or filenames such as:
 * - "El despertar [Club Astarea 02]"
 * - "[Club Astarea 02] El despertar"
 * - "Dune (Las Crónicas de Dune 01)"
 * - "El imperio final - Nacidos de la Bruma, Tomo 1"
 * - "La comunidad del anillo - Libro 1"
 * - "Fundación #3"
 */
export function extractSeriesFromText(rawText: string): SeriesExtractionResult {
  let working = cleanJunkTags(rawText);
  let series: string | null = null;
  let seriesIndex: string | null = null;

  // 1. Bracketed or parenthesized series with number: [Club Astarea 02], [Saga - 03], (Trilogía X, 2)
  const bracketSeriesRegex =
    /[\[(]([^\]()]{2,70}?)(?:[\s,:-]+(?:(?:tomo|vol\.?|volumen|libro|parte|entrega|n[º°.]?)\s*)?#?\s*(\d{1,3}(?:[.,]\d+)?))\s*[\])]/i;
  const bracketMatch = working.match(bracketSeriesRegex);
  if (bracketMatch) {
    const candidateSeries = cleanJunkTags(bracketMatch[1]);
    const candidateIndex = normalizeSeriesIndex(bracketMatch[2]);
    // Ignore year-like numbers such as (2024)
    const numericVal = candidateIndex ? Number(candidateIndex) : NaN;
    if (candidateSeries && !/^\d+$/.test(candidateSeries) && numericVal < 1900) {
      series = candidateSeries;
      seriesIndex = candidateIndex;
      working = working.replace(bracketMatch[0], ' ');
    }
  }

  // 2. Trailing/inline explicit Spanish volume markers with optional series prefix:
  // e.g. "Título - Serie Tomo 3", "Título (Tomo 3)", "Título, Vol. 2", "Título #4"
  if (!seriesIndex) {
    const explicitMarkerWithSeries =
      /\s*[-–—:,]\s*([^-–—()[\]]{2,60}?)\s+(?:tomo|vol\.?|volumen|libro|parte|entrega|n[º°.]?)\s*#?\s*(\d{1,3}(?:[.,]\d+)?)\s*$/i;
    const matchWithSeries = working.match(explicitMarkerWithSeries);
    if (matchWithSeries) {
      const candidateSeries = cleanJunkTags(matchWithSeries[1]);
      if (candidateSeries && !/^(el|la|los|las|de|del)$/i.test(candidateSeries)) {
        series = candidateSeries;
        seriesIndex = normalizeSeriesIndex(matchWithSeries[2]);
        working = working.slice(0, matchWithSeries.index);
      }
    }
  }

  if (!seriesIndex) {
    const explicitMarkerOnly =
      /(?:\s*[-–—:,]\s*|\s*[\[(]\s*|\s+)(?:(?:tomo|vol\.?|volumen|libro|parte|entrega|n[º°.]?)\s*#?\s*|#\s*)(\d{1,3}(?:[.,]\d+)?)\s*[\])]?\s*$/i;
    const matchMarker = working.match(explicitMarkerOnly);
    if (matchMarker) {
      const idx = normalizeSeriesIndex(matchMarker[1]);
      if (idx && Number(idx) < 1900) {
        seriesIndex = idx;
        working = working.slice(0, matchMarker.index);
      }
    }
  }

  // 3. Filename-style 3-segment pattern: "Autor - Serie 01 - Título"
  if (!series) {
    const threeSegments = working.split(/\s+-\s+/);
    if (threeSegments.length >= 3) {
      const middle = threeSegments[1].trim();
      const midMatch = middle.match(/^(.{2,60}?)\s+#?(\d{1,3}(?:[.,]\d+)?)$/);
      if (midMatch && Number(midMatch[2]) < 1900) {
        series = cleanJunkTags(midMatch[1]);
        seriesIndex = normalizeSeriesIndex(midMatch[2]);
        working = threeSegments.slice(2).join(' - ');
      }
    }
  }

  // 4. Prequel explicit markers: "Precuela de <Serie>", "(<Serie> - Precuela)", "Prequel to <Series>"
  if (!seriesIndex) {
    const prequelWithSeries = working.match(
      /(?:\(|\[|\s*[-–—:,]\s*|^)\s*(?:una\s+|la\s+)?(?:precuela|prequel)\s+(?:de|a|to|of)\s+(?:la\s+(?:trilog[íi]a|saga|serie)\s+)?([^()[\]\-–—:,]{3,70}?)\s*[\])]?\s*$/i
    );
    if (prequelWithSeries) {
      const candidateSeries = cleanJunkTags(prequelWithSeries[1]);
      if (candidateSeries.length >= 3) {
        series = series ?? candidateSeries;
        seriesIndex = '0.5';
        working = working.slice(0, prequelWithSeries.index);
      }
    } else {
      const bracketPrequel = working.match(
        /[\[(]\s*([^[\]()\-–—:]{3,70}?)\s*[-–—:,]\s*(?:precuela|prequel)\s*[\])]/i
      );
      if (bracketPrequel) {
        const candidateSeries = cleanJunkTags(bracketPrequel[1]);
        if (candidateSeries.length >= 3) {
          series = series ?? candidateSeries;
          seriesIndex = '0.5';
          working = working.replace(bracketPrequel[0], ' ');
        }
      }
    }
  }

  const cleanTitle = collapseSpaces(
    working.replace(/^[\s\-–—:,]+/, '').replace(/[\s\-–—:,]+$/, '')
  );

  return {
    cleanTitle,
    series: series ? collapseSpaces(series) : null,
    seriesIndex,
  };
}

export function detectLanguage(text: string, declaredLang?: string): DetectedLanguage {
  const normalizedDecl = (declaredLang ?? '').trim().toLowerCase();
  const cleanText = text.trim();

  if (cleanText.length > 0) {
    const hasSpanishPunctuationOrAccents = /[áéíóúüñ¡¿]/i.test(cleanText);
    const tokens = cleanText
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((t) => t.length >= 2);

    let esScore = hasSpanishPunctuationOrAccents ? 2 : 0;
    let enScore = 0;

    for (const token of tokens) {
      if (SPANISH_STOPWORDS.has(token)) esScore += 1;
      if (ENGLISH_STOPWORDS.has(token)) enScore += 1;
    }

    if (esScore >= 2 && esScore >= enScore * 1.4) return 'es';
    if (enScore >= 2 && enScore >= esScore * 1.4) return 'en';
    if (esScore > enScore && esScore >= 1) return 'es';
    if (enScore > esScore && enScore >= 1) return 'en';
  }

  if (normalizedDecl.startsWith('es') || normalizedDecl === 'spa') return 'es';
  if (normalizedDecl.startsWith('en') || normalizedDecl === 'eng') return 'en';
  if (normalizedDecl.length >= 2) return 'other';

  return 'unknown';
}

export function isBlockedByAntiEnglishRule(params: {
  currentText: string;
  currentDeclaredLang?: string;
  candidateText: string;
  candidateDeclaredLang?: string;
  preferredLanguage?: string;
}): { blocked: boolean; reason?: string } {
  const candidate = params.candidateText.trim();
  if (!candidate) return { blocked: false };

  const current = params.currentText.trim();
  const currentLang = detectLanguage(current, params.currentDeclaredLang);
  const candidateLang = detectLanguage(candidate, params.candidateDeclaredLang);
  const preferSpanish = (params.preferredLanguage ?? 'es').toLowerCase().startsWith('es');
  const isDeclaredSpanish = isSpanishLanguageTag(params.currentDeclaredLang);

  // Strict rule: never overwrite Spanish content or a book declared as <dc:language>es</dc:language> with English content
  if (((current.length > 0 && currentLang === 'es') || isDeclaredSpanish) && candidateLang === 'en') {
    return {
      blocked: true,
      reason: 'Bloqueado por regla anti-inglés: el contenido actual está en español y el resultado propuesto está en inglés.',
    };
  }

  // Also avoid filling Spanish books with English synopses when Spanish is preferred
  if (current.length === 0 && preferSpanish && candidateLang === 'en') {
    return {
      blocked: true,
      reason: 'Omitido por regla anti-inglés: el resultado encontrado está en inglés.',
    };
  }

  return { blocked: false };
}

function getProviderLabel(provider: ProviderName): string {
  switch (provider) {
    case 'appleBooks':
      return 'Apple Books';
    case 'googleBooks':
      return 'Google Books';
    case 'openLibrary':
      return 'Open Library';
    case 'wikidata':
      return 'Wikidata';
  }
}

function parseYearFromDate(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const match = raw.match(/\b(1[4-9]\d{2}|20\d{2})\b/);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  return Number.isFinite(year) ? year : null;
}

function isExpandedVersionOfInitials(shortAuthor: string, fullAuthor: string): boolean {
  const shortTokens = shortAuthor
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\./g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const fullTokens = fullAuthor
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\./g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  if (shortTokens.length < 2 || shortTokens.length !== fullTokens.length) return false;
  if (shortTokens.at(-1) !== fullTokens.at(-1)) return false;

  let expandedAnyInitial = false;
  for (let i = 0; i < shortTokens.length - 1; i++) {
    const s = shortTokens[i];
    const f = fullTokens[i];
    if (s.length === 1 && f.length > 1 && f.startsWith(s)) {
      expandedAnyInitial = true;
    } else if (s !== f) {
      return false;
    }
  }
  return expandedAnyInitial;
}

export interface NormalizeBookDependencies {
  db?: Pick<EpubPrepDatabase, 'resolveCanonicalAuthor' | 'resolveCanonicalSeries' | 'getSettings'>;
  providerMatches?: ProviderBookMatch[];
  providerStatuses?: ProviderSearchStatus[];
  preferredLanguage?: string;
}

/**
 * Pure proposal generator: combines local cleaning rules, SQLite canonical memory,
 * provider matches, and strict anti-English protection without mutating any EPUB file.
 */
export function buildBookNormalizationProposal(
  book: EpubBook,
  deps: NormalizeBookDependencies = {}
): BookNormalizationProposal {
  const preferredLanguage =
    deps.preferredLanguage ?? deps.db?.getSettings().preferredLanguage ?? 'es';
  const suggestions: FieldSuggestion[] = [];
  const blockedNotes: string[] = [];

  // 1. Clean title and extract series/index from title or filename
  const titleSource = book.title.trim() || book.fileName.replace(/\.epub$/i, '');
  const extractedFromTitle = extractSeriesFromText(titleSource);
  const extractedFromFilename = extractSeriesFromText(book.fileName);

  const cleanedTitle = extractedFromTitle.cleanTitle || cleanJunkTags(book.fileName);
  let detectedSeries = book.series ? cleanJunkTags(book.series) : null;
  let detectedSeriesIndex = normalizeSeriesIndex(book.seriesIndex);

  if (!detectedSeries) {
    detectedSeries = extractedFromTitle.series ?? extractedFromFilename.series;
  }
  if (!detectedSeriesIndex) {
    detectedSeriesIndex = extractedFromTitle.seriesIndex ?? extractedFromFilename.seriesIndex;
  }

  // 2. Clean author & normalize initials
  const rawAuthor = book.authorDisplay || book.authors.join(', ');
  const cleanedAuthor = rawAuthor
    ? rawAuthor
        .split(/\s*,\s*/)
        .map((a) => normalizeAuthorInitials(a))
        .filter(Boolean)
        .join(', ')
    : '';

  // 3. Apply SQLite canonical mappings if available
  let canonicalAuthor: string | null = null;
  let appliedCanonicalAuthor = false;
  if (deps.db && cleanedAuthor) {
    canonicalAuthor =
      deps.db.resolveCanonicalAuthor(cleanedAuthor) ??
      deps.db.resolveCanonicalAuthor(rawAuthor);
    if (canonicalAuthor) {
      appliedCanonicalAuthor = true;
    }
  }

  let canonicalSeries: string | null = null;
  let appliedCanonicalSeries = false;
  if (deps.db && detectedSeries) {
    canonicalSeries = deps.db.resolveCanonicalSeries(detectedSeries);
    if (canonicalSeries) {
      appliedCanonicalSeries = true;
    }
  }

  const rawMatches = deps.providerMatches ?? [];
  const statuses = deps.providerStatuses ?? [];
  const queryForVerification = {
    title: cleanedTitle || book.title,
    author: canonicalAuthor ?? cleanedAuthor,
  };

  const matches: ProviderBookMatch[] = [];
  for (const match of rawMatches) {
    // Check anti-English guards on title/description before filtering so blockedNotes always records rejections
    if (match.title) {
      const titleGuard = isBlockedByAntiEnglishRule({
        currentText: book.title,
        currentDeclaredLang: book.language,
        candidateText: match.title,
        candidateDeclaredLang: match.language,
        preferredLanguage,
      });
      if (titleGuard.blocked && titleGuard.reason) {
        blockedNotes.push(
          `Título conservado en español (descartado "${match.title}" de ${getProviderLabel(match.provider)}).`
        );
      }
    }
    if (match.description) {
      const descGuard = isBlockedByAntiEnglishRule({
        currentText: book.description,
        currentDeclaredLang: book.language,
        candidateText: match.description,
        candidateDeclaredLang: match.language,
        preferredLanguage,
      });
      if (descGuard.blocked && descGuard.reason) {
        blockedNotes.push(`Sinopsis (${getProviderLabel(match.provider)}): ${descGuard.reason}`);
      }
    }

    if (queryForVerification.title && !isVerifiedAuthorAndTitleMatch(queryForVerification, match)) {
      blockedNotes.push(
        `Coincidencia descartada por no verificar autor + título normalizado (${getProviderLabel(match.provider)}: "${match.title}").`
      );
      continue;
    }

    matches.push(match);
  }

  const appleMatches = matches.filter((m) => m.provider === 'appleBooks');
  const googleMatches = matches.filter((m) => m.provider === 'googleBooks');
  const openLibMatches = matches.filter((m) => m.provider === 'openLibrary');
  const wikidataMatches = matches.filter((m) => m.provider === 'wikidata');

  const bestGoogle = googleMatches[0];
  const bestApple = appleMatches[0];
  const bestOpenLib = openLibMatches[0];
  const bestWikidata = wikidataMatches[0];
  const bestOverall = [...matches].sort((a, b) => b.score - a.score)[0];

  // Priority 1b: Check provider title/subtitle for explicit series/index markers (e.g. "(Los juegos del hambre 1)", "Libro 2", "Precuela de...")
  let seriesOrderSource: SeriesOrderSource = detectedSeriesIndex ? 'explicit' : 'none';
  let seriesIndexSourceTag: FieldSuggestion['source'] = 'normalizer';
  let seriesIndexReason = 'Índice de serie extraído o normalizado automáticamente';
  let seriesSourceTag: FieldSuggestion['source'] = canonicalSeries ? 'sqlite' : 'normalizer';
  let seriesReason = canonicalSeries
    ? 'Serie unificada desde tu diccionario canónico SQLite'
    : 'Serie detectada automáticamente desde el título o nombre de archivo';

  if (!detectedSeriesIndex) {
    const rawProviderTexts: Array<{ text: string; provider: ProviderName } | null> = [
      bestGoogle?.subtitle ? { text: bestGoogle.subtitle, provider: 'googleBooks' } : null,
      bestGoogle?.title ? { text: bestGoogle.title, provider: 'googleBooks' } : null,
      bestApple?.title ? { text: bestApple.title, provider: 'appleBooks' } : null,
    ];
    const providerTexts = rawProviderTexts.filter(
      (entry): entry is { text: string; provider: ProviderName } => entry !== null
    );

    for (const entry of providerTexts) {
      const fromProv = extractSeriesFromText(entry.text);
      if (fromProv.seriesIndex) {
        detectedSeriesIndex = fromProv.seriesIndex;
        if (!detectedSeries && fromProv.series) {
          detectedSeries = fromProv.series;
          if (deps.db) {
            canonicalSeries = deps.db.resolveCanonicalSeries(detectedSeries);
            if (canonicalSeries) appliedCanonicalSeries = true;
          }
          seriesSourceTag = canonicalSeries ? 'sqlite' : entry.provider;
          seriesReason = canonicalSeries
            ? 'Serie unificada desde tu diccionario canónico SQLite'
            : `Serie detectada en el subtítulo de ${getProviderLabel(entry.provider)}`;
        }
        seriesOrderSource = 'providerSubtitle';
        seriesIndexSourceTag = entry.provider;
        seriesIndexReason = `Índice explícito detectado en ${getProviderLabel(entry.provider)}`;
        break;
      }
    }
  }

  // Priority 2: Wikidata P179 (series) + P1545 (series ordinal)
  if (!detectedSeriesIndex && bestWikidata?.seriesIndex) {
    detectedSeriesIndex = normalizeSeriesIndex(bestWikidata.seriesIndex);
    if (detectedSeriesIndex) {
      seriesOrderSource = 'wikidata';
      seriesIndexSourceTag = 'wikidata';
      seriesIndexReason = 'Orden oficial de la saga obtenido desde Wikidata (P179 / P1545)';
    }
  }
  if (!detectedSeries && bestWikidata?.series) {
    detectedSeries = cleanJunkTags(bestWikidata.series);
    if (deps.db && detectedSeries) {
      canonicalSeries = deps.db.resolveCanonicalSeries(detectedSeries);
      if (canonicalSeries) appliedCanonicalSeries = true;
    }
    seriesSourceTag = canonicalSeries ? 'sqlite' : 'wikidata';
    seriesReason = canonicalSeries
      ? 'Serie unificada desde tu diccionario canónico SQLite'
      : 'Saga identificada desde Wikidata (P179)';
  }

  // Priority 3: First publish year (Open Library first_publish_year -> Wikidata P577 -> earliest provider/book year)
  const candidateYears = [
    bestOpenLib?.firstPublishYear ?? null,
    bestWikidata?.firstPublishYear ?? null,
    parseYearFromDate(bestOpenLib?.date),
    parseYearFromDate(bestWikidata?.date),
    parseYearFromDate(bestGoogle?.date),
    parseYearFromDate(bestApple?.date),
    parseYearFromDate(book.date),
  ].filter((y): y is number => typeof y === 'number' && y >= 1400 && y <= 2100);

  const firstPublishYear =
    bestOpenLib?.firstPublishYear ??
    bestWikidata?.firstPublishYear ??
    (candidateYears.length > 0 ? Math.min(...candidateYears) : null);

  if (seriesOrderSource === 'none' && firstPublishYear !== null) {
    seriesOrderSource = 'publishYear';
  }

  const currentTitleLanguage = detectLanguage(book.title, book.language);
  const currentDescriptionLanguage = detectLanguage(book.description, book.language);

  // --- TITLE proposal ---
  let proposedTitle = cleanedTitle;
  let titleSourceTag: FieldSuggestion['source'] = 'normalizer';
  let titleReason = 'Limpieza de etiquetas, espacios o patrón de saga en el título';

  if (!book.title.trim() && bestOverall?.title) {
    const antiEn = isBlockedByAntiEnglishRule({
      currentText: book.title,
      currentDeclaredLang: book.language,
      candidateText: bestOverall.title,
      candidateDeclaredLang: bestOverall.language,
      preferredLanguage,
    });
    if (!antiEn.blocked) {
      proposedTitle = cleanJunkTags(bestOverall.title);
      titleSourceTag = bestOverall.provider;
      titleReason = `Título completado desde ${getProviderLabel(bestOverall.provider)}`;
    } else if (antiEn.reason) {
      blockedNotes.push(`Título (${getProviderLabel(bestOverall.provider)}): ${antiEn.reason}`);
    }
  } else if (bestOverall?.title && book.title.trim()) {
    // Check if top provider returned an English title for a Spanish book so we explicitly verify & report anti-English guard
    const antiEn = isBlockedByAntiEnglishRule({
      currentText: book.title,
      currentDeclaredLang: book.language,
      candidateText: bestOverall.title,
      candidateDeclaredLang: bestOverall.language,
      preferredLanguage,
    });
    if (antiEn.blocked && antiEn.reason) {
      blockedNotes.push(
        `Título conservado en español (descartado "${bestOverall.title}" de ${getProviderLabel(bestOverall.provider)}).`
      );
    }
  }

  if (proposedTitle && proposedTitle !== book.title.trim()) {
    suggestions.push({
      field: 'title',
      currentValue: book.title,
      proposedValue: proposedTitle,
      source: titleSourceTag,
      reason: titleReason,
    });
  }

  // --- AUTHOR proposal ---
  if (canonicalAuthor && canonicalAuthor !== rawAuthor.trim()) {
    suggestions.push({
      field: 'author',
      currentValue: rawAuthor,
      proposedValue: canonicalAuthor,
      source: 'sqlite',
      reason: 'Autor unificado desde tu diccionario canónico SQLite',
    });
  } else if (!rawAuthor.trim() && bestOverall?.authors[0]) {
    const providerAuthor = normalizeAuthorInitials(bestOverall.authors.join(', '));
    suggestions.push({
      field: 'author',
      currentValue: rawAuthor,
      proposedValue: providerAuthor,
      source: bestOverall.provider,
      reason: `Autor completado desde ${getProviderLabel(bestOverall.provider)}`,
    });
  } else {
    // Check if Open Library or another provider offers full expanded author name for initials (e.g. L. M. Montgomery -> Lucy Maud Montgomery)
    const providerAuthors = [
      ...(bestOpenLib?.authors ?? []).map((a) => ({ author: a, provider: 'openLibrary' as const })),
      ...(bestGoogle?.authors ?? []).map((a) => ({ author: a, provider: 'googleBooks' as const })),
      ...(bestApple?.authors ?? []).map((a) => ({ author: a, provider: 'appleBooks' as const })),
    ];
    const expandedMatch = cleanedAuthor
      ? providerAuthors.find((cand) => isExpandedVersionOfInitials(cleanedAuthor, cand.author))
      : undefined;

    if (expandedMatch && expandedMatch.author !== rawAuthor.trim()) {
      suggestions.push({
        field: 'author',
        currentValue: rawAuthor,
        proposedValue: expandedMatch.author,
        source: expandedMatch.provider,
        reason: `Nombre completo sugerido desde ${getProviderLabel(expandedMatch.provider)}`,
      });
    } else if (cleanedAuthor && cleanedAuthor !== rawAuthor.trim()) {
      suggestions.push({
        field: 'author',
        currentValue: rawAuthor,
        proposedValue: cleanedAuthor,
        source: 'normalizer',
        reason: 'Normalización de iniciales y espacios del autor',
      });
    }
  }

  // --- SERIES proposal ---
  const finalSeries = canonicalSeries ?? detectedSeries;
  if (finalSeries && finalSeries !== (book.series ?? '').trim()) {
    suggestions.push({
      field: 'series',
      currentValue: book.series ?? '',
      proposedValue: finalSeries,
      source: canonicalSeries ? 'sqlite' : seriesSourceTag,
      reason: canonicalSeries
        ? 'Serie unificada desde tu diccionario canónico SQLite'
        : seriesReason,
    });
  }

  // --- SERIES INDEX proposal ---
  if (detectedSeriesIndex && detectedSeriesIndex !== (book.seriesIndex ?? '').trim()) {
    suggestions.push({
      field: 'seriesIndex',
      currentValue: book.seriesIndex ?? '',
      proposedValue: detectedSeriesIndex,
      source: seriesIndexSourceTag,
      reason: seriesIndexReason,
    });
  }

  // --- DESCRIPTION proposal (priority: Google Books ES -> Apple Books ES, strictly anti-English) ---
  const descCandidates: Array<{ text: string; lang: string; provider: ProviderName }> = [];
  if (bestGoogle?.description) {
    descCandidates.push({
      text: bestGoogle.description,
      lang: bestGoogle.language,
      provider: 'googleBooks',
    });
  }
  if (bestApple?.description) {
    descCandidates.push({
      text: bestApple.description,
      lang: bestApple.language,
      provider: 'appleBooks',
    });
  }

  for (const cand of descCandidates) {
    const antiEn = isBlockedByAntiEnglishRule({
      currentText: book.description,
      currentDeclaredLang: book.language,
      candidateText: cand.text,
      candidateDeclaredLang: cand.lang,
      preferredLanguage,
    });

    if (antiEn.blocked) {
      blockedNotes.push(`Sinopsis (${getProviderLabel(cand.provider)}): ${antiEn.reason}`);
      continue;
    }

    const currentTrimmed = book.description.trim();
    const currentLen = currentTrimmed.length;
    const currentIsEnglishInSpanishBook =
      isSpanishLanguageTag(book.language, book.title) &&
      currentLen > 0 &&
      detectLanguage(currentTrimmed) === 'en';
    const currentIsContaminated = isSynopsisContaminated(currentTrimmed);
    const isMeaningfullyBetter =
      currentLen === 0 ||
      currentIsEnglishInSpanishBook ||
      currentIsContaminated ||
      (currentLen < 80 && cand.text.length > currentLen + 60);

    if (isMeaningfullyBetter && cand.text !== currentTrimmed) {
      suggestions.push({
        field: 'description',
        currentValue: book.description,
        proposedValue: cand.text,
        source: cand.provider,
        reason:
          currentLen === 0 || currentIsEnglishInSpanishBook || currentIsContaminated
            ? `Sinopsis en español completada desde ${getProviderLabel(cand.provider)}`
            : `Sinopsis ampliada en español desde ${getProviderLabel(cand.provider)}`,
      });
      break;
    }
  }

  // --- PUBLISHER proposal (priority: Google Books -> Open Library) ---
  if (!book.publisher.trim()) {
    const pubCand = [bestGoogle, bestOpenLib].find((m) => Boolean(m?.publisher));
    if (pubCand?.publisher) {
      suggestions.push({
        field: 'publisher',
        currentValue: book.publisher,
        proposedValue: pubCand.publisher,
        source: pubCand.provider,
        reason: `Editorial obtenida desde ${getProviderLabel(pubCand.provider)}`,
      });
    }
  }

  // --- DATE proposal (prefer firstPublishYear from Open Library / Wikidata when original date is empty) ---
  if (!book.date.trim()) {
    const dateCand = [bestOpenLib, bestWikidata, bestGoogle, bestApple].find((m) =>
      Boolean(m?.date)
    );
    if (dateCand?.date) {
      suggestions.push({
        field: 'date',
        currentValue: book.date,
        proposedValue: dateCand.date,
        source: dateCand.provider,
        reason: `Año/fecha de primera publicación obtenida desde ${getProviderLabel(dateCand.provider)}`,
      });
    }
  }

  // --- ISBN proposal (priority: Google Books -> Open Library) ---
  if (!book.isbn.trim()) {
    const isbnCand = [bestGoogle, bestOpenLib].find((m) => Boolean(m?.isbn));
    if (isbnCand?.isbn) {
      suggestions.push({
        field: 'isbn',
        currentValue: book.isbn,
        proposedValue: isbnCand.isbn,
        source: isbnCand.provider,
        reason: `ISBN obtenido desde ${getProviderLabel(isbnCand.provider)}`,
      });
    }
  }

  // --- LANGUAGE proposal ---
  if (!book.language.trim() && (currentTitleLanguage === 'es' || currentDescriptionLanguage === 'es')) {
    suggestions.push({
      field: 'language',
      currentValue: book.language,
      proposedValue: 'es',
      source: 'normalizer',
      reason: 'Idioma español detectado automáticamente en los metadatos',
    });
  }

  // --- COVER CANDIDATES (priority: Apple Books HD 1000x1500 -> Google Books -> Open Library) ---
  const seenUrls = new Set<string>();
  const coverCandidates: ProviderCoverCandidate[] = [];
  const orderedForCovers = [...appleMatches, ...googleMatches, ...openLibMatches];

  for (const match of orderedForCovers) {
    if (!match.coverUrl || seenUrls.has(match.coverUrl)) continue;
    seenUrls.add(match.coverUrl);
    coverCandidates.push({
      provider: match.provider,
      url: match.coverUrl,
      width: match.coverWidth,
      height: match.coverHeight,
      label:
        match.provider === 'appleBooks'
          ? 'Apple Books HD'
          : match.provider === 'googleBooks'
            ? 'Google Books'
            : 'Open Library',
    });
    if (coverCandidates.length >= 6) break;
  }

  return {
    bookId: book.id,
    cleanedTitle,
    cleanedAuthor: canonicalAuthor ?? cleanedAuthor,
    detectedSeries: finalSeries,
    detectedSeriesIndex,
    firstPublishYear,
    seriesOrderSource,
    currentTitleLanguage,
    currentDescriptionLanguage,
    suggestions,
    blockedNotes: Array.from(new Set(blockedNotes)),
    coverCandidates,
    providerStatuses: statuses,
    appliedCanonicalAuthor,
    appliedCanonicalSeries,
  };
}

export async function normalizeAndSearchBook(
  book: EpubBook,
  options?: {
    db?: EpubPrepDatabase;
    timeoutMs?: number;
    fetchFn?: FetchLike;
  }
): Promise<BookNormalizationProposal> {
  const preClean = extractSeriesFromText(book.title.trim() || book.fileName.replace(/\.epub$/i, ''));
  const preAuthor = normalizeAuthorInitials(book.authorDisplay || book.authors[0] || '');
  const resolvedAuthor = options?.db?.resolveCanonicalAuthor(preAuthor) ?? preAuthor;

  const { matches, statuses } = await queryAllProviders(
    {
      title: preClean.cleanTitle || book.title,
      author: resolvedAuthor,
      isbn: book.isbn,
      language: book.language || 'es',
    },
    {
      timeoutMs: options?.timeoutMs,
      fetchFn: options?.fetchFn,
    }
  );

  return buildBookNormalizationProposal(book, {
    db: options?.db,
    providerMatches: matches,
    providerStatuses: statuses,
  });
}

export async function normalizeAndSearchBatch(
  books: EpubBook[],
  options?: {
    db?: EpubPrepDatabase;
    concurrency?: number;
    timeoutMs?: number;
    fetchFn?: FetchLike;
  }
): Promise<BookNormalizationProposal[]> {
  const concurrency = Math.max(1, Math.min(4, options?.concurrency ?? 3));
  const results: BookNormalizationProposal[] = new Array(books.length);
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (cursor < books.length) {
      const idx = cursor++;
      results[idx] = await normalizeAndSearchBook(books[idx], {
        db: options?.db,
        timeoutMs: options?.timeoutMs,
        fetchFn: options?.fetchFn,
      });
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, books.length) }, () => worker())
  );

  return results;
}
