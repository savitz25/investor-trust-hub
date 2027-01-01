/** In-memory gate for signed-in workspace pushes. Delete blocks until a later explicit edit. */

let pushesBlocked = false;
let restoreAfterDelete = false;

export function cloudPushesBlocked(): boolean {
  return pushesBlocked;
}

export function cloudPushMayRestoreAfterDelete(): boolean {
  return restoreAfterDelete;
}

export function blockCloudPushesUntilEdit(): void {
  pushesBlocked = true;
  restoreAfterDelete = false;
}

export function allowCloudPushesAfterEdit(): void {
  pushesBlocked = false;
  restoreAfterDelete = true;
}

export function clearCloudPushRestoreFlag(): void {
  restoreAfterDelete = false;
}

export function resetCloudPushGate(): void {
  pushesBlocked = false;
  restoreAfterDelete = false;
}
