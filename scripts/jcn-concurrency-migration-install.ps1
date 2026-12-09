
param(
    [switch]$Approved
)

# =========================================================
# JCN STUDIO V2
# PHASE 1H.4C.3H-C.3
# GUARDED CONCURRENCY MIGRATION INSTALLATION
#
# TARGET: Disposable local PostgreSQL database ONLY
# No production Supabase access.
# Does not modify the original migration.
# =========================================================

$ErrorActionPreference = "Stop"

$psql = "C:\Program Files\PostgreSQL\19\bin\psql.exe"

$dbHost = "127.0.0.1"
$dbPort = 5432
$dbUser = "postgres"
$dbName = "jcn_studio_v2_concurrency_test"

$root = Split-Path -Parent $PSScriptRoot

$original = Join-Path $root `
    "sql\jcn_studio_v2_phase1h4c3_snapshot_CANDIDATE.sql"

$migration = Join-Path $root `
    "sql\jcn_studio_v2_phase1h4c3_concurrency_CANDIDATE.sql"

$originalHash = "6C700989868A8CC8F686984C582442B71EA8D36802114CF0592D91C8328553BC"

$expectedHash = "40F467FBDF79B0E2844694376619F399C1386869477E8A32DF06A218C21A5DEB"

Write-Host ""
Write-Host "=== JCN CONCURRENCY MIGRATION INSTALL ===" -ForegroundColor Cyan

# =========================================================
# 01. EXPLICIT APPROVAL
# =========================================================

if (-not $Approved) {
    throw "Explicit -Approved flag required. No SQL executed."
}

# =========================================================
# 02. VERIFY FILES
# =========================================================

foreach ($file in @($psql, $original, $migration)) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
        throw "Required file missing: $file"
    }
}

# =========================================================
# 03. VERIFY BOTH FIXED FINGERPRINTS
# =========================================================

$actualOriginal = (
    Get-FileHash -LiteralPath $original -Algorithm SHA256
).Hash

$actualCandidate = (
    Get-FileHash -LiteralPath $migration -Algorithm SHA256
).Hash

if ($actualOriginal -ne $originalHash) {
    throw "Original SQL fingerprint mismatch."
}

if ($actualCandidate -ne $expectedHash) {
    throw "Concurrency SQL fingerprint mismatch."
}

Write-Host "PASS: Both SQL fingerprints verified." -ForegroundColor Green

# =========================================================
# 04. VERIFY EXACT TRANSFORMATION
# =========================================================

$sourceSql = [System.IO.File]::ReadAllText(
    (Resolve-Path -LiteralPath $original).Path
)

$targetSql = [System.IO.File]::ReadAllText(
    (Resolve-Path -LiteralPath $migration).Path
)

$oldName = "jcn_studio_v2_test"
$newName = "jcn_studio_v2_concurrency_test"

$oldCount = [regex]::Matches(
    $sourceSql,
    [regex]::Escape($oldName)
).Count

if ($oldCount -ne 4) {
    throw "Unexpected original database guard count."
}

if ($sourceSql.Replace($oldName, $newName) -cne $targetSql) {
    throw "Concurrency SQL differs beyond approved replacement."
}

Write-Host "PASS: Exact SQL transformation verified." -ForegroundColor Green

# =========================================================
# 05. VERIFY LOCAL DATABASE IDENTITY
# =========================================================

Write-Host ""
Write-Host "Checking isolated database..." -ForegroundColor Yellow

$identitySql = @'
SELECT
    current_database() || '|' ||
    host(inet_server_addr()) || '|' ||
    inet_server_port()::text || '|' ||
    current_user;
'@

$identityOutput = & $psql `
    -h $dbHost -p $dbPort -U $dbUser -d $dbName `
    -X -W -A -t -P pager=off `
    -v "ON_ERROR_STOP=1" `
    -c $identitySql

if ($LASTEXITCODE -ne 0) {
    throw "Database connection failed."
}

$identity = ($identityOutput | Out-String).Trim()

$expectedIdentity = "jcn_studio_v2_concurrency_test|127.0.0.1|5432|postgres"

if ($identity -ne $expectedIdentity) {
    throw "Unexpected database identity: $identity"
}

Write-Host "PASS: Exact isolated database verified." -ForegroundColor Green

# =========================================================
# 06. VERIFY INSTALLATION PREREQUISITES
# =========================================================

