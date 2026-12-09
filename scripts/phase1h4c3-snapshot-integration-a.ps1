
param(
    [switch]$Approved
)

# =========================================================
# JCN STUDIO V2
# PHASE 1H.4C.3H-A
# LOCAL POSTGRESQL SECURITY INTEGRATION TEST
#
# Runs migration and assertions in ONE transaction.
# Replaces the migration COMMIT with ROLLBACK.
#
# NO PERMANENT SNAPSHOT TABLE OR RECORDS.
# =========================================================

$ErrorActionPreference = "Stop"

$psql = "C:\Program Files\PostgreSQL\19\bin\psql.exe"
$db = "jcn_studio_v2_test"
$dbHost = "127.0.0.1"
$dbPort = 5432

$migration = Join-Path $PSScriptRoot `
    "..\sql\jcn_studio_v2_phase1h4c3_snapshot_CANDIDATE.sql"

$expectedHash = "6C700989868A8CC8F686984C582442B71EA8D36802114CF0592D91C8328553BC"

if (-not $Approved) {
    throw "Explicit -Approved flag required."
}

if (-not (Test-Path -LiteralPath $psql)) {
    throw "PostgreSQL executable not found."
}

if (-not (Test-Path -LiteralPath $migration)) {
    throw "Migration candidate not found."
}

$actualHash = (
    Get-FileHash -LiteralPath $migration -Algorithm SHA256
).Hash

if ($actualHash -ne $expectedHash) {
    throw "SQL fingerprint mismatch. No SQL executed."
}

Write-Host "=== PHASE 1H.4C.3H-A INTEGRATION ===" -ForegroundColor Cyan
Write-Host "PASS: Fixed SQL fingerprint verified." -ForegroundColor Green

# =========================================================
# 01. EXACT DATABASE CHECK
# =========================================================

$identity = & $psql `
    -h $dbHost -p $dbPort -U postgres -d $db `
    -X -w -A -t -v "ON_ERROR_STOP=1" `
    -c "SELECT current_database() || '|' || host(inet_server_addr()) || '|' || inet_server_port() || '|' || current_user;"

if ($LASTEXITCODE -ne 0) {
    throw "Database connection verification failed."
}

if (($identity | Out-String).Trim() -ne
    "jcn_studio_v2_test|127.0.0.1|5432|postgres") {
    throw "Unexpected database identity."
}

Write-Host "PASS: Exact local database verified." -ForegroundColor Green

