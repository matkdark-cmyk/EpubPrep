import type { ProviderBookMatch, ProviderSearchStatus } from '../../src/types/epub.ts';
import { searchAppleBooks, type FetchLike, type ProviderQueryInput } from './appleBooks.ts';
import { searchGoogleBooks } from './googleBooks.ts';
import { searchOpenLibrary } from './openLibrary.ts';

export interface CombinedProviderResults {
  matches: ProviderBookMatch[];
  statuses: ProviderSearchStatus[];
}

export async function queryAllProviders(
  query: ProviderQueryInput,
  options?: { timeoutMs?: number; fetchFn?: FetchLike }
): Promise<CombinedProviderResults> {
  const [appleRes, googleRes, openLibRes] = await Promise.all([
    searchAppleBooks(query, options),
    searchGoogleBooks(query, options),
    searchOpenLibrary(query, options),
  ]);

  return {
    statuses: [appleRes.status, googleRes.status, openLibRes.status],
    matches: [...appleRes.matches, ...googleRes.matches, ...openLibRes.matches],
  };
}
