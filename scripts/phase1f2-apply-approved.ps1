# Separate explicit user approval is required for BOTH schema changes and test writes.
param([switch]$Approved, [switch]$RunIntegrationTests)
$ErrorActionPreference = 'Stop'
if (-not $Approved) { throw 'Explicit schema-change approval is required before using -Approved.' }
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Push-Location -LiteralPath $repoRoot
try {
    $runnerArgs = @('scripts/phase1f2-local-db.cjs', 'apply', '--approved')
    if ($RunIntegrationTests) { $runnerArgs += '--test' }
    & node @runnerArgs
    if ($LASTEXITCODE -ne 0) { throw 'Local verification failed; inspect evidence. No automatic reset or retry.' }
} finally {
    Pop-Location
}
