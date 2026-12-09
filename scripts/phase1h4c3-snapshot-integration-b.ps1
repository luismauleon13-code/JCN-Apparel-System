
param(
    [switch]$Approved
)

# =========================================================
# JCN STUDIO V2
# PHASE 1H.4C.3H-B
# FUNCTIONAL SNAPSHOT INTEGRATION TESTS
#
# Local PostgreSQL only.
# Runs all operations inside a rolled-back transaction.
# Does NOT permanently apply the migration.
# =========================================================

$ErrorActionPreference = "Stop"

# =========================================================
# 01. FIXED CONFIGURATION
# =========================================================

$psql = "C:\Program Files\PostgreSQL\19\bin\psql.exe"

$dbName = "jcn_studio_v2_test"
$dbHost = "127.0.0.1"
$dbPort = 5432
$dbUser = "postgres"

$migration = Join-Path `
    $PSScriptRoot `
    "..\sql\jcn_studio_v2_phase1h4c3_snapshot_CANDIDATE.sql"

$expectedHash = "6C700989868A8CC8F686984C582442B71EA8D36802114CF0592D91C8328553BC"

if (-not $Approved) {
    throw "Explicit -Approved flag required."
}

# =========================================================
# 02. VERIFY FILES AND SQL FINGERPRINT
# =========================================================

if (-not (Test-Path -LiteralPath $psql -PathType Leaf)) {
    throw "PostgreSQL executable not found."
}

if (-not (Test-Path -LiteralPath $migration -PathType Leaf)) {
    throw "SQL migration candidate not found."
}

$actualHash = (
    Get-FileHash -LiteralPath $migration -Algorithm SHA256
).Hash

if ($actualHash -ne $expectedHash) {
    throw "SQL fingerprint mismatch. No SQL executed."
}

Write-Host "=== PHASE 1H.4C.3H-B ===" -ForegroundColor Cyan
Write-Host "PASS: SQL fingerprint matched." -ForegroundColor Green

# =========================================================
# 03. VERIFY EXACT LOCAL DATABASE
# =========================================================

$identitySql = @'
SELECT current_database() || '|' ||
       host(inet_server_addr()) || '|' ||
       inet_server_port() || '|' ||
       current_user;
'@

$identity = & $psql `
    -h $dbHost -p $dbPort -U $dbUser -d $dbName `
    -X -W -A -t -P pager=off `
    -v "ON_ERROR_STOP=1" `
    -c $identitySql

if ($LASTEXITCODE -ne 0) {
    throw "Database identity query failed."
}

$actualIdentity = ($identity | Out-String).Trim()

if ($actualIdentity -ne
    "jcn_studio_v2_test|127.0.0.1|5432|postgres") {
    throw "Unexpected database target: $actualIdentity"
}

Write-Host "PASS: Exact local database verified." -ForegroundColor Green

# =========================================================
# 04. VERIFY SNAPSHOT TABLE ABSENT
# =========================================================

function Test-TableAbsent {
    $result = & $psql `
        -h $dbHost -p $dbPort -U $dbUser -d $dbName `
        -X -W -A -t -P pager=off `
        -v "ON_ERROR_STOP=1" `
        -c "SELECT to_regclass('public.jcn_studio_v2_design_snapshots') IS NULL;"

    if ($LASTEXITCODE -ne 0) {
        throw "Snapshot table verification failed."
    }

    return (($result | Out-String).Trim() -eq "t")
}

if (-not (Test-TableAbsent)) {
    throw "Snapshot table already exists. Execution refused."
}

Write-Host "PASS: Snapshot table initially absent." -ForegroundColor Green

# =========================================================
# 05. FUNCTIONAL SQL TESTS
# =========================================================

$tests = @'

-- =========================================================
-- JCN STUDIO V2 FUNCTIONAL SNAPSHOT TESTS
-- All fixtures are rolled back with this transaction.
-- =========================================================

