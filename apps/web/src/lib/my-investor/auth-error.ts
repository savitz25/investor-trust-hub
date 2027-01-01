/**
 * Failed email sign-in links land on My Investor with auth=error, or with
 * Supabase error fields in the query or hash. Map those to one message and
 * strip the params after the page has shown it.
 */

export const AUTH_LINK_INVALID_MESSAGE =
  'This sign-in link is invalid or expired. Request a new link to sign in.';

export const AUTH_ERROR_QUERY_KEYS = ['auth', 'error', 'error_code', 'error_description'] as const;

export type InvestorAuthErrorParams = {
  auth?: string | null;
  error?: string | null;
  error_code?: string | null;
  error_description?: string | null;
};

function readParams(raw: string): URLSearchParams {
  const trimmed = raw.startsWith('?') || raw.startsWith('#') ? raw.slice(1) : raw;
  return new URLSearchParams(trimmed);
}

function firstValue(params: URLSearchParams, key: string): string | null {
  const value = params.get(key);
  return value && value.trim() ? value : null;
}

export function readInvestorAuthErrorParams(
  search: string,
  hash: string,
): InvestorAuthErrorParams {
  const query = readParams(search);
  const fragment = readParams(hash);
  return {
    auth: firstValue(query, 'auth') ?? firstValue(fragment, 'auth'),
    error: firstValue(query, 'error') ?? firstValue(fragment, 'error'),
    error_code: firstValue(query, 'error_code') ?? firstValue(fragment, 'error_code'),
    error_description:
      firstValue(query, 'error_description') ?? firstValue(fragment, 'error_description'),
  };
}

/** True when the landing URL reports a failed or expired email sign-in. */
export function investorAuthLinkFailed(search: string, hash: string): boolean {
  const params = readInvestorAuthErrorParams(search, hash);
  if (params.auth === 'error') return true;
  if (params.error_code === 'otp_expired') return true;
  if (params.error || params.error_description) return true;
  return false;
}

export function investorAuthLinkFailedMessage(search: string, hash: string): string | null {
  return investorAuthLinkFailed(search, hash) ? AUTH_LINK_INVALID_MESSAGE : null;
}

/** Remove auth outcome params from a path, query, and hash. Other params stay. */
export function stripInvestorAuthParams(href: string): string {
  const url = new URL(href, 'https://www.investortrusthub.com');
  for (const key of AUTH_ERROR_QUERY_KEYS) {
    url.searchParams.delete(key);
  }
  if (url.hash) {
    const fragment = readParams(url.hash);
    let changed = false;
    for (const key of AUTH_ERROR_QUERY_KEYS) {
      if (fragment.has(key)) {
        fragment.delete(key);
        changed = true;
      }
    }
    if (changed) {
      const next = fragment.toString();
      url.hash = next ? `#${next}` : '';
    }
  }
  return `${url.pathname}${url.search}${url.hash}`;
}
