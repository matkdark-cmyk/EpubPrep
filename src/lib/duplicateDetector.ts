import type {
  BookDraft,
  BookNormalizationProposal,
  EpubBook,
} from '../types/epub.ts';

export interface BookCopyQualityEvaluation {
  score: number;
  isDamaged: boolean;
  damageReasons: string[];
  isSpanish: boolean;
  coverWidth: number | null;
  coverHeight: number | null;
  coverSummary: string;
  protectsHighResOriginal: boolean;
  fileSizeKb: number;
  strengths: string[];
  weaknesses: string[];
}

export interface CanonicalWorkIdentity {
  /** Canonical work key (independent of split-part marker) */
  baseWorkKey: string;
  /** Group key used for duplicate clustering (includes splitPart so Part I & Part II are NOT merged) */
  duplicateGroupKey: string;
  /** Normalized canonical display label for the work */
  canonicalLabel: string;
  /** Normalized author surname/key */
  authorKey: string;
  /** Explicit split volume marker if present (e.g. "1", "2") */
  splitPart: string | null;
  /** Known canonical series name if matched via ES/EN equivalence table */
  canonicalSeries: string | null;
  /** Known official index if matched via ES/EN equivalence table */
  canonicalIndex: string | null;
}

export interface AnalyzedDuplicateGroup {
  groupKey: string;
  baseWorkKey: string;
  canonicalLabel: string;
  recommendedKeep: EpubBook;
  recommendedDiscards: Array<{
    book: EpubBook;
    reason: string;
    isDamaged: boolean;
    quality: BookCopyQualityEvaluation;
  }>;
  keepQuality: BookCopyQualityEvaluation;
  allEvaluations: Record<string, BookCopyQualityEvaluation>;
}

export interface DuplicateAnalysisReport {
  groups: AnalyzedDuplicateGroup[];
  damagedSingles: Array<{
    book: EpubBook;
    reason: string;
    quality: BookCopyQualityEvaluation;
  }>;
  splitVolumeWarnings: string[];
  evaluationsById: Record<string, BookCopyQualityEvaluation>;
  identitiesById: Record<string, CanonicalWorkIdentity>;
}

interface CanonicalWorkEntry {
  canonicalKey: string;
  canonicalTitle: string;
  canonicalSeries: string;
  canonicalIndex: string;
  aliases: string[];
}

/**
 * Built-in ES/EN equivalence table for popular multi-edition literary sagas so that
 * editions in English, Spanish, or prefixed with series names collapse into one canonical work.
 */
