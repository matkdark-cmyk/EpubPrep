import type { ProviderBookMatch, ProviderSearchStatus } from '../../src/types/epub.ts';
import { searchAppleBooks, type FetchLike, type ProviderQueryInput } from './appleBooks.ts';
import { searchGoogleBooks } from './googleBooks.ts';
import { searchOpenLibrary } from './openLibrary.ts';
import { searchWikidata } from './wikidata.ts';

export interface CombinedProviderResults {
  matches: ProviderBookMatch[];
  statuses: ProviderSearchStatus[];
}

export async function queryAllProviders(
  query: ProviderQueryInput,
  options?: { timeoutMs?: number; fetchFn?: FetchLike }
): Promise<CombinedProviderResults> {
  const [appleRes, googleRes, openLibRes, wikidataRes] = await Promise.all([
    searchAppleBooks(query, options),
    searchGoogleBooks(query, options),
    searchOpenLibrary(query, options),
    searchWikidata(query, options),
  ]);

  return {
    statuses: [appleRes.status, googleRes.status, openLibRes.status, wikidataRes.status],
    matches: [
      ...appleRes.matches,
      ...googleRes.matches,
      ...openLibRes.matches,
      ...wikidataRes.matches,
    ],
  };
}
