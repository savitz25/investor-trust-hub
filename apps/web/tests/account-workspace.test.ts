import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cloudTableAbsent } from '@/lib/my-investor/account-upload';
import { missingPublicSupabaseEnvNames, missingSupabaseEnvNames } from '@/lib/supabase/config';
import { WORKSPACE_TABLE } from '@/lib/my-investor/types';

describe('investor account workspace', () => {
  it('syncs to my_investor_workspaces and stays fail-soft when the table is missing', () => {
    expect(WORKSPACE_TABLE).toBe('my_investor_workspaces');
    expect(cloudTableAbsent({ code: 'PGRST205', message: 'Could not find the table' })).toBe(true);
    expect(cloudTableAbsent({ code: '42P01', message: 'relation does not exist' })).toBe(true);
    expect(cloudTableAbsent({ message: 'relation does not exist' })).toBe(false);
    const sync = readFileSync(path.join(process.cwd(), 'apps/web/src/lib/my-investor/sync.ts'), 'utf8');
    const types = readFileSync(path.join(process.cwd(), 'apps/web/src/lib/my-investor/types.ts'), 'utf8');
    expect(types).toContain("WORKSPACE_TABLE = 'my_investor_workspaces'");
    expect(sync).toContain('WORKSPACE_TABLE');
    expect(sync).toContain('cloudTableAbsent');
    expect(sync).not.toMatch(/my_lending_workspaces|my_senior_workspaces|my_insurance/);
    expect(sync).not.toMatch(/user_profiles|saved_firms|saved_professionals|saved_portfolios/);
  });

  it('reports the env names required to leave guest mode', () => {
    expect(missingSupabaseEnvNames({})).toEqual([
      'NEXT_PUBLIC_SUPABASE_URL',
      'NEXT_PUBLIC_SUPABASE_ANON_KEY',
      'SUPABASE_SERVICE_ROLE_KEY',
    ]);
    expect(missingPublicSupabaseEnvNames({})).toEqual([
      'NEXT_PUBLIC_SUPABASE_URL',
      'NEXT_PUBLIC_SUPABASE_ANON_KEY',
    ]);
    expect(
      missingSupabaseEnvNames({
        NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon',
        SUPABASE_SERVICE_ROLE_KEY: 'service',
      }),
    ).toEqual(['NEXT_PUBLIC_SUPABASE_URL']);
  });

  it('keeps workspace SQL drafts unapplied', () => {
    const create = readFileSync(
      path.join(process.cwd(), 'database/drafts/create-my-investor-workspaces-NOT-APPLIED.sql'),
      'utf8',
    );
    const rollback = readFileSync(
      path.join(process.cwd(), 'database/drafts/ROLLBACK-my-investor-workspaces-NOT-APPLIED.sql'),
      'utf8',
    );
    expect(create).toContain('NOT APPLIED');
    expect(create).toContain('public.my_investor_workspaces');
    expect(create).toContain('FORCE ROW LEVEL SECURITY');
    expect(create).toContain('Users manage own my_investor workspace');
    expect(rollback).toContain('NOT APPLIED');
    expect(rollback).toContain('DROP TABLE public.my_investor_workspaces');
  });

  it('keeps the deletion-generation drafts separate and unapplied', () => {
    const create = readFileSync(
      path.join(process.cwd(), 'database/drafts/0017-my-investor-workspace-deletion-generation-NOT-APPLIED.sql'),
      'utf8',
    );
    const rollback = readFileSync(
      path.join(
        process.cwd(),
        'database/drafts/ROLLBACK-0017-my-investor-workspace-deletion-generation-NOT-APPLIED.sql',
      ),
      'utf8',
    );
    expect(create).toContain('NOT APPLIED');
    expect(create).toContain('deletion_generation');
    expect(create).toContain('investor_save_workspace');
    expect(create).toContain('investor_delete_workspace');
    expect(create).toContain("SET search_path = ''");
    expect(create).toContain('REVOKE INSERT, UPDATE, DELETE ON TABLE public.my_investor_workspaces FROM authenticated, anon');
    expect(create).toContain('GRANT EXECUTE ON FUNCTION public.investor_save_workspace(jsonb, bigint) TO authenticated');
    expect(create).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.investor_save_workspace\(jsonb, bigint\) TO anon/);
    expect(rollback).toContain('NOT APPLIED');
    expect(rollback).toContain('DROP FUNCTION IF EXISTS public.investor_save_workspace');
    expect(rollback).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.my_investor_workspaces TO authenticated');
  });
});
