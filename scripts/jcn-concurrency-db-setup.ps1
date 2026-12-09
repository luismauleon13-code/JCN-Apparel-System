
param(
    [switch]$Approved
)

# =========================================================
# JCN STUDIO V2
# PHASE 1H.4C.3H-C.1
# ISOLATED CONCURRENCY DATABASE SETUP
#
# LOCAL POSTGRESQL ONLY
# NO PRODUCTION SUPABASE ACCESS
# NEVER OVERWRITE AN EXISTING DATABASE
# =========================================================

$ErrorActionPreference = "Stop"

# =========================================================
# 01. CONFIGURATION
# =========================================================

$psql = "C:\Program Files\PostgreSQL\19\bin\psql.exe"

$dbHost = "127.0.0.1"
$dbPort = 5432
$dbUser = "postgres"

$maintenanceDb = "postgres"
$sourceDb = "jcn_studio_v2_test"
$targetDb = "jcn_studio_v2_concurrency_test"

Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host " JCN STUDIO V2 CONCURRENCY DB SETUP" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

# =========================================================
# 02. EXPLICIT APPROVAL
# =========================================================

if (-not $Approved) {
    throw "Explicit -Approved flag required. No database created."
}

# =========================================================
# 03. VERIFY POSTGRESQL EXECUTABLE
# =========================================================

if (-not (Test-Path -LiteralPath $psql -PathType Leaf)) {
    throw "PostgreSQL 19 psql.exe not found."
}

Write-Host "PASS: PostgreSQL executable found." -ForegroundColor Green

# =========================================================
# 04. VERIFY MAINTENANCE DATABASE CONNECTION
# =========================================================

Write-Host ""
Write-Host "Checking PostgreSQL server..." -ForegroundColor Yellow
Write-Host "Enter PostgreSQL password when prompted." -ForegroundColor Yellow

$identitySql = @'
SELECT
    current_database() || '|' ||
    host(inet_server_addr()) || '|' ||
    inet_server_port()::text || '|' ||
    current_user;
'@

$identityOutput = & $psql `
    -h $dbHost `
    -p $dbPort `
    -U $dbUser `
    -d $maintenanceDb `
    -X `
    -W `
    -A `
    -t `
    -P pager=off `
    -v "ON_ERROR_STOP=1" `
    -c $identitySql

if ($LASTEXITCODE -ne 0) {
    throw "PostgreSQL identity query failed."
}

$identity = ($identityOutput | Out-String).Trim()

$expectedIdentity = "postgres|127.0.0.1|5432|postgres"

if ($identity -ne $expectedIdentity) {
    throw "Unexpected PostgreSQL server: $identity"
}

Write-Host "PASS: Exact local PostgreSQL server verified." -ForegroundColor Green

# =========================================================
# 05. VERIFY SOURCE AND TARGET DATABASES
# =========================================================

Write-Host ""
Write-Host "Checking database availability..." -ForegroundColor Yellow

$preflightSql = @'
SELECT
    EXISTS (
        SELECT 1
        FROM pg_database
        WHERE datname = 'jcn_studio_v2_test'
    )::int::text
    || '|' ||
    EXISTS (
        SELECT 1
        FROM pg_database
        WHERE datname = 'jcn_studio_v2_concurrency_test'
    )::int::text
    || '|' ||
    (
        SELECT count(*)::text
        FROM pg_stat_activity
        WHERE datname = 'jcn_studio_v2_test'
    );
'@

$preflightOutput = & $psql `
    -h $dbHost `
    -p $dbPort `
    -U $dbUser `
    -d $maintenanceDb `
    -X `
    -W `
    -A `
    -t `
    -P pager=off `
    -v "ON_ERROR_STOP=1" `
    -c $preflightSql

if ($LASTEXITCODE -ne 0) {
    throw "Database preflight failed."
}

$preflight = ($preflightOutput | Out-String).Trim()
$parts = $preflight.Split('|')

if ($parts.Count -ne 3) {
    throw "Unexpected preflight result: $preflight"
}

if ($parts[0] -ne "1") {
    throw "Source database does not exist."
}

if ($parts[1] -ne "0") {
    throw "Concurrency database already exists. Refusing to overwrite it."
}

if ($parts[2] -ne "0") {
    throw "Source database has active connections. Close them before cloning."
}