const CANONICAL_WORK_EQUIVALENCES: ReadonlyArray<CanonicalWorkEntry> = [
  // Canción de hielo y fuego
  {
    canonicalKey: 'juego de tronos',
    canonicalTitle: 'Juego de tronos',
    canonicalSeries: 'Canción de hielo y fuego',
    canonicalIndex: '1',
    aliases: [
      'juego de tronos',
      'a game of thrones',
      'game of thrones',
      'cancion de hielo y fuego 1',
      'cancion de hielo y fuego i',
      'cdhyf 1',
    ],
  },
  {
    canonicalKey: 'choque de reyes',
    canonicalTitle: 'Choque de reyes',
    canonicalSeries: 'Canción de hielo y fuego',
    canonicalIndex: '2',
    aliases: [
      'choque de reyes',
      'a clash of kings',
      'clash of kings',
      'cancion de hielo y fuego 2',
      'cancion de hielo y fuego ii',
      'cdhyf 2',
    ],
  },
  {
    canonicalKey: 'tormenta de espadas',
    canonicalTitle: 'Tormenta de espadas',
    canonicalSeries: 'Canción de hielo y fuego',
    canonicalIndex: '3',
    aliases: [
      'tormenta de espadas',
      'a storm of swords',
      'storm of swords',
      'cancion de hielo y fuego 3',
      'cancion de hielo y fuego iii',
      'cdhyf 3',
    ],
  },
  {
    canonicalKey: 'festin de cuervos',
    canonicalTitle: 'Festín de cuervos',
    canonicalSeries: 'Canción de hielo y fuego',
    canonicalIndex: '4',
    aliases: [
      'festin de cuervos',
      'a feast for crows',
      'feast for crows',
      'cancion de hielo y fuego 4',
      'cancion de hielo y fuego iv',
      'cdhyf 4',
    ],
  },
  {
    canonicalKey: 'danza de dragones',
    canonicalTitle: 'Danza de dragones',
    canonicalSeries: 'Canción de hielo y fuego',
    canonicalIndex: '5',
    aliases: [
      'danza de dragones',
      'a dance with dragons',
      'dance with dragons',
      'cancion de hielo y fuego 5',
      'cancion de hielo y fuego v',
      'cdhyf 5',
    ],
  },
  // El señor de los anillos
  {
    canonicalKey: 'la comunidad del anillo',
    canonicalTitle: 'La comunidad del anillo',
    canonicalSeries: 'El señor de los anillos',
    canonicalIndex: '1',
    aliases: ['la comunidad del anillo', 'the fellowship of the ring', 'fellowship of the ring'],
  },
  {
    canonicalKey: 'las dos torres',
    canonicalTitle: 'Las dos torres',
    canonicalSeries: 'El señor de los anillos',
    canonicalIndex: '2',
    aliases: ['las dos torres', 'the two towers', 'two towers'],
  },
  {
    canonicalKey: 'el retorno del rey',
    canonicalTitle: 'El retorno del rey',
    canonicalSeries: 'El señor de los anillos',
    canonicalIndex: '3',
    aliases: ['el retorno del rey', 'the return of the king', 'return of the king'],
  },
  // Harry Potter
  {
    canonicalKey: 'harry potter y la piedra filosofal',
    canonicalTitle: 'Harry Potter y la piedra filosofal',
    canonicalSeries: 'Harry Potter',
    canonicalIndex: '1',
    aliases: [
      'harry potter y la piedra filosofal',
      'la piedra filosofal',
      'harry potter and the philosopher s stone',
      'harry potter and the philosophers stone',
      'harry potter and the sorcerer s stone',
      'harry potter and the sorcerers stone',
    ],
  },
  {
    canonicalKey: 'harry potter y la camara secreta',
    canonicalTitle: 'Harry Potter y la cámara secreta',
    canonicalSeries: 'Harry Potter',
    canonicalIndex: '2',
    aliases: [
      'harry potter y la camara secreta',
      'la camara secreta',
      'harry potter and the chamber of secrets',
    ],
  },
  {
    canonicalKey: 'harry potter y el prisionero de azkaban',
    canonicalTitle: 'Harry Potter y el prisionero de Azkaban',
    canonicalSeries: 'Harry Potter',
    canonicalIndex: '3',
    aliases: [
      'harry potter y el prisionero de azkaban',
      'el prisionero de azkaban',
      'harry potter and the prisoner of azkaban',
    ],
  },
  {
    canonicalKey: 'harry potter y el caliz de fuego',
    canonicalTitle: 'Harry Potter y el cáliz de fuego',
    canonicalSeries: 'Harry Potter',
    canonicalIndex: '4',
    aliases: [
      'harry potter y el caliz de fuego',
      'el caliz de fuego',
      'harry potter and the goblet of fire',
    ],
  },
  {
    canonicalKey: 'harry potter y la orden del fenix',
    canonicalTitle: 'Harry Potter y la Orden del Fénix',
    canonicalSeries: 'Harry Potter',
    canonicalIndex: '5',
    aliases: [
      'harry potter y la orden del fenix',
      'la orden del fenix',
      'harry potter and the order of the phoenix',
    ],
  },
  {
    canonicalKey: 'harry potter y el misterio del principe',
    canonicalTitle: 'Harry Potter y el misterio del príncipe',
    canonicalSeries: 'Harry Potter',
    canonicalIndex: '6',
    aliases: [
      'harry potter y el misterio del principe',
      'el misterio del principe',
      'harry potter and the half blood prince',
    ],
  },
  {
    canonicalKey: 'harry potter y las reliquias de la muerte',
    canonicalTitle: 'Harry Potter y las reliquias de la muerte',
    canonicalSeries: 'Harry Potter',
    canonicalIndex: '7',
    aliases: [
      'harry potter y las reliquias de la muerte',
      'las reliquias de la muerte',
      'harry potter and the deathly hallows',
    ],
  },
  // Los juegos del hambre
  {
    canonicalKey: 'los juegos del hambre',
    canonicalTitle: 'Los juegos del hambre',
    canonicalSeries: 'Los juegos del hambre',
    canonicalIndex: '1',
    aliases: ['los juegos del hambre', 'the hunger games', 'hunger games'],
  },
  {
    canonicalKey: 'en llamas',
    canonicalTitle: 'En llamas',
    canonicalSeries: 'Los juegos del hambre',
    canonicalIndex: '2',
    aliases: ['en llamas', 'catching fire'],
  },
  {
    canonicalKey: 'sinsajo',
    canonicalTitle: 'Sinsajo',
    canonicalSeries: 'Los juegos del hambre',
    canonicalIndex: '3',
    aliases: ['sinsajo', 'mockingjay'],
  },
  // Nacidos de la bruma (Mistborn)
  {
    canonicalKey: 'el imperio final',
    canonicalTitle: 'El imperio final',
    canonicalSeries: 'Nacidos de la bruma',
    canonicalIndex: '1',
    aliases: ['el imperio final', 'the final empire', 'final empire', 'mistborn 1'],
  },
  {
    canonicalKey: 'el pozo de la ascension',
    canonicalTitle: 'El pozo de la ascensión',
    canonicalSeries: 'Nacidos de la bruma',
    canonicalIndex: '2',
    aliases: ['el pozo de la ascension', 'the well of ascension', 'well of ascension'],
  },
  {
    canonicalKey: 'el heroe de las eras',
    canonicalTitle: 'El héroe de las eras',
    canonicalSeries: 'Nacidos de la bruma',
    canonicalIndex: '3',
    aliases: ['el heroe de las eras', 'the hero of ages', 'hero of ages'],
  },
  // El archivo de las tormentas
  {
    canonicalKey: 'el camino de los reyes',
    canonicalTitle: 'El camino de los reyes',
    canonicalSeries: 'El archivo de las tormentas',
    canonicalIndex: '1',
    aliases: ['el camino de los reyes', 'the way of kings', 'way of kings'],
  },
  {
    canonicalKey: 'palabras radiantes',
    canonicalTitle: 'Palabras radiantes',
    canonicalSeries: 'El archivo de las tormentas',
    canonicalIndex: '2',
    aliases: ['palabras radiantes', 'words of radiance'],
  },
  {
    canonicalKey: 'juramentada',
    canonicalTitle: 'Juramentada',
    canonicalSeries: 'El archivo de las tormentas',
    canonicalIndex: '3',
    aliases: ['juramentada', 'oathbringer'],
  },
  {
    canonicalKey: 'el ritmo de la guerra',
    canonicalTitle: 'El ritmo de la guerra',
    canonicalSeries: 'El archivo de las tormentas',
    canonicalIndex: '4',
    aliases: ['el ritmo de la guerra', 'rhythm of war'],
  },
  // Crónica del asesino de reyes
  {
    canonicalKey: 'el nombre del viento',
    canonicalTitle: 'El nombre del viento',
    canonicalSeries: 'Crónica del asesino de reyes',
    canonicalIndex: '1',
    aliases: ['el nombre del viento', 'the name of the wind', 'name of the wind'],
  },
  {
    canonicalKey: 'el temor de un hombre sabio',
    canonicalTitle: 'El temor de un hombre sabio',
    canonicalSeries: 'Crónica del asesino de reyes',
    canonicalIndex: '2',
    aliases: ['el temor de un hombre sabio', 'the wise man s fear', 'the wise mans fear'],
  },
];