DO $$
DECLARE
    v_customer uuid := pg_catalog.gen_random_uuid();
    v_other uuid := pg_catalog.gen_random_uuid();
    v_draft uuid := pg_catalog.gen_random_uuid();
    v_missing_draft uuid := pg_catalog.gen_random_uuid();

    v_snapshot jsonb;
    v_result jsonb;
    v_retry jsonb;
    v_read jsonb;
    v_id uuid;

    v_failed boolean;
BEGIN

    -- -----------------------------------------------------
    -- A. TEMPORARY CUSTOMER FIXTURES
    -- -----------------------------------------------------

    INSERT INTO public.customer_users (
        id, full_name, email, status
    )
    VALUES (
        v_customer,
        'JCN Snapshot Test Customer',
        'snapshot-test@example.test',
        'active'
    );

    INSERT INTO public.customer_users (
        id, full_name, email, status
    )
    VALUES (
        v_other,
        'JCN Inactive Test Customer',
        'snapshot-inactive@example.test',
        'inactive'
    );

    -- -----------------------------------------------------
    -- B. TEMPORARY ARTWORK MANIFEST
    -- -----------------------------------------------------

    -- Empty assets are accepted by the isolated test
    -- table's present CHECK constraint.
    --
    -- This tests database referential integrity ONLY.
    -- It is not proof of verified uploaded artwork.

    INSERT INTO public.jcn_studio_v2_artwork_manifests (
        customer_id,
        draft_id,
        draft_revision,
        assets
    )
    VALUES (
        v_customer,
        v_draft,
        1,
        '[]'::jsonb
    );

    -- -----------------------------------------------------
    -- C. NORMALIZED SNAPSHOT FIXTURE
    -- -----------------------------------------------------

    v_snapshot := jsonb_build_object(
        'schemaVersion', 1,
        'source', 'studio-v2',
        'customerId', v_customer::text,

        'draft', jsonb_build_object(
            'id', v_draft::text,
            'revision', 1
        ),

        'garment', jsonb_build_object(
            'productId', pg_catalog.gen_random_uuid()::text,
            'variants', jsonb_build_array(
                jsonb_build_object(
                    'size', 'M',
                    'color', 'White',
                    'quantity', 2
                )
            ),
            'totalQuantity', 2
        ),

        'printing', jsonb_build_array(
            jsonb_build_object(
                'zone', 'front',
                'format', 'a4_8_2x11_6'
            )
        ),

        'layers', jsonb_build_object(
            'front', jsonb_build_array(),
            'back', jsonb_build_array()
        ),

        'artwork', jsonb_build_array(),

        'history', jsonb_build_object(
            'undoCount', 0,
            'redoCount', 0
        ),

        'authorization', jsonb_build_object(
            'designerApproved', false,
            'checkoutAuthorized', false
        )
    );

    -- -----------------------------------------------------
    -- TEST 1: SUCCESSFUL ATOMIC COMMIT
    -- -----------------------------------------------------

    v_result := public.jcn_studio_v2_snapshot_commit_v1(
        v_customer,
        v_draft,
        1,
        v_snapshot,
        repeat('a', 64)
    );

    IF v_result->>'committed' IS DISTINCT FROM 'true'
       OR v_result->>'id' IS NULL THEN
        RAISE EXCEPTION
          'TEST FAILED: Initial commit not confirmed';
    END IF;

    v_id := (v_result->>'id')::uuid;

    RAISE NOTICE 'PASS 1: Initial snapshot commit';

    -- -----------------------------------------------------
    -- TEST 2: IDENTICAL RETRY RETURNS SAME ID
    -- -----------------------------------------------------

    v_retry := public.jcn_studio_v2_snapshot_commit_v1(
        v_customer,
        v_draft,
        1,
        v_snapshot,
        repeat('a', 64)
    );

    IF (v_retry->>'id')::uuid IS DISTINCT FROM v_id THEN
        RAISE EXCEPTION
          'TEST FAILED: Identical retry created new record';
    END IF;

    RAISE NOTICE 'PASS 2: Idempotent identical retry';

    -- -----------------------------------------------------
    -- TEST 3: CONFLICTING RETRY IS REJECTED
    -- -----------------------------------------------------

    v_failed := false;

    BEGIN
        PERFORM public.jcn_studio_v2_snapshot_commit_v1(
            v_customer,
            v_draft,
            1,
            jsonb_set(
                v_snapshot,
                '{garment,totalQuantity}',
                '999'::jsonb
            ),
            repeat('a', 64)
        );

    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM LIKE
          '%different snapshot content%' THEN
            v_failed := true;
        ELSE
            RAISE;
        END IF;
    END;

    IF NOT v_failed THEN
        RAISE EXCEPTION
          'TEST FAILED: Conflicting retry accepted';
    END IF;

    RAISE NOTICE 'PASS 3: Conflicting retry rejected';

    -- -----------------------------------------------------
    -- TEST 4: COMMITTED SNAPSHOT READ
    -- -----------------------------------------------------

    v_read := public.jcn_studio_v2_snapshot_read_v1(
        v_customer,
        v_draft,
        1
    );

    IF v_read->>'found' IS DISTINCT FROM 'true'
       OR (v_read->>'id')::uuid IS DISTINCT FROM v_id
       OR v_read->'snapshot' IS DISTINCT FROM v_snapshot THEN
        RAISE EXCEPTION
          'TEST FAILED: Snapshot read mismatch';
    END IF;

    RAISE NOTICE 'PASS 4: Snapshot read returns committed data';

    -- -----------------------------------------------------
    -- TEST 5: MISSING ARTWORK MANIFEST REJECTED
    -- -----------------------------------------------------

    v_failed := false;

    BEGIN
        PERFORM public.jcn_studio_v2_snapshot_commit_v1(
            v_customer,
            v_missing_draft,
            1,
            v_snapshot,
            repeat('a', 64)
        );

    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM LIKE
          '%Committed artwork manifest required%' THEN
            v_failed := true;
        ELSE
            RAISE;
        END IF;
    END;

    IF NOT v_failed THEN
        RAISE EXCEPTION
          'TEST FAILED: Missing manifest accepted';
    END IF;

    RAISE NOTICE 'PASS 5: Missing manifest rejected';

    -- -----------------------------------------------------
    -- TEST 6: UPDATE IS REJECTED
    -- -----------------------------------------------------

    v_failed := false;

    BEGIN
        UPDATE public.jcn_studio_v2_design_snapshots
        SET snapshot_sha256 = repeat('b', 64)
        WHERE id = v_id;

    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM LIKE
          '%snapshots are immutable%' THEN
            v_failed := true;
        ELSE
            RAISE;
        END IF;
    END;

    IF NOT v_failed THEN
        RAISE EXCEPTION
          'TEST FAILED: Snapshot UPDATE accepted';
    END IF;

    RAISE NOTICE 'PASS 6: Immutable UPDATE protection';

    -- -----------------------------------------------------
    -- TEST 7: DELETE IS REJECTED
    -- -----------------------------------------------------

    v_failed := false;

    BEGIN
        DELETE FROM public.jcn_studio_v2_design_snapshots
        WHERE id = v_id;

    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM LIKE
          '%snapshots are immutable%' THEN
            v_failed := true;
        ELSE
            RAISE;
        END IF;
    END;

    IF NOT v_failed THEN
        RAISE EXCEPTION
          'TEST FAILED: Snapshot DELETE accepted';
    END IF;

    RAISE NOTICE 'PASS 7: Immutable DELETE protection';

    -- -----------------------------------------------------
    -- TEST 8: INACTIVE CUSTOMER REJECTED
    -- -----------------------------------------------------

    v_failed := false;

    BEGIN
        PERFORM public.jcn_studio_v2_snapshot_commit_v1(
            v_other,
            v_draft,
            1,
            v_snapshot,
            repeat('a', 64)
        );

    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM LIKE
          '%Active customer account required%' THEN
            v_failed := true;
        ELSE
            RAISE;
        END IF;
    END;

    IF NOT v_failed THEN
        RAISE EXCEPTION
          'TEST FAILED: Inactive customer accepted';
    END IF;

    RAISE NOTICE 'PASS 8: Inactive customer rejected';

    -- -----------------------------------------------------
    -- TEST 9: DIFFERENT CUSTOMER LOOKUP IS SCOPED
    -- -----------------------------------------------------

    v_read := public.jcn_studio_v2_snapshot_read_v1(
        v_other,
        v_draft,
        1
    );

    IF v_read->>'found' IS DISTINCT FROM 'false' THEN
        RAISE EXCEPTION
          'TEST FAILED: Foreign lookup returned snapshot';
    END IF;

    RAISE NOTICE 'PASS 9: Customer-scoped lookup';

    -- -----------------------------------------------------
    -- TEST 10: EXACTLY ONE SNAPSHOT STORED
    -- -----------------------------------------------------

    IF (
        SELECT count(*)
        FROM public.jcn_studio_v2_design_snapshots
        WHERE customer_id = v_customer
          AND draft_id = v_draft
          AND draft_revision = 1
    ) <> 1 THEN
        RAISE EXCEPTION
          'TEST FAILED: Duplicate snapshot rows detected';
    END IF;

    RAISE NOTICE 'PASS 10: Exactly one immutable snapshot';

