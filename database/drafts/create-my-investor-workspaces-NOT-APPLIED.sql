-- NOT APPLIED. Requires Founder GO.
-- Target: Investor Trust Hub production, Supabase ghjhcxfirxnszfnymdxb.
-- Adapted by CoS 2027-01-01 from the Lender workspace draft. Base: investor-trust-hub main (see REPORT.md).
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $create_investor_workspace$
BEGIN
  IF to_regclass('public.my_investor_workspaces') IS NOT NULL THEN
    RAISE EXCEPTION 'public.my_investor_workspaces already exists; no changes made';
  END IF;

  CREATE TABLE public.my_investor_workspaces (
    user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    client_updated_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE INDEX idx_my_investor_workspaces_client_updated
    ON public.my_investor_workspaces (client_updated_at DESC);

  ALTER TABLE public.my_investor_workspaces ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.my_investor_workspaces FORCE ROW LEVEL SECURITY;

  REVOKE ALL ON TABLE public.my_investor_workspaces FROM PUBLIC, anon, authenticated, service_role;
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.my_investor_workspaces TO authenticated;
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.my_investor_workspaces TO service_role;

  IF to_regprocedure('mth_internal.mth_session_is_active()') IS NOT NULL THEN
    CREATE POLICY my_investor_workspaces_owner_active
      ON public.my_investor_workspaces
      FOR ALL TO authenticated
      USING ((SELECT auth.uid()) = user_id AND (SELECT mth_internal.mth_session_is_active()))
      WITH CHECK ((SELECT auth.uid()) = user_id AND (SELECT mth_internal.mth_session_is_active()));
  ELSIF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'mth_internal')
     OR to_regclass('public.consumer_identity_links') IS NOT NULL THEN
    RAISE EXCEPTION 'Linking state exists without the expected session check; no changes made';
  ELSE
    CREATE POLICY "Users manage own my_investor workspace"
      ON public.my_investor_workspaces
      FOR ALL TO authenticated
      USING ((SELECT auth.uid()) = user_id)
      WITH CHECK ((SELECT auth.uid()) = user_id);
  END IF;

  IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.my_investor_workspaces'::regclass)
     OR has_table_privilege('anon', 'public.my_investor_workspaces', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'public.my_investor_workspaces', 'TRUNCATE,REFERENCES,TRIGGER')
     OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'my_investor_workspaces') <> 1 THEN
    RAISE EXCEPTION 'Workspace security verification failed';
  END IF;
END
$create_investor_workspace$;

NOTIFY pgrst, 'reload schema';
COMMIT;
