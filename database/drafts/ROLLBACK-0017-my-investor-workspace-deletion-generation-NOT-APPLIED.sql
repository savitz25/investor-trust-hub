-- NOT APPLIED. Requires Founder GO.
-- Version: 0017 rollback
-- Restores the prior workspace grants and drops the deletion-generation RPCs and columns.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $rollback_investor_workspace_deletion$
BEGIN
  IF to_regclass('public.my_investor_workspaces') IS NULL THEN
    RAISE EXCEPTION 'public.my_investor_workspaces is missing; rollback stopped';
  END IF;

  DROP FUNCTION IF EXISTS public.investor_save_workspace(jsonb, bigint);
  DROP FUNCTION IF EXISTS public.investor_delete_workspace();
  DROP FUNCTION IF EXISTS public.investor_recreate_workspace(jsonb, bigint);

  ALTER TABLE public.my_investor_workspaces
    DROP COLUMN IF EXISTS deleted_at,
    DROP COLUMN IF EXISTS deletion_generation;

  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.my_investor_workspaces TO authenticated;
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.my_investor_workspaces TO service_role;
END
$rollback_investor_workspace_deletion$;

NOTIFY pgrst, 'reload schema';
COMMIT;
