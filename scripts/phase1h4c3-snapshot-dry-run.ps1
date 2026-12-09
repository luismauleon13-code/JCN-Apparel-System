
param(
    [switch]$Approved
)

# =========================================================
# JCN STUDIO V2
# PHASE 1H.4C.3G
# GUARDED LOCAL SNAPSHOT MIGRATION DRY RUN
#
# LOCAL POSTGRESQL ONLY
# EXPECTED RESULT: COMPLETE ROLLBACK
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

# Fixed fingerprint from the previously inspected file.
# Never calculate the expected hash from the same file.
# Any change requires a new manual SQL review.

$expectedHash = "6C700989868A8CC8F686984C582442B71EA8D36802114CF0592D91C8328553BC"

# =========================================================
# 02. REQUIRE EXPLICIT APPROVAL
# =========================================================

if (-not $Approved) {
    throw "Explicit -Approved flag required. No SQL executed."
}

Write-Host ""
Write-Host "=== JCN PHASE 1H.4C.3G DRY RUN ===" -ForegroundColor Cyan

# =========================================================
# 03. VERIFY REQUIRED FILES
# =========================================================

if (-not (Test-Path -LiteralPath $psql -PathType Leaf)) {
    throw "PostgreSQL psql executable was not found."
}

if (-not (Test-Path -LiteralPath $migration -PathType Leaf)) {
    throw "SQL migration candidate was not found."
}

# =========================================================
# 04. VERIFY FIXED SQL FINGERPRINT
# =========================================================

$actualHash = (
    Get-FileHash `
        -LiteralPath $migration `
        -Algorithm SHA256
).Hash

Write-Host "Expected SHA-256: $expectedHash"
Write-Host "Actual SHA-256:   $actualHash"

if ($actualHash -ne $expectedHash) {
    throw "SQL HASH MISMATCH. Manual review required. No SQL executed."
}

Write-Host "PASS: Reviewed SQL fingerprint matched." -ForegroundColor Green

# =========================================================
# 05. VERIFY EXACT LOCAL DATABASE
# =========================================================


$identityQuery = @'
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
    -d $dbName `
    -X `
    -w `
    -A `
    -t `
    -v "ON_ERROR_STOP=1" `
    -c $identityQuery

if ($LASTEXITCODE -ne 0) {
    throw "Local PostgreSQL connection verification failed."
}

$identity = ($identityOutput | Out-String).Trim()

$expectedIdentity = "jcn_studio_v2_test|127.0.0.1|5432|postgres"

if ($identity -ne $expectedIdentity) {
    throw "Unexpected database connection: $identity"
}

Write-Host "PASS: Exact local database verified." -ForegroundColor Green

# =========================================================
# 06. VERIFY SNAPSHOT TABLE DOES NOT EXIST
# =========================================================

function Test-SnapshotTableAbsent {
    $result = & $psql `
        -h $dbHost `
        -p $dbPort `
        -U $dbUser `
        -d $dbName `
        -X `
        -w `
        -A `
        -t `
        -v "ON_ERROR_STOP=1" `
        -c "SELECT to_regclass('public.jcn_studio_v2_design_snapshots') IS NULL;"

    if ($LASTEXITCODE -ne 0) {
        throw "Snapshot table verification query failed."
    }

    return (($result | Out-String).Trim() -eq "t")
}

if (-not (Test-SnapshotTableAbsent)) {
    throw "Snapshot table already exists. Dry run refused."
}

Write-Host "PASS: Snapshot table does not exist." -ForegroundColor Green

# =========================================================
# 07. READ THE REVIEWED SQL CANDIDATE
# =========================================================

$sql = [System.IO.File]::ReadAllText(
    (Resolve-Path -LiteralPath $migration).Path
)


# Support both Windows CRLF and Unix LF line endings.
# Match only standalone transaction statements.

$beginPattern = '(?im)^[ \t]*BEGIN[ \t]*;[ \t]*\r?$'
$commitPattern = '(?im)^[ \t]*COMMIT[ \t]*;[ \t]*\r?$'


$beginCount = [regex]::Matches(
    $sql,
    $beginPattern
).Count

$commitCount = [regex]::Matches(
    $sql,
    $commitPattern
).Count