END;
$$;

'@

# =========================================================
# 06. PREPARE ROLLBACK-ONLY SQL
# =========================================================

$sql = [System.IO.File]::ReadAllText(
    (Resolve-Path -LiteralPath $migration).Path
)

$beginPattern = '(?im)^[ \t]*BEGIN[ \t]*;[ \t]*\r?$'
$commitPattern = '(?im)^[ \t]*COMMIT[ \t]*;[ \t]*\r?$'

$beginMatches = [regex]::Matches($sql, $beginPattern)
$commitMatches = [regex]::Matches($sql, $commitPattern)

if (
    $beginMatches.Count -ne 1 -or
    $commitMatches.Count -ne 1
) {
    throw "Unexpected migration transaction boundaries."
}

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
        throw "Unexpected transaction control in migration."
    }
}

$commitMatch = $commitMatches[0]

$combined = (
    $sql.Substring(0, $commitMatch.Index) +
    "`r`n" +
    $tests +
    "`r`nROLLBACK;" +
    $sql.Substring(
        $commitMatch.Index + $commitMatch.Length
    )
)

# Make sure SQL did not change after preflight.

$recheckedHash = (
    Get-FileHash -LiteralPath $migration -Algorithm SHA256
).Hash

if ($recheckedHash -ne $expectedHash) {
    throw "SQL source changed during test preparation."
}

