export const MY_INVESTOR_PATH = '/my-investor-trust-hub';
export const MY_INVESTOR_STORE_KEY = 'ith:my-investor:v1';
export const SAVED_FIRMS_GUEST_KEY = 'ith:my-investor:saved-firms:v1';
export const SAVED_FIRMS_OWNER_KEY = 'ith:my-investor:saved-firms:v1:owner';
export const SAVED_MAX = 200;
export const WORKSPACE_TABLE = 'my_investor_workspaces';

export type SavedFirmKind = 'official_firm' | 'state_adviser_firm';

export type SavedFirm = {
  slug: string;
  name: string;
  /** Display copy of the firm CRD. The parent identity is re-derived on the server. */
  crd: string | null;
  kind: SavedFirmKind;
  profilePath: string;
  savedAt: string;
};

export type MyInvestorState = {
  version: 1;
  savedFirms: SavedFirm[];
  owner?: string;
  updatedAt: string;
  generation?: number;
};

export function accountGenerationKey(userId: string): string {
  return `${myInvestorUserStoreKey(userId)}:generation`;
}

export function accountDeletedKey(userId: string): string {
  return `${myInvestorUserStoreKey(userId)}:deleted`;
}

export function myInvestorUserStoreKey(userId: string): string {
  return `${MY_INVESTOR_STORE_KEY}:user:${userId}`;
}

export function accountUpdatedAtKey(userId: string): string {
  return `${myInvestorUserStoreKey(userId)}:updatedAt`;
}

export function savedFirmsUserStoreKey(userId: string): string {
  return `${SAVED_FIRMS_GUEST_KEY}:user:${userId}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,159}$/;

/** Existing saved-firm rows stay readable when they match the original device format. */
export function isSavedFirmRow(value: unknown): value is SavedFirm {
  if (!value || typeof value !== 'object') return false;
  const row = value as SavedFirm;
  return typeof row.slug === 'string' && SLUG.test(row.slug) && typeof row.name === 'string' &&
    (row.crd === null || typeof row.crd === 'string') &&
    (row.kind === 'official_firm' || row.kind === 'state_adviser_firm') &&
    row.profilePath === `/firm/${row.slug}` && typeof row.savedAt === 'string';
}

export function parseSavedFirms(raw: string | null): SavedFirm[] {
  try {
    const parsed = JSON.parse(raw ?? '[]') as unknown;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    return parsed.filter(isSavedFirmRow).filter((row) => (seen.has(row.slug) ? false : (seen.add(row.slug), true)));
  } catch {
    return [];
  }
}