const WORK_ALIAS_LOOKUP = new Map<string, CanonicalWorkEntry>();
for (const entry of CANONICAL_WORK_EQUIVALENCES) {
  WORK_ALIAS_LOOKUP.set(entry.canonicalKey, entry);
  for (const alias of entry.aliases) {
    WORK_ALIAS_LOOKUP.set(alias, entry);
  }
}

const KNOWN_SERIES_PREFIX_PATTERNS: ReadonlyArray<RegExp> = [
  /^(?:canci[oó]n\s+de\s+hielo\s+y\s+fuego|a\s+song\s+of\s+ice\s+and\s+fire|cdhyf|asoiaf)\s*(?:[-–—:|]\s*)?(?:(?:libro|tomo|vol\.?|volumen|book|#)\s*)?(?:\d+(?:[.,]\d+)?|[ivx]{1,4})?\s*(?:[-–—:|]\s*)?/i,
  /^(?:el\s+se[nñ]or\s+de\s+los\s+anillos|lord\s+of\s+the\s+rings|esdla)\s*(?:[-–—:|]\s*)?(?:(?:libro|tomo|vol\.?|#)\s*)?(?:\d+|[ivx]{1,4})?\s*(?:[-–—:|]\s*)?/i,
  /^(?:nacidos\s+de\s+la\s+bruma|mistborn)\s*(?:[-–—:|]\s*)?(?:(?:libro|tomo|vol\.?|#)\s*)?(?:\d+|[ivx]{1,4})?\s*(?:[-–—:|]\s*)?/i,
  /^(?:el\s+archivo\s+de\s+las\s+tormentas|stormlight\s+archive)\s*(?:[-–—:|]\s*)?(?:(?:libro|tomo|vol\.?|#)\s*)?(?:\d+|[ivx]{1,4})?\s*(?:[-–—:|]\s*)?/i,
];

const EDITION_NOISE_PATTERNS: ReadonlyArray<RegExp> = [
  /\.epub$/gi,
  /\[[^\]]*(?:edici[oó]n|ilustrad|coleccion|aniversario|bolsillo|pocket|epub|lectulandia|epublibre|gigamesh|salamandra|minotauro|debolsillo|plaza|nova|spanish|espa[nñ]ol|v\d|rev\.?\s*\d|completo|corregid)[^\]]*\]/gi,
  /\([^)]*(?:edici[oó]n|ilustrad|coleccion|aniversario|bolsillo|pocket|epub|lectulandia|epublibre|gigamesh|salamandra|minotauro|debolsillo|plaza|nova|spanish|espa[nñ]ol|v\d|rev\.?\s*\d|completo|corregid|libro|tomo|book|#)[^)]*\)/gi,
  /\b(?:edici[oó]n\s+(?:ilustrada|especial|coleccionista|bolsillo|revisada|definitiva|conmemorativa|\d+\s*aniversario)|spanish\s+edition|illustrated\s+edition|collector'?s?\s+edition)\b/gi,
  /\b(?:gigamesh|salamandra|debolsillo|minotauro|plaza\s*&?\s*jan[eé]s|epublibre|lectulandia|ebook\s+gratis)\b/gi,
  /\b(?:v\d+(?:\.\d+)*|rev\.?\s*\d+(?:\.\d+)*)\b/gi,
];

export function normalizeCanonicalText(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function romanToPartNumber(raw: string): string | null {
  const upper = raw.trim().toUpperCase();
  const map: Record<string, string> = {
    I: '1',
    II: '2',
    III: '3',
    IV: '4',
    '1': '1',
    '2': '2',
    '3': '3',
    '4': '4',
  };
  return map[upper] ?? null;
}

/**
 * Extracts an explicit split-volume marker (e.g. "Tormenta de espadas I" vs "II",
 * "Parte 1" / "Parte 2", "Volumen I" / "Volumen II", "1ª parte" / "2ª parte").
 * Careful NOT to confuse series numbering like "Libro 1" or "Tomo 1" with an internal split part.
 */
export function extractSplitVolumePart(rawTitle: string): {
  cleaned: string;
  splitPart: string | null;
} {
  let working = rawTitle.replace(/\.epub$/i, '').trim();

  // Explicit "Parte 1 / Parte II / 1ª parte / 2da parte / Primera parte / Segunda parte / Vol. I / Volumen II"
  const explicitPatterns: ReadonlyArray<RegExp> = [
    /(?:\s*[-–—:,(\[]\s*|\s+)(?:parte|part)\s*(I{1,3}|IV|[1-4])\s*[)\]]?$/i,
    /(?:\s*[-–—:,(\[]\s*|\s+)([1-4])[ªa°o]?\s*(?:parte|part)\s*[)\]]?$/i,
    /(?:\s*[-–—:,(\[]\s*|\s+)(?:volumen|vol\.?)\s*(I{1,3}|IV|[1-4])\s*[)\]]?$/i,
  ];

  for (const re of explicitPatterns) {
    const m = working.match(re);
    if (m?.[1]) {
      const partNum = romanToPartNumber(m[1]);
      if (partNum) {
        working = working.slice(0, m.index).replace(/[-–—:,\s]+$/, '').trim();
        return { cleaned: working, splitPart: partNum };
      }
    }
  }

  // Words "Primera parte" / "Segunda parte"
  const wordPartMatch = working.match(
    /(?:\s*[-–—:,(\[]\s*|\s+)(primera|segunda|tercera)\s+parte\s*[)\]]?$/i
  );
  if (wordPartMatch?.[1]) {
    const word = wordPartMatch[1].toLowerCase();
    const partNum = word === 'primera' ? '1' : word === 'segunda' ? '2' : '3';
    working = working.slice(0, wordPartMatch.index).replace(/[-–—:,\s]+$/, '').trim();
    return { cleaned: working, splitPart: partNum };
  }

  // Trailing standalone Roman numeral I / II / III (like "Tormenta de espadas I" / "Tormenta de espadas II")
  // Only when preceded by at least 2 words so we don't misread short single-word titles
  const trailingRoman = working.match(/^(.+\s+\S+)\s+(I|II|III)\s*(?:\([^)]*\))?$/);
  if (trailingRoman?.[1] && trailingRoman?.[2]) {
    const partNum = romanToPartNumber(trailingRoman[2]);
    if (partNum) {
      return {
        cleaned: trailingRoman[1].replace(/[-–—:,\s]+$/, '').trim(),
        splitPart: partNum,
      };
    }
  }

  return { cleaned: working, splitPart: null };
}

/**
 * Strips edition/publisher tags, misplaced series prefixes, leading/trailing book numbers,
 * and normalizes author/title noise to extract the true work core.
 */
export function stripEditionAndSeriesNoise(
  rawTitle: string,
  seriesHint?: string | null,
  authorHint?: string | null
): string {
  let text = rawTitle.trim();
  if (!text) return '';

  // Remove noise tags & publisher/edition labels
  for (const re of EDITION_NOISE_PATTERNS) {
    text = text.replace(re, ' ');
  }

  // Remove empty brackets/parentheses left behind
  text = text.replace(/\[\s*\]|\(\s*\)/g, ' ').replace(/\s+/g, ' ').trim();

  // Remove leading author prefix from filenames like "George R. R. Martin - Juego de tronos"
  if (authorHint && authorHint.trim().length >= 4) {
    const normAuthor = normalizeCanonicalText(authorHint);
    const dashIdx = text.search(/\s+[-–—]\s+/);
    if (dashIdx > 2 && dashIdx < 50) {
      const prefixNorm = normalizeCanonicalText(text.slice(0, dashIdx));
      if (
        prefixNorm &&
        (prefixNorm === normAuthor ||
          normAuthor.includes(prefixNorm) ||
          prefixNorm.includes(normAuthor))
      ) {
        text = text.slice(dashIdx).replace(/^\s*[-–—]\s*/, '').trim();
      }
    }
  }

  // Remove known multi-edition saga prefixes (e.g. "Canción de Hielo y Fuego 1 - Juego de Tronos")
  for (const re of KNOWN_SERIES_PREFIX_PATTERNS) {
    const stripped = text.replace(re, '').trim();
    if (stripped.length >= 4) {
      text = stripped;
    }
  }

  // Remove explicit series prefix if seriesHint matches the start of the title
  if (seriesHint && seriesHint.trim().length >= 3) {
    const normSeries = normalizeCanonicalText(seriesHint);
    const normCurrent = normalizeCanonicalText(text);
    if (normSeries && normCurrent.startsWith(normSeries) && normCurrent.length > normSeries.length + 3) {
      const escapedWords = seriesHint
        .trim()
        .split(/\s+/)
        .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('\\s+');
      const seriesPrefixRe = new RegExp(
        `^${escapedWords}\\s*(?:[-–—:|]\\s*)?(?:(?:libro|tomo|vol\\.?|volumen|book|#)\\s*)?(?:\\d+(?:[.,]\\d+)?|[ivx]{1,4})?\\s*(?:[-–—:|]\\s*)?`,
        'i'
      );
      const stripped = text.replace(seriesPrefixRe, '').trim();
      if (stripped.length >= 4) {
        text = stripped;
      }
    }
  }

  // Remove misplaced leading numbering ("01 - ", "Tomo 1: ", "Libro 02 - ", "#3 ")
  text = text
    .replace(/^(?:(?:libro|tomo|book|vol\.?|volumen)\s*)?#?\s*\d{1,3}(?:[.,]\d+)?\s*(?:[-–—:.)]\s*|\s+)/i, '')
    .replace(/\s*[-–—:,]\s*(?:libro|tomo|book|#)\s*\d+(?:[.,]\d+)?\s*$/i, '')
    .replace(/\s+#\d+(?:[.,]\d+)?\s*$/i, '')
    .replace(/^[-–—:,\s]+|[-–—:,\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  return text;
}

/**
 * Normalizes author names across formats ("Martin, George R.R." == "George R. R. Martin")
 * returning a stable surname-oriented key.
 */
export function normalizeAuthorCanonicalKey(rawAuthor: string): string {
  const clean = rawAuthor.trim();
  if (!clean) return '';

  // Handle "Last, First" format
  let reordered = clean;
  if (clean.includes(',')) {
    const parts = clean.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length === 2 && !parts[0].includes(' ')) {
      reordered = `${parts[1]} ${parts[0]}`;
    } else if (parts.length >= 2) {
      reordered = `${parts[1]} ${parts[0]}`;
    }
  }

  const tokens = normalizeCanonicalText(reordered)
    .split(' ')
    .filter((t) => t.length > 1); // drop single-letter middle initials like "R" in "George R. R. Martin"

  if (tokens.length === 0) {
    return normalizeCanonicalText(clean);
  }
  if (tokens.length === 1) {
    return tokens[0];
  }
  // Use first + last substantive token for robust cross-edition author matching
  return `${tokens[0]} ${tokens[tokens.length - 1]}`;
}

/**
 * Resolves canonical work identity for a book, supporting ES/EN equivalents,
 * edition/publisher stripping, filename fallback when OPF title is broken, and split-volume detection.
 */
export function resolveCanonicalWorkIdentity(
  book: EpubBook,
  draft?: BookDraft,
  proposal?: BookNormalizationProposal
): CanonicalWorkIdentity {
  const rawSeries =
    draft?.series?.trim() || proposal?.detectedSeries?.trim() || book.series?.trim() || '';
  const rawAuthor =
    draft?.author?.trim() || proposal?.cleanedAuthor?.trim() || book.authorDisplay?.trim() || '';
  const rawTitle =
    draft?.title?.trim() || book.title?.trim() || book.fileName.replace(/\.epub$/i, '');

  const authorKey = normalizeAuthorCanonicalKey(rawAuthor);

  // Extract split volume part from title first, then fallback to fileName
  const titleSplit = extractSplitVolumePart(rawTitle);
  const fileSplit = extractSplitVolumePart(book.fileName);
  const splitPart = titleSplit.splitPart ?? fileSplit.splitPart;

  const stripTrailingTomoOnly = (value: string): string =>
    value
      .replace(/\.epub$/i, '')
      .replace(/\s*[-–—:,]\s*(?:libro|tomo|book|vol\.?|volumen|#)\s*\d+(?:[.,]\d+)?\s*$/i, '')
      .trim();

  const candidatesToMatch = [
    stripEditionAndSeriesNoise(titleSplit.cleaned, rawSeries, rawAuthor),
    stripEditionAndSeriesNoise(fileSplit.cleaned, rawSeries, rawAuthor),
    stripEditionAndSeriesNoise(rawTitle, rawSeries, rawAuthor),
    stripEditionAndSeriesNoise(titleSplit.cleaned, '', rawAuthor),
    stripTrailingTomoOnly(titleSplit.cleaned),
    stripTrailingTomoOnly(fileSplit.cleaned),
  ].filter(Boolean);

  // 1. Try canonical ES/EN work equivalence dictionary first
  for (const cand of candidatesToMatch) {
    const normCand = normalizeCanonicalText(cand);
    const exactMatch = WORK_ALIAS_LOOKUP.get(normCand);
    if (exactMatch) {
      const duplicateGroupKey = splitPart
        ? `${exactMatch.canonicalKey}::part-${splitPart}`
        : exactMatch.canonicalKey;
      return {
        baseWorkKey: exactMatch.canonicalKey,
        duplicateGroupKey,
        canonicalLabel: splitPart
          ? `${exactMatch.canonicalTitle} (Parte ${splitPart})`
          : exactMatch.canonicalTitle,
        authorKey,
        splitPart,
        canonicalSeries: exactMatch.canonicalSeries,
        canonicalIndex: exactMatch.canonicalIndex,
      };
    }

    // Also check if a longer string contains an exact canonical title alias after stripping noise
    for (const [aliasKey, entry] of WORK_ALIAS_LOOKUP.entries()) {
      if (aliasKey.length >= 10 && normCand.includes(aliasKey)) {
        const duplicateGroupKey = splitPart
          ? `${entry.canonicalKey}::part-${splitPart}`
          : entry.canonicalKey;
        return {
          baseWorkKey: entry.canonicalKey,
          duplicateGroupKey,
          canonicalLabel: splitPart
            ? `${entry.canonicalTitle} (Parte ${splitPart})`
            : entry.canonicalTitle,
          authorKey,
          splitPart,
          canonicalSeries: entry.canonicalSeries,
          canonicalIndex: entry.canonicalIndex,
        };
      }
    }
  }

  // 2. General canonical normalization
  const bestCleanTitle = candidatesToMatch[0] || rawTitle || book.fileName;
  const titleKey = normalizeCanonicalText(bestCleanTitle) || normalizeCanonicalText(book.fileName);
  const baseWorkKey = authorKey ? `${titleKey}::${authorKey}` : titleKey;
  const duplicateGroupKey = splitPart ? `${baseWorkKey}::part-${splitPart}` : baseWorkKey;

  return {
    baseWorkKey,
    duplicateGroupKey,
    canonicalLabel: splitPart ? `${bestCleanTitle} (Parte ${splitPart})` : bestCleanTitle,
    authorKey,
    splitPart,
    canonicalSeries: rawSeries || null,
    canonicalIndex: draft?.seriesIndex?.trim() || book.seriesIndex?.trim() || null,
  };
}

/**
 * Transparent copy-quality scorer:
 * Integrity > Spanish language match > Cover quality (protecting original >= 950px) >
 * Complete metadata & TOC/version > Reasonable file size.
 */
export function scoreBookCopyQuality(
  book: EpubBook,
  draft?: BookDraft,
  proposal?: BookNormalizationProposal
): BookCopyQualityEvaluation {
  const damageReasons: string[] = [];
  const strengths: string[] = [];
  const weaknesses: string[] = [];

  const fileSizeKb = Math.max(0, Math.round(book.fileSizeBytes / 1024));

  // 1. EPUB integrity checks
  if (book.fileSizeBytes < 18 * 1024) {
    damageReasons.push(`peso anómalamente bajo (${fileSizeKb} KB)`);
  }
  const severeWarnings = (book.warnings ?? []).filter((w) =>
    /dañad|inválid|no se encontr[oó]|corrupt|sin cap[ií]tulos|opf|container\.xml/i.test(w)
  );
  if (severeWarnings.length > 0) {
    damageReasons.push(severeWarnings[0]);
  }
  const hasTitle = Boolean((draft?.title || book.title).trim());
  const hasAuthor = Boolean((draft?.author || book.authorDisplay).trim());
  if (!hasTitle && !hasAuthor) {
    damageReasons.push('metadatos OPF rotos o vacíos (sin título ni autor)');
  }

  const isDamaged = damageReasons.length > 0;

  let score = isDamaged ? -300 : 200;
  if (!isDamaged) {
    strengths.push('EPUB íntegro');
  } else {
    weaknesses.push(`copia dañada (${damageReasons.join('; ')})`);
  }

  // 2. Language match (Spanish preferred)
  const lang = (draft?.language || book.language || '').trim().toLowerCase();
  const isSpanish = lang === 'es' || lang.startsWith('es-') || lang === 'spa' || lang === 'spanish';
  const isEnglish = lang === 'en' || lang.startsWith('en-') || lang === 'eng' || lang === 'english';
  if (isSpanish) {
    score += 45;
    strengths.push('idioma español');
  } else if (isEnglish) {
    score -= 15;
    weaknesses.push('edición en inglés');
  } else if (!lang) {
    score += 5;
  }

  // 3. Cover quality / resolution (strictly honoring original >= 950px protection)
  const selectedCover = draft?.selectedCover;
  const origWidth = book.cover?.width ?? null;
  const origHeight = book.cover?.height ?? null;
  const coverWidth = selectedCover?.width ?? origWidth;
  const coverHeight = selectedCover?.height ?? origHeight;
  const protectsHighResOriginal = Boolean(origHeight && origHeight >= 950);

  let coverSummary = 'Sin portada';
  if (coverWidth && coverHeight) {
    coverSummary = `${coverWidth} × ${coverHeight}`;
  } else if (selectedCover || book.cover) {
    coverSummary = 'Portada presente';
  }

  if (coverHeight && coverHeight >= 1200) {
    score += 65;
    strengths.push(`portada HD (${coverSummary})`);
  } else if (coverHeight && coverHeight >= 950) {
    score += 55;
    strengths.push(`portada original protegida (${coverSummary})`);
  } else if (coverHeight && coverHeight >= 700) {
    score += 30;
  } else if (coverHeight && coverHeight > 0) {
    score += 10;
    weaknesses.push(`portada de baja resolución (${coverSummary})`);
  } else if (selectedCover || book.cover) {
    score += 18;
  } else {
    score -= 25;
    weaknesses.push('sin portada incrustada');
  }

  // Bonus if original embedded cover itself is >= 950px (even before external cover swaps)
  if (protectsHighResOriginal) {
    score += 12;
  }

  // 4. Metadata completeness
  if (hasTitle) score += 15;
  else weaknesses.push('sin título en OPF');

  if (hasAuthor) score += 15;
  else weaknesses.push('sin autor en OPF');

  const descLen = (draft?.description || book.description || '').trim().length;
  if (descLen >= 80) {
    score += 14;
    strengths.push('sinopsis completa');
  } else if (descLen >= 30) {
    score += 7;
  } else {
    weaknesses.push('sin sinopsis');
  }

  if ((draft?.isbn || book.isbn || '').trim().length >= 10) {
    score += 8;
  }
  if (book.epubVersion === '3.0') {
    score += 6;
  }
  if (book.series && book.seriesIndex) {
    score += 6;
  }
  if (proposal && proposal.coverCandidates.length > 0 && !coverHeight) {
    score += 4;
  }

  // 5. Reasonable file size (healthy EPUB body, avoid tiny stubs or bloated anomalies)
  if (fileSizeKb >= 120 && fileSizeKb <= 25000) {
    score += Math.min(24, 10 + Math.round(Math.log2(fileSizeKb / 60) * 3));
  } else if (fileSizeKb >= 30 && fileSizeKb < 120) {
    score += 6;
  } else if (fileSizeKb > 25000) {
    score += 12;
  }

  return {
    score,
    isDamaged,
    damageReasons,
    isSpanish,
    coverWidth,
    coverHeight,
    coverSummary,
    protectsHighResOriginal,
    fileSizeKb,
    strengths,
    weaknesses,
  };
}

function buildDiscardReason(
  keepBook: EpubBook,
  keepEval: BookCopyQualityEvaluation,
  dropEval: BookCopyQualityEvaluation,
  keepTitle: string
): string {
  if (dropEval.isDamaged) {
    return `Copia dañada o mal descargada de «${keepTitle}» (${dropEval.damageReasons.join(', ')})`;
  }

  const reasons: string[] = [];
  if (keepEval.isSpanish && !dropEval.isSpanish) {
    reasons.push('edición en otro idioma');
  }
  if (
    (keepEval.coverHeight ?? 0) > (dropEval.coverHeight ?? 0) + 120 ||
    (keepEval.coverSummary !== 'Sin portada' && dropEval.coverSummary === 'Sin portada')
  ) {
    reasons.push(
      dropEval.coverSummary === 'Sin portada'
        ? 'sin portada'
        : `menor calidad de portada (${dropEval.coverSummary} frente a ${keepEval.coverSummary})`
    );
  }
  if (dropEval.weaknesses.some((w) => /sinopsis|sin título|sin autor/i.test(w))) {
    reasons.push('metadatos incompletos');
  }
  if (keepBook.fileSizeBytes > 0 && dropEval.fileSizeKb < Math.round(keepEval.fileSizeKb * 0.6)) {
    reasons.push(`archivo más ligero (${dropEval.fileSizeKb} KB vs ${keepEval.fileSizeKb} KB)`);
  }

  if (reasons.length === 0) {
    reasons.push('edición repetida de menor puntuación global');
  }

  return `Mismo libro que «${keepTitle}» — ${reasons.slice(0, 2).join(' / ')}`;
}

/**
 * Full duplicate & damaged-copy analysis across a list of books:
 * - Clusters copies of the same canonical work even with different editions, covers, wrong tomo numbers, or ES/EN titles.
 * - Matches copies whose damaged/empty author matches another copy with the exact same canonical work title.
 * - Preserves distinct split volumes (Part I vs Part II) and emits clear warnings if a complete edition coexists with split parts.
 */
export function analyzeDuplicateBooks(
  books: EpubBook[],
  draftsById: Record<string, BookDraft>,
  proposalsById: Record<string, BookNormalizationProposal> = {}
): DuplicateAnalysisReport {
  const evaluationsById: Record<string, BookCopyQualityEvaluation> = {};
  const identitiesById: Record<string, CanonicalWorkIdentity> = {};

  for (const book of books) {
    const draft = draftsById[book.id];
    const proposal = proposalsById[book.id];
    evaluationsById[book.id] = scoreBookCopyQuality(book, draft, proposal);
    identitiesById[book.id] = resolveCanonicalWorkIdentity(book, draft, proposal);
  }

  // Merge author-less copies into an author-tagged group if their stripped title key matches unambiguously
  const titleOnlyToGroupKey = new Map<string, Set<string>>();
  for (const book of books) {
    const idn = identitiesById[book.id];
    const bareTitleKey = idn.baseWorkKey.split('::')[0];
    if (!bareTitleKey || !idn.authorKey) continue;
    const keyWithPart = idn.splitPart ? `${bareTitleKey}::part-${idn.splitPart}` : bareTitleKey;
    const set = titleOnlyToGroupKey.get(keyWithPart) ?? new Set<string>();
    set.add(idn.duplicateGroupKey);
    titleOnlyToGroupKey.set(keyWithPart, set);
  }

  const buckets = new Map<string, EpubBook[]>();
  const baseWorkParts = new Map<
    string,
    {
      label: string;
      splitParts: Set<string>;
      completeBooks: EpubBook[];
      splitBooks: EpubBook[];
    }
  >();

  for (const book of books) {
    const idn = identitiesById[book.id];
    let effectiveGroupKey = idn.duplicateGroupKey;

    // If this copy has no author (e.g. badly tagged/damaged), attach it to the matching titled work if unique
    if (!idn.authorKey) {
      const bareTitleKey = idn.baseWorkKey.split('::')[0];
      const keyWithPart = idn.splitPart ? `${bareTitleKey}::part-${idn.splitPart}` : bareTitleKey;
      const matchingGroups = titleOnlyToGroupKey.get(keyWithPart);
      if (matchingGroups && matchingGroups.size === 1) {
        effectiveGroupKey = Array.from(matchingGroups)[0];
        identitiesById[book.id] = {
          ...idn,
          duplicateGroupKey: effectiveGroupKey,
          baseWorkKey: effectiveGroupKey.replace(/::part-\d+$/, ''),
        };
      }
    }

    const list = buckets.get(effectiveGroupKey) ?? [];
    list.push(book);
    buckets.set(effectiveGroupKey, list);

    const updatedIdn = identitiesById[book.id];
    const partTracker = baseWorkParts.get(updatedIdn.baseWorkKey) ?? {
      label: updatedIdn.canonicalLabel.replace(/\s*\(Parte\s+\d+\)$/i, ''),
      splitParts: new Set<string>(),
      completeBooks: [],
      splitBooks: [],
    };
    if (updatedIdn.splitPart) {
      partTracker.splitParts.add(updatedIdn.splitPart);
      partTracker.splitBooks.push(book);
    } else {
      partTracker.completeBooks.push(book);
    }
    baseWorkParts.set(updatedIdn.baseWorkKey, partTracker);
  }

  // Detect split-volume coexistence (e.g. "Tormenta de espadas I" + "II" alongside complete "Tormenta de espadas")
  const splitVolumeWarnings: string[] = [];
  for (const tracker of baseWorkParts.values()) {
    if (tracker.splitParts.size >= 2 && tracker.completeBooks.length === 0) {
      const partsList = Array.from(tracker.splitParts)
        .sort()
        .map((p) => `Parte ${p}`)
        .join(' y ');
      splitVolumeWarnings.push(
        `«${tracker.label}» aparece dividido en volúmenes legítimos (${partsList}); se conservan separados y no se marcan como duplicados.`
      );
    } else if (tracker.splitParts.size >= 1 && tracker.completeBooks.length >= 1) {
      const partsList = Array.from(tracker.splitParts)
        .sort()
        .map((p) => `Parte ${p}`)
        .join(', ');
      splitVolumeWarnings.push(
        `Aviso de edición partida: «${tracker.label}» tiene copia completa y también volumen partido (${partsList}). Revisa en la lista si deseas conservar ambos o apartar alguno manualmente.`
      );
    }
  }

  const groups: AnalyzedDuplicateGroup[] = [];
  const damagedSingles: Array<{
    book: EpubBook;
    reason: string;
    quality: BookCopyQualityEvaluation;
  }> = [];

  for (const [groupKey, groupBooks] of buckets.entries()) {
    if (groupBooks.length === 1) {
      const single = groupBooks[0];
      const evalSingle = evaluationsById[single.id];
      if (evalSingle.isDamaged) {
        damagedSingles.push({
          book: single,
          reason: `Copia dañada o mal descargada (${evalSingle.damageReasons.join(', ')})`,
          quality: evalSingle,
        });
      }
      continue;
    }

    const ranked = [...groupBooks].sort((a, b) => {
      const scoreDiff = evaluationsById[b.id].score - evaluationsById[a.id].score;
      if (scoreDiff !== 0) return scoreDiff;
      return b.fileSizeBytes - a.fileSizeBytes;
    });

    const keep = ranked[0];
    const keepEval = evaluationsById[keep.id];
    const keepIdn = identitiesById[keep.id];
    const keepTitle = draftsById[keep.id]?.title?.trim() || keep.title || keepIdn.canonicalLabel;

    const allEvaluations: Record<string, BookCopyQualityEvaluation> = {};
    for (const b of ranked) {
      allEvaluations[b.id] = evaluationsById[b.id];
    }

    groups.push({
      groupKey,
      baseWorkKey: keepIdn.baseWorkKey,
      canonicalLabel: keepIdn.canonicalLabel,
      recommendedKeep: keep,
      keepQuality: keepEval,
      recommendedDiscards: ranked.slice(1).map((drop) => ({
        book: drop,
        reason: buildDiscardReason(keep, keepEval, evaluationsById[drop.id], keepTitle),
        isDamaged: evaluationsById[drop.id].isDamaged,
        quality: evaluationsById[drop.id],
      })),
      allEvaluations,
    });
  }

  return {
    groups,
    damagedSingles,
    splitVolumeWarnings,
    evaluationsById,
    identitiesById,
  };
}
