export type ActivityMetric =
  | { id: string; label: string; status: 'counted'; value: number }
  | { id: string; label: string; status: 'unavailable'; reason: string };

export type InvestorAccountCounts = {
  savedFirms: number | null;
};

const UNAVAILABLE =
  'This count is hidden because the account read did not succeed. It is not zero.';

export function presentInvestorAccountActivity(counts: InvestorAccountCounts | null): ActivityMetric[] {
  const source = counts ?? { savedFirms: null };
  return [
    metric('savedFirms', 'Saved firms in this Investor account', source.savedFirms),
    {
      id: 'device',
      label: 'Research stored on this device',
      status: 'unavailable',
      reason: 'Guest research stays on this device. It is not added to the account numbers.',
    },
  ];
}

function metric(id: string, label: string, value: number | null): ActivityMetric {
  if (value == null || !Number.isInteger(value) || value < 0) {
    return { id, label, status: 'unavailable', reason: UNAVAILABLE };
  }
  return { id, label, status: 'counted', value };
}

export function countFromResult(input: {
  error?: unknown;
  count?: number | null;
  data?: unknown[] | null;
}): number | null {
  if (input.error) return null;
  if (typeof input.count === 'number' && Number.isInteger(input.count) && input.count >= 0) {
    return input.count;
  }
  if (Array.isArray(input.data)) return input.data.length;
  return null;
}

export function countsFromWorkspace(payload: unknown): InvestorAccountCounts | null {
  if (!payload || typeof payload !== 'object') return null;
  const state = payload as { savedFirms?: unknown[] };
  if (!Array.isArray(state.savedFirms)) return null;
  return { savedFirms: state.savedFirms.length };
}
