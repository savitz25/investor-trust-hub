export const DEVICE_SAVE_NOTE = 'Saved on this device.';
export const ACCOUNT_SAVE_NOTE = 'Saved to your account.';
export const DEVICE_REMOVE_NOTE = 'Removed on this device.';
export const ACCOUNT_REMOVE_NOTE = 'Removed from your account.';
export const WORKSPACE_TABLE_MISSING_COPY =
  'Cloud sync stays on this device when the workspace table is missing.';

export function signedInAndSynced(input: { signedIn: boolean; syncStatus: string }): boolean {
  return input.signedIn && input.syncStatus === 'synced';
}

export function profileSaveNote(input: {
  signedIn: boolean;
  syncStatus: string;
}): typeof ACCOUNT_SAVE_NOTE | typeof DEVICE_SAVE_NOTE {
  return signedInAndSynced(input) ? ACCOUNT_SAVE_NOTE : DEVICE_SAVE_NOTE;
}

export function profileRemoveNote(input: {
  signedIn: boolean;
  syncStatus: string;
}): typeof ACCOUNT_REMOVE_NOTE | typeof DEVICE_REMOVE_NOTE {
  return signedInAndSynced(input) ? ACCOUNT_REMOVE_NOTE : DEVICE_REMOVE_NOTE;
}

export function syncStatusAfterPush(input: {
  result: 'ok' | 'skipped' | 'unauthorized' | 'error';
  setupMissing?: boolean;
}): 'synced' | 'local_only' | 'error' {
  if (input.result === 'ok') return 'synced';
  if (input.setupMissing || input.result === 'skipped') return 'local_only';
  return 'error';
}

/** Missing-table copy is shown only when that is the actual sync state. */
export function workspaceSyncStatusCopy(info: {
  syncStatus: string;
  setupMissing?: boolean;
}): string {
  const status = `Sync status: ${info.syncStatus}.`;
  if (info.syncStatus === 'synced') return status;
  if (info.setupMissing) return `${status} ${WORKSPACE_TABLE_MISSING_COPY}`;
  return status;
}