$preflightSql = @'
SELECT
    (
        to_regclass('public.customer_users') IS NOT NULL
        AND
        to_regclass('public.jcn_studio_v2_artwork_manifests') IS NOT NULL
        AND
        to_regclass('public.jcn_studio_v2_design_snapshots') IS NULL
        AND
        to_regprocedure(
            'public.jcn_studio_v2_snapshot_commit_v1(uuid,uuid,integer,jsonb,text)'
        ) IS NULL
        AND
        to_regprocedure(
            'public.jcn_studio_v2_snapshot_read_v1(uuid,uuid,integer)'
        ) IS NULL
    )::text;
'@

$preflightOutput = & $psql `
    -h $dbHost -p $dbPort -U $dbUser -d $dbName `
    -X -W -A -t -P pager=off `
    -v "ON_ERROR_STOP=1" `
    -c $preflightSql

if ($LASTEXITCODE -ne 0) {
    throw "Migration preflight query failed."
}

if (($preflightOutput | Out-String).Trim() -ne "true") {
    throw "Target database is not in the expected pre-install state."
}

Write-Host "PASS: Required tables exist." -ForegroundColor Green
Write-Host "PASS: Snapshot schema not already installed." -ForegroundColor Green

# =========================================================
# 07. RECHECK CANDIDATE BEFORE EXECUTION
# =========================================================

if (
    (Get-FileHash -LiteralPath $migration -Algorithm SHA256).Hash -ne
    $expectedHash
) {
    throw "Migration changed during preflight."
}

# =========================================================
# 08. EXECUTE MIGRATION ON DISPOSABLE DATABASE
# =========================================================

Write-Host ""
Write-Host "Installing snapshot schema in isolated database..." -ForegroundColor Yellow

& $psql `
    -h $dbHost -p $dbPort -U $dbUser -d $dbName `
    -X -W -P pager=off `
    -v "ON_ERROR_STOP=1" `
    -f $migration

if ($LASTEXITCODE -ne 0) {
    throw "Concurrency migration installation failed. Do not retry before inspecting database state."
}

Write-Host "PASS: Migration execution completed." -ForegroundColor Green

# =========================================================
# 09. VERIFY INSTALLED SCHEMA
# =========================================================

$verifySql = @'
SELECT
    (
        to_regclass('public.jcn_studio_v2_design_snapshots') IS NOT NULL
        AND
        to_regprocedure(
            'public.jcn_studio_v2_snapshot_commit_v1(uuid,uuid,integer,jsonb,text)'
        ) IS NOT NULL
        AND
        to_regprocedure(
            'public.jcn_studio_v2_snapshot_read_v1(uuid,uuid,integer)'
        ) IS NOT NULL
        AND
        EXISTS (
            SELECT 1
            FROM pg_class
            WHERE oid = 'public.jcn_studio_v2_design_snapshots'::regclass
              AND relrowsecurity
              AND relforcerowsecurity
        )
        AND
        EXISTS (
            SELECT 1
            FROM pg_trigger
            WHERE tgrelid =
              'public.jcn_studio_v2_design_snapshots'::regclass
              AND tgname = 'jcn_studio_v2_snapshot_immutable'
              AND tgenabled <> 'D'
        )
    )::text;
'@

$verifyOutput = & $psql `
    -h $dbHost -p $dbPort -U $dbUser -d $dbName `
    -X -W -A -t -P pager=off `
    -v "ON_ERROR_STOP=1" `
    -c $verifySql

if ($LASTEXITCODE -ne 0) {
    throw "Post-install verification query failed."
}

if (($verifyOutput | Out-String).Trim() -ne "true") {
    throw "Post-install schema verification failed."
}

# =========================================================
# 10. SUCCESS
# =========================================================

Write-Host ""
Write-Host "========================================" -ForegroundColor Green
Write-Host " CONCURRENCY MIGRATION INSTALL PASSED" -ForegroundColor Green
Write-Host "========================================" -ForegroundColor Green

Write-Host "PASS: Snapshot table installed." -ForegroundColor Green
Write-Host "PASS: Commit and read RPCs installed." -ForegroundColor Green
Write-Host "PASS: RLS enabled and forced." -ForegroundColor Green
Write-Host "PASS: Immutability trigger verified." -ForegroundColor Green

Write-Host ""
Write-Host "TARGET: $dbName" -ForegroundColor Cyan
Write-Host "ORIGINAL TEST DATABASE NOT MODIFIED" -ForegroundColor Green
Write-Host "PRODUCTION SUPABASE NOT ACCESSED" -ForegroundColor Green
