-- NOT APPLIED. Requires Founder GO.
-- Version: 0017
-- Target: Investor Trust Hub production, Supabase ghjhcxfirxnszfnymdxb.
-- Adds a server-controlled deletion generation and atomic workspace RPCs.
-- Apply only after database/drafts/create-my-investor-workspaces-NOT-APPLIED.sql.
-- Does not edit that canonical create draft.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $harden_investor_workspace_deletion$
BEGIN
  IF to_regclass('public.my_investor_workspaces') IS NULL THEN
    RAISE EXCEPTION 'public.my_investor_workspaces is missing; apply the workspace create draft first';
  END IF;

  ALTER TABLE public.my_investor_workspaces
    ADD COLUMN IF NOT EXISTS deletion_generation bigint NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

  -- Direct table writes would bypass the generation check.
  REVOKE INSERT, UPDATE, DELETE ON TABLE public.my_investor_workspaces FROM authenticated, anon;

  CREATE OR REPLACE FUNCTION public.investor_save_workspace(
    p_payload jsonb,
    p_expected_generation bigint
  )
  RETURNS bigint
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
  AS $save$
  DECLARE
    uid uuid := auth.uid();
    wrote integer;
    next_generation bigint;
  BEGIN
    IF uid IS NULL THEN
      RAISE EXCEPTION 'sign_in_required' USING ERRCODE = '42501';
    END IF;
    IF p_payload IS NULL OR pg_catalog.jsonb_typeof(p_payload) <> 'object' THEN
      RAISE EXCEPTION 'invalid_payload' USING ERRCODE = '22023';
    END IF;
    IF p_expected_generation IS NULL OR p_expected_generation < 0 THEN
      RAISE EXCEPTION 'invalid_generation' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.my_investor_workspaces (
      user_id, payload, client_updated_at, updated_at, deletion_generation, deleted_at
    ) VALUES (
      uid, p_payload, pg_catalog.now(), pg_catalog.now(), 0, NULL
    )
    ON CONFLICT (user_id) DO UPDATE
      SET payload = EXCLUDED.payload,
          client_updated_at = pg_catalog.now(),
          updated_at = pg_catalog.now(),
          deleted_at = NULL
      WHERE public.my_investor_workspaces.user_id = uid
        AND public.my_investor_workspaces.deletion_generation = p_expected_generation
        AND public.my_investor_workspaces.deleted_at IS NULL;

    GET DIAGNOSTICS wrote = ROW_COUNT;
    IF wrote = 0 THEN
      RAISE EXCEPTION 'workspace_deleted' USING ERRCODE = 'P0001';
    END IF;

    SELECT w.deletion_generation
      INTO next_generation
      FROM public.my_investor_workspaces w
     WHERE w.user_id = uid;
    RETURN next_generation;
  END;
  $save$;

  CREATE OR REPLACE FUNCTION public.investor_delete_workspace()
  RETURNS bigint
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
  AS $delete$
  DECLARE
    uid uuid := auth.uid();
    next_generation bigint;
  BEGIN
    IF uid IS NULL THEN
      RAISE EXCEPTION 'sign_in_required' USING ERRCODE = '42501';
    END IF;

    INSERT INTO public.my_investor_workspaces (
      user_id, payload, client_updated_at, updated_at, deletion_generation, deleted_at
    ) VALUES (
      uid,
      '{}'::jsonb,
      pg_catalog.now(),
      pg_catalog.now(),
      1,
      pg_catalog.now()
    )
    ON CONFLICT (user_id) DO UPDATE
      SET deleted_at = pg_catalog.now(),
          deletion_generation = public.my_investor_workspaces.deletion_generation + 1,
          payload = '{}'::jsonb,
          client_updated_at = pg_catalog.now(),
          updated_at = pg_catalog.now()
    RETURNING public.my_investor_workspaces.deletion_generation INTO next_generation;

    RETURN next_generation;
  END;
  $delete$;

  -- Explicit recreation after the owner has seen the tombstone. Normal saves cannot clear it.
  CREATE OR REPLACE FUNCTION public.investor_recreate_workspace(
    p_payload jsonb,
    p_expected_generation bigint
  )
  RETURNS bigint
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
  AS $recreate$
  DECLARE
    uid uuid := auth.uid();
    wrote integer;
    next_generation bigint;
  BEGIN
    IF uid IS NULL THEN
      RAISE EXCEPTION 'sign_in_required' USING ERRCODE = '42501';
    END IF;
    IF p_payload IS NULL OR pg_catalog.jsonb_typeof(p_payload) <> 'object' THEN
      RAISE EXCEPTION 'invalid_payload' USING ERRCODE = '22023';
    END IF;

    UPDATE public.my_investor_workspaces
       SET payload = p_payload,
           client_updated_at = pg_catalog.now(),
           updated_at = pg_catalog.now(),
           deleted_at = NULL
     WHERE user_id = uid
       AND deletion_generation = p_expected_generation
       AND deleted_at IS NOT NULL;

    GET DIAGNOSTICS wrote = ROW_COUNT;
    IF wrote = 0 THEN
      RAISE EXCEPTION 'workspace_deleted' USING ERRCODE = 'P0001';
    END IF;

    SELECT w.deletion_generation
      INTO next_generation
      FROM public.my_investor_workspaces w
     WHERE w.user_id = uid;
    RETURN next_generation;
  END;
  $recreate$;

  REVOKE ALL ON FUNCTION public.investor_save_workspace(jsonb, bigint) FROM PUBLIC, anon;
  REVOKE ALL ON FUNCTION public.investor_delete_workspace() FROM PUBLIC, anon;
  REVOKE ALL ON FUNCTION public.investor_recreate_workspace(jsonb, bigint) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.investor_save_workspace(jsonb, bigint) TO authenticated;
  GRANT EXECUTE ON FUNCTION public.investor_delete_workspace() TO authenticated;
  GRANT EXECUTE ON FUNCTION public.investor_recreate_workspace(jsonb, bigint) TO authenticated;
  GRANT SELECT ON TABLE public.my_investor_workspaces TO authenticated;
END
$harden_investor_workspace_deletion$;

NOTIFY pgrst, 'reload schema';
COMMIT;