Write-Host "PASS: Source test database exists." -ForegroundColor Green
Write-Host "PASS: Concurrency database does not exist." -ForegroundColor Green
Write-Host "PASS: No active source database sessions." -ForegroundColor Green

# =========================================================
# 06. VERIFY SOURCE TEST SCHEMA
# =========================================================

Write-Host ""
Write-Host "Checking source schema..." -ForegroundColor Yellow

$schemaSql = @'
SELECT
    (
        to_regclass('public.customer_users') IS NOT NULL
        AND
        to_regclass('public.jcn_studio_v2_artwork_manifests') IS NOT NULL
        AND
        to_regclass('public.jcn_studio_v2_design_snapshots') IS NULL
    )::text;
'@

$schemaOutput = & $psql `
    -h $dbHost `
    -p $dbPort `
    -U $dbUser `
    -d $sourceDb `
    -X `
    -W `
    -A `
    -t `
    -P pager=off `
    -v "ON_ERROR_STOP=1" `
    -c $schemaSql

if ($LASTEXITCODE -ne 0) {
    throw "Source schema verification query failed."
}

$schema = ($schemaOutput | Out-String).Trim()

if ($schema -ne "true") {
    throw "Source database schema is not ready for concurrency testing."
}

Write-Host "PASS: Source test schema verified." -ForegroundColor Green

# =========================================================
# 07. CREATE ISOLATED CONCURRENCY DATABASE
# =========================================================

Write-Host ""
Write-Host "Creating isolated concurrency database..." -ForegroundColor Yellow

$createSql = @'
CREATE DATABASE jcn_studio_v2_concurrency_test
WITH TEMPLATE jcn_studio_v2_test;
'@

& $psql `
    -h $dbHost `
    -p $dbPort `
    -U $dbUser `
    -d $maintenanceDb `
    -X `
    -W `
    -P pager=off `
    -v "ON_ERROR_STOP=1" `
    -c $createSql

if ($LASTEXITCODE -ne 0) {
    throw "Concurrency database creation failed."
}

Write-Host "PASS: CREATE DATABASE completed." -ForegroundColor Green

# =========================================================
# 08. VERIFY NEW DATABASE
# =========================================================

Write-Host ""
Write-Host "Verifying created database..." -ForegroundColor Yellow

$verifySql = @'
SELECT
    current_database() || '|' ||
    host(inet_server_addr()) || '|' ||
    inet_server_port()::text || '|' ||
    current_user || '|' ||
    (
        to_regclass('public.customer_users') IS NOT NULL
        AND
        to_regclass('public.jcn_studio_v2_artwork_manifests') IS NOT NULL
        AND
        to_regclass('public.jcn_studio_v2_design_snapshots') IS NULL
    )::text;
'@

$verifyOutput = & $psql `
    -h $dbHost `
    -p $dbPort `
    -U $dbUser `
    -d $targetDb `
    -X `
    -W `
    -A `
    -t `
    -P pager=off `
    -v "ON_ERROR_STOP=1" `
    -c $verifySql

if ($LASTEXITCODE -ne 0) {
    throw "Created database verification failed."
}

$verified = ($verifyOutput | Out-String).Trim()

$expected = "jcn_studio_v2_concurrency_test|127.0.0.1|5432|postgres|true"

if ($verified -ne $expected) {
    throw "Created database identity or schema check failed: $verified"
}

# =========================================================
# 09. FINAL RESULT
# =========================================================

Write-Host ""
Write-Host "========================================" -ForegroundColor Green
Write-Host " CONCURRENCY DATABASE SETUP PASSED" -ForegroundColor Green
Write-Host "========================================" -ForegroundColor Green
Write-Host ""
Write-Host "Database: $targetDb" -ForegroundColor Cyan
Write-Host "Host: $dbHost"
Write-Host "Port: $dbPort"
Write-Host ""
Write-Host "PASS: Isolated database created." -ForegroundColor Green
Write-Host "PASS: Database identity verified." -ForegroundColor Green
Write-Host "PASS: Required tables verified." -ForegroundColor Green
Write-Host "SOURCE DATABASE UNCHANGED" -ForegroundColor Green
Write-Host "PRODUCTION SUPABASE UNTOUCHED" -ForegroundColor Green
