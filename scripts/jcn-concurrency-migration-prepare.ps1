
# =========================================================
# JCN STUDIO V2
# PHASE 1H.4C.3H-C.2
# PREPARE ISOLATED CONCURRENCY MIGRATION
#
# FILE PREPARATION ONLY
# NO DATABASE CHANGES
# =========================================================

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot

$source = Join-Path $root `
    "sql\jcn_studio_v2_phase1h4c3_snapshot_CANDIDATE.sql"

$target = Join-Path $root `
    "sql\jcn_studio_v2_phase1h4c3_concurrency_CANDIDATE.sql"

$expectedSourceHash = "6C700989868A8CC8F686984C582442B71EA8D36802114CF0592D91C8328553BC"

Write-Host ""
Write-Host "=== JCN CONCURRENCY SQL PREPARATION ===" -ForegroundColor Cyan

# 01. Verify source.

if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
    throw "Original snapshot SQL candidate not found."
}

$sourceHash = (
    Get-FileHash -LiteralPath $source -Algorithm SHA256
).Hash

if ($sourceHash -ne $expectedSourceHash) {
    throw "Original SQL fingerprint mismatch. STOP."
}

Write-Host "PASS: Original SQL fingerprint verified." -ForegroundColor Green

# 02. Never overwrite an existing candidate.

if (Test-Path -LiteralPath $target) {
    throw "Concurrency candidate already exists. Refusing overwrite."
}

# 03. Read approved source.

$sql = [System.IO.File]::ReadAllText(
    (Resolve-Path -LiteralPath $source).Path
)

$oldName = "jcn_studio_v2_test"
$newName = "jcn_studio_v2_concurrency_test"

$escapedOldName = [regex]::Escape($oldName)

$matches = [regex]::Matches(
    $sql,
    $escapedOldName
)

Write-Host "Database-name references: $($matches.Count)"

# Four references were identified in the reviewed
# migration: one comment and three SQL guards.

if ($matches.Count -ne 4) {
    throw "Unexpected database guard reference count. STOP."
}

# 04. Replace only approved database-name literals.

$modified = $sql.Replace(
    $oldName,
    $newName
)

if ($modified.Contains($oldName)) {
    throw "Old database name remains in generated SQL."
}

$newCount = [regex]::Matches(
    $modified,
    [regex]::Escape($newName)
).Count

if ($newCount -ne 4) {
    throw "Generated database guard count mismatch."
}

# 05. Verify exact reversible transformation.

$restored = $modified.Replace(
    $newName,
    $oldName
)

if ($restored -cne $sql) {
    throw "Generated SQL differs beyond database-name replacement."
}

# 06. Verify transaction boundaries.

$beginPattern = '(?im)^[ \t]*BEGIN[ \t]*;[ \t]*\r?$'
$commitPattern = '(?im)^[ \t]*COMMIT[ \t]*;[ \t]*\r?$'

if (
    [regex]::Matches($modified, $beginPattern).Count -ne 1 -or
    [regex]::Matches($modified, $commitPattern).Count -ne 1
) {
    throw "Unexpected SQL transaction structure."
}

# 07. Write concurrency-only candidate.

$utf8 = New-Object System.Text.UTF8Encoding($false)

[System.IO.File]::WriteAllText(
    $target,
    $modified,
    $utf8
)

# 08. Re-read generated file and verify contents.

$written = [System.IO.File]::ReadAllText($target)

if ($written -cne $modified) {
    throw "Generated SQL file verification failed."
}

$targetHash = (
    Get-FileHash -LiteralPath $target -Algorithm SHA256
).Hash

# 09. Confirm original source unchanged.

$sourceHashAfter = (
    Get-FileHash -LiteralPath $source -Algorithm SHA256
).Hash

if ($sourceHashAfter -ne $expectedSourceHash) {
    throw "Original migration unexpectedly changed."
}

Write-Host ""
Write-Host "PASS: Four database references updated." -ForegroundColor Green
Write-Host "PASS: Original SQL content preserved." -ForegroundColor Green
Write-Host "PASS: Transaction structure verified." -ForegroundColor Green
Write-Host "PASS: Generated candidate verified." -ForegroundColor Green

Write-Host ""
Write-Host "CONCURRENCY SQL SHA-256:" -ForegroundColor Yellow
Write-Host $targetHash

Write-Host ""
Write-Host "CONCURRENCY MIGRATION PREPARATION PASSED" -ForegroundColor Green
Write-Host "NO SQL EXECUTED" -ForegroundColor Green
Write-Host "NO DATABASE CHANGES" -ForegroundColor Green