$absent = & $psql `
    -h $dbHost -p $dbPort -U postgres -d $db `
    -X -w -A -t -v "ON_ERROR_STOP=1" `
    -c "SELECT to_regclass('public.jcn_studio_v2_design_snapshots') IS NULL;"

if ($LASTEXITCODE -ne 0 -or
    ($absent | Out-String).Trim() -ne "t") {
    throw "Snapshot table preflight failed."
}

# =========================================================
# 02. SQL INTEGRATION ASSERTIONS
# =========================================================

$tests = @'

-- =========================================================
-- JCN PHASE 1H.4C.3H-A
-- TRANSACTIONAL SECURITY ASSERTIONS
-- =========================================================

DO $$
DECLARE
  v_rls boolean;
  v_force boolean;
BEGIN
  SELECT relrowsecurity, relforcerowsecurity
  INTO v_rls, v_force
  FROM pg_class
  WHERE oid =
    'public.jcn_studio_v2_design_snapshots'::regclass;

  IF v_rls IS DISTINCT FROM true
     OR v_force IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'RLS configuration test failed.';
  END IF;

  RAISE NOTICE 'PASS 1: RLS enabled and forced';
END;
$$;

DO $$
BEGIN
  IF has_table_privilege(
    'anon',
    'public.jcn_studio_v2_design_snapshots',
    'SELECT'
  ) OR has_table_privilege(
    'authenticated',
    'public.jcn_studio_v2_design_snapshots',
    'SELECT'
  ) OR has_table_privilege(
    'service_role',
    'public.jcn_studio_v2_design_snapshots',
    'SELECT'
  ) OR has_table_privilege(
    'service_role',
    'public.jcn_studio_v2_design_snapshots',
    'INSERT'
  ) THEN
    RAISE EXCEPTION 'Direct table privilege test failed.';
  END IF;

  RAISE NOTICE 'PASS 2: No direct application table access';
END;
$$;

DO $$
BEGIN
  IF NOT has_function_privilege(
    'service_role',
    'public.jcn_studio_v2_snapshot_commit_v1(uuid,uuid,integer,jsonb,text)',
    'EXECUTE'
  ) OR NOT has_function_privilege(
    'service_role',
    'public.jcn_studio_v2_snapshot_read_v1(uuid,uuid,integer)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Service-role RPC grants missing.';
  END IF;

  RAISE NOTICE 'PASS 3: Service-role RPC execution granted';
END;
$$;

DO $$
BEGIN
  IF has_function_privilege(
    'anon',
    'public.jcn_studio_v2_snapshot_commit_v1(uuid,uuid,integer,jsonb,text)',
    'EXECUTE'
  ) OR has_function_privilege(
    'authenticated',
    'public.jcn_studio_v2_snapshot_commit_v1(uuid,uuid,integer,jsonb,text)',
    'EXECUTE'
  ) OR has_function_privilege(
    'anon',
    'public.jcn_studio_v2_snapshot_read_v1(uuid,uuid,integer)',
    'EXECUTE'
  ) OR has_function_privilege(
    'authenticated',
    'public.jcn_studio_v2_snapshot_read_v1(uuid,uuid,integer)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Unauthorized RPC execution privilege.';
  END IF;

  RAISE NOTICE 'PASS 4: Client roles denied RPC execution';
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid =
      'public.jcn_studio_v2_design_snapshots'::regclass
      AND confrelid =
      'public.jcn_studio_v2_artwork_manifests'::regclass
      AND conname = 'jcn_v2_snapshot_manifest_fk'
      AND contype = 'f'
  ) THEN
    RAISE EXCEPTION 'Composite manifest FK missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgrelid =
      'public.jcn_studio_v2_design_snapshots'::regclass
      AND tgname = 'jcn_studio_v2_snapshot_immutable'
      AND tgenabled <> 'D'
  ) THEN
    RAISE EXCEPTION 'Immutability trigger missing.';
  END IF;

  RAISE NOTICE 'PASS 5: Manifest FK and immutable trigger exist';
END;
$$;

DO $$
BEGIN
  BEGIN
    PERFORM public.jcn_studio_v2_snapshot_commit_v1(
      NULL, NULL, 0, '{}'::jsonb, repeat('a',64)
    );

    RAISE EXCEPTION 'TEST FAILED: Invalid commit accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'TEST FAILED:%' THEN
      RAISE;
    END IF;

    IF SQLERRM NOT LIKE '%Invalid snapshot identity%' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    PERFORM public.jcn_studio_v2_snapshot_read_v1(
      NULL, NULL, 0
    );

    RAISE EXCEPTION 'TEST FAILED: Invalid read accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'TEST FAILED:%' THEN
      RAISE;
    END IF;

    IF SQLERRM NOT LIKE '%Invalid snapshot lookup identity%' THEN
      RAISE;
    END IF;
  END;

  RAISE NOTICE 'PASS 6: Invalid RPC identities rejected';
END;
$$;

DO $$
DECLARE
  v_customer uuid := gen_random_uuid();
  v_draft uuid := gen_random_uuid();
  v_constraint text;
BEGIN
  -- Intentionally omit authorization fields.
  -- The named CHECK constraint must reject this
  -- before any foreign-key lookup or insertion.

  BEGIN
    INSERT INTO public.jcn_studio_v2_design_snapshots (
      customer_id,
      draft_id,
      draft_revision,
      snapshot,
      snapshot_sha256
    )
    VALUES (
      v_customer,
      v_draft,
      1,
      jsonb_build_object(
        'source', 'studio-v2',
        'schemaVersion', 1,
        'customerId', v_customer::text,
        'draft', jsonb_build_object(
          'id', v_draft::text,
          'revision', 1
        ),
        'garment', '{}'::jsonb,
        'printing', '[]'::jsonb,
        'layers', '{}'::jsonb,
        'artwork', '[]'::jsonb,
        'history', '{}'::jsonb,
        'authorization', '{}'::jsonb
      ),
      repeat('a',64)
    );

    RAISE EXCEPTION 'TEST FAILED: Incomplete snapshot accepted';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS
      v_constraint = CONSTRAINT_NAME;

    IF v_constraint <>
      'jcn_v2_snapshot_authorization' THEN
      RAISE EXCEPTION
        'Unexpected CHECK failure: %', v_constraint;
    END IF;

  WHEN OTHERS THEN
    RAISE;
  END;

  RAISE NOTICE 'PASS 7: Missing authorization fields rejected';
END;
$$;

-- All assertions above run inside the migration
-- transaction and are rolled back below.

'@

# =========================================================
# 03. PREPARE TRANSACTIONAL TEST SQL
# =========================================================

$sql = [System.IO.File]::ReadAllText(
    (Resolve-Path -LiteralPath $migration).Path
)

$beginPattern = '(?im)^[ \t]*BEGIN[ \t]*;[ \t]*\r?$'
$commitPattern = '(?im)^[ \t]*COMMIT[ \t]*;[ \t]*\r?$'

$beginMatches = [regex]::Matches($sql, $beginPattern)
$commitMatches = [regex]::Matches($sql, $commitPattern)

if ($beginMatches.Count -ne 1 -or
    $commitMatches.Count -ne 1) {
    throw "Unexpected transaction boundaries."
}

# Reject additional standalone transaction-control or
# psql meta-command lines in the reviewed candidate.
$forbidden = @(
    '(?m)^[ \t]*\\',
    '(?im)^[ \t]*ROLLBACK[ \t]*;',
    '(?im)^[ \t]*SAVEPOINT\b',
    '(?im)^[ \t]*RELEASE[ \t]+SAVEPOINT\b',
    '(?im)^[ \t]*START[ \t]+TRANSACTION\b',
    '(?im)^[ \t]*PREPARE[ \t]+TRANSACTION\b'
)

foreach ($pattern in $forbidden) {
    if ($sql -match $pattern) {
        throw "Unexpected SQL transaction control."
    }
}

$commitMatch = $commitMatches[0]

# Preserve the approved migration. Inject assertions
# just before its final COMMIT and replace that COMMIT
# with ROLLBACK, without editing the source file.

$combined = $sql.Substring(0, $commitMatch.Index) +
    "`r`n" + $tests + "`r`nROLLBACK;" +
    $sql.Substring(
        $commitMatch.Index + $commitMatch.Length
    )

if ((Get-FileHash -LiteralPath $migration -Algorithm SHA256).Hash -ne
    $expectedHash) {
    throw "SQL source changed during preparation."
}

# =========================================================
# 04. EXECUTE AND VERIFY ROLLBACK
# =========================================================

$tempFile = Join-Path $env:TEMP (
    "jcn_snapshot_integration_" +
    [guid]::NewGuid().ToString("N") +
    ".sql"
)

$utf8 = New-Object System.Text.UTF8Encoding($false)

$testSucceeded = $false

try {
    [System.IO.File]::WriteAllText(
        $tempFile,
        $combined,
        $utf8
    )

    Write-Host "Running transactional security tests..." -ForegroundColor Yellow

    & $psql `
        -h $dbHost -p $dbPort -U postgres -d $db `
        -X -w -v "ON_ERROR_STOP=1" `
        -f $tempFile

    if ($LASTEXITCODE -ne 0) {
        throw "Snapshot integration test failed."
    }

    $testSucceeded = $true
}
finally {
    Remove-Item -LiteralPath $tempFile `
        -Force -ErrorAction SilentlyContinue
}

if (-not $testSucceeded) {
    throw "Integration did not complete."
}

$remaining = & $psql `
    -h $dbHost -p $dbPort -U postgres -d $db `
    -X -w -A -t -v "ON_ERROR_STOP=1" `
    -c "SELECT to_regclass('public.jcn_studio_v2_design_snapshots') IS NULL;"

if ($LASTEXITCODE -ne 0 -or
    ($remaining | Out-String).Trim() -ne "t") {
    throw "Rollback verification failed."
}

Write-Host ""
Write-Host "PASS: Snapshot table rolled back." -ForegroundColor Green
Write-Host "PHASE 1H.4C.3H-A SECURITY TESTS PASSED" -ForegroundColor Green
Write-Host "NO PERMANENT SNAPSHOT RECORDS" -ForegroundColor Green
