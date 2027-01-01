/**
 * Deletion marker stored in the existing workspace payload column.
 * A later save must carry a generation above the tombstone. Stale upserts are rejected.
 */

export type WorkspaceTombstone = {
  deleted: true;
  generation: number;
  deletedAt: string;
  owner?: string;
  savedFirms: [];
  version: 1;
  updatedAt: string;
};

export function workspaceGeneration(payload: unknown): number {
  if (!payload || typeof payload !== 'object') return 0;
  const generation = (payload as { generation?: unknown }).generation;
  return typeof generation === 'number' && Number.isInteger(generation) && generation >= 0
    ? generation
    : 0;
}

export function isWorkspaceTombstone(payload: unknown): payload is WorkspaceTombstone {
  if (!payload || typeof payload !== 'object') return false;
  const row = payload as { deleted?: unknown };
  return row.deleted === true;
}

export function workspaceRowDeleted(row: {
  deleted_at?: unknown;
  payload?: unknown;
} | null | undefined): boolean {
  if (!row) return false;
  if (typeof row.deleted_at === 'string' && row.deleted_at) return true;
  return isWorkspaceTombstone(row.payload);
}

export function workspaceRowGeneration(row: {
  deletion_generation?: unknown;
  payload?: unknown;
} | null | undefined): number {
  if (!row) return 0;
  if (typeof row.deletion_generation === 'number' && Number.isInteger(row.deletion_generation)) {
    return row.deletion_generation >= 0 ? row.deletion_generation : 0;
  }
  return workspaceGeneration(row.payload);
}

export function makeWorkspaceTombstone(
  owner: string,
  previousPayload: unknown,
  deletedAt: string,
): WorkspaceTombstone {
  return {
    deleted: true,
    generation: workspaceGeneration(previousPayload) + 1,
    deletedAt,
    owner,
    savedFirms: [],
    version: 1,
    updatedAt: deletedAt,
  };
}

/** Stale tabs keep the pre-delete generation. A later explicit save must exceed the tombstone. */
export function workspaceWriteAllowed(currentPayload: unknown, incomingPayload: unknown): boolean {
  if (!isWorkspaceTombstone(currentPayload)) return true;
  return workspaceGeneration(incomingPayload) > currentPayload.generation;
}