# =========================================================
# 07. EXECUTE TRANSACTIONAL TESTS
# =========================================================

$tempFile = Join-Path `
    $env:TEMP `
    ("jcn_snapshot_functional_" +
     [guid]::NewGuid().ToString("N") +
     ".sql")

$utf8 = New-Object System.Text.UTF8Encoding($false)

$testPassed = $false

try {
    [System.IO.File]::WriteAllText(
        $tempFile,
        $combined,
        $utf8
    )

    Write-Host ""
    Write-Host "Running 10 functional tests..." -ForegroundColor Yellow

    & $psql `
        -h $dbHost -p $dbPort -U $dbUser -d $dbName `
        -X -W -P pager=off `
        -v "ON_ERROR_STOP=1" `
        -f $tempFile

    if ($LASTEXITCODE -ne 0) {
        throw "Functional integration tests failed."
    }

    $testPassed = $true
}
finally {
    Remove-Item `
        -LiteralPath $tempFile `
        -Force `
        -ErrorAction SilentlyContinue
}

# =========================================================
# 08. VERIFY FINAL ROLLBACK
# =========================================================

if (-not $testPassed) {
    throw "Functional integration did not complete."
}

if (-not (Test-TableAbsent)) {
    throw "Rollback verification failed. Inspect local database."
}

Write-Host ""
Write-Host "PASS: Snapshot table rolled back." -ForegroundColor Green
Write-Host "PHASE 1H.4C.3H-B FUNCTIONAL TESTS PASSED" -ForegroundColor Green
Write-Host "NO PERMANENT SNAPSHOT TABLE OR TEST RECORDS" -ForegroundColor Green