if ($beginCount -ne 1 -or $commitCount -ne 1) {
    throw "Migration requires exactly one BEGIN; and one COMMIT; statement."
}

# Reject psql meta-commands and unexpected standalone
# transaction statements in this reviewed candidate.

$forbiddenPatterns = @(
    '(?m)^[ \t]*\\',
    '(?im)^[ \t]*ROLLBACK[ \t]*;',
    '(?im)^[ \t]*SAVEPOINT\b',
    '(?im)^[ \t]*RELEASE[ \t]+SAVEPOINT\b',
    '(?im)^[ \t]*START[ \t]+TRANSACTION\b',
    '(?im)^[ \t]*PREPARE[ \t]+TRANSACTION\b',
    '(?im)^[ \t]*COMMIT[ \t]+PREPARED\b',
    '(?im)^[ \t]*ROLLBACK[ \t]+PREPARED\b'
)

foreach ($pattern in $forbiddenPatterns) {
    if ($sql -match $pattern) {
        throw "Unexpected SQL or psql control command detected."
    }
}

Write-Host "PASS: Transaction boundary checks passed." -ForegroundColor Green

# =========================================================
# 08. PREPARE ROLLBACK-ONLY SQL
# =========================================================

# The migration contains one final COMMIT statement.
# Replace it with ROLLBACK in a temporary copy.
# Never modify the original SQL candidate.

$dryRunSql = [regex]::Replace(
    $sql,
    $commitPattern,
    "ROLLBACK;"
)

if (
    [regex]::Matches($dryRunSql, $commitPattern).Count -ne 0 -or
    [regex]::Matches(
        $dryRunSql,
        '(?im)^[ \t]*ROLLBACK[ \t]*;[ \t]*\r?$'
    ).Count -ne 1
) {
    throw "Rollback-only SQL preparation failed."
}

# Recheck the source fingerprint before execution.

$recheckedHash = (
    Get-FileHash `
        -LiteralPath $migration `
        -Algorithm SHA256
).Hash

if ($recheckedHash -ne $expectedHash) {
    throw "SQL candidate changed during preflight. Execution refused."
}

Write-Host "PASS: Rollback-only SQL prepared." -ForegroundColor Green

# =========================================================
# 09. CREATE UNIQUE TEMPORARY SQL FILE
# =========================================================

$tempFile = Join-Path `
    $env:TEMP `
    ("jcn_snapshot_dryrun_" +
     [guid]::NewGuid().ToString("N") +
     ".sql")

$utf8 = New-Object System.Text.UTF8Encoding($false)

# =========================================================
# 10. EXECUTE THE LOCAL TRANSACTIONAL DRY RUN
# =========================================================

$executionPassed = $false

try {
    [System.IO.File]::WriteAllText(
        $tempFile,
        $dryRunSql,
        $utf8
    )

    Write-Host ""
    Write-Host "Executing rollback-only migration on local PostgreSQL..." -ForegroundColor Yellow

    & $psql `
        -h $dbHost `
        -p $dbPort `
        -U $dbUser `
        -d $dbName `
        -X `
        -w `
        -v "ON_ERROR_STOP=1" `
        -f $tempFile

    if ($LASTEXITCODE -ne 0) {
        throw "Local SQL dry run failed. Review PostgreSQL errors."
    }

    $executionPassed = $true
}
finally {
    if (Test-Path -LiteralPath $tempFile) {
        Remove-Item `
            -LiteralPath $tempFile `
            -Force `
            -ErrorAction SilentlyContinue
    }
}

# =========================================================
# 11. VERIFY THE TABLE WAS ROLLED BACK
# =========================================================

if (-not $executionPassed) {
    throw "SQL dry run did not complete successfully."
}

if (-not (Test-SnapshotTableAbsent)) {
    throw "ROLLBACK VERIFICATION FAILED. Inspect the local database."
}

Write-Host ""
Write-Host "PASS: SQL migration executed without reported errors." -ForegroundColor Green
Write-Host "PASS: Snapshot table does not persist." -ForegroundColor Green
Write-Host "PHASE 1H.4C.3G DRY RUN PASSED" -ForegroundColor Green
Write-Host "NO PERMANENT SNAPSHOT TABLE CHANGES" -ForegroundColor Green
