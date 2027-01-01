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
  const row = payload as { deleted?: unknown; generation?: unknown; deletedAt?: unknown };
  return row.deleted === true && workspaceGeneration(payload) > 0 && typeof row.deletedAt === 'string';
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
