/** In-memory gate for signed-in workspace pushes. Delete blocks until a later explicit action. */

let pushesBlocked = false;
let restoreAfterDelete = false;
let deleteInProgress = false;

export function cloudPushesBlocked(): boolean {
  return pushesBlocked || deleteInProgress;
}

export function cloudPushMayRestoreAfterDelete(): boolean {
  return restoreAfterDelete;
}

export function investorDeleteInProgress(): boolean {
  return deleteInProgress;
}

export function beginInvestorDelete(): void {
  deleteInProgress = true;
  pushesBlocked = true;
  restoreAfterDelete = false;
}

export function finishInvestorDeleteAttempt(): void {
  deleteInProgress = false;
}

export function blockCloudPushesUntilEdit(): void {
  pushesBlocked = true;
  restoreAfterDelete = false;
}

export function allowCloudPushesAfterEdit(): void {
  if (deleteInProgress) return;
  pushesBlocked = false;
  restoreAfterDelete = true;
}

export function clearCloudPushRestoreFlag(): void {
  restoreAfterDelete = false;
}

export function resetCloudPushGate(): void {
  pushesBlocked = false;
  restoreAfterDelete = false;
  deleteInProgress = false;
}
