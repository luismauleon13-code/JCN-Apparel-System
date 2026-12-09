
param(
    [switch]$Approved
)

# =========================================================
# JCN STUDIO V2
# PHASE 1H.4C.3H-C.4
# CORRECTED TWO-SESSION CONCURRENCY TEST
#
# Disposable LOCAL PostgreSQL database ONLY.
# Existing test records are preserved.
# No production Supabase connections.
#
# Tests:
# A. Identical concurrent commits
# B. Conflicting concurrent commits
# C. Database record verification
# =========================================================

$ErrorActionPreference = "Stop"

# =========================================================
# 01. FIXED CONFIGURATION
# =========================================================

$psql = "C:\Program Files\PostgreSQL\19\bin\psql.exe"

$dbHost = "127.0.0.1"
$dbPort = 5432
$dbUser = "postgres"
$dbName = "jcn_studio_v2_concurrency_test"

$root = Split-Path -Parent $PSScriptRoot

$candidate = Join-Path $root `
    "sql\jcn_studio_v2_phase1h4c3_concurrency_CANDIDATE.sql"

$expectedHash = "40F467FBDF79B0E2844694376619F399C1386869477E8A32DF06A218C21A5DEB"

$idPattern = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

$expectedConflictError =
    'ERROR:\s+Draft revision already contains different snapshot content\.'

# =========================================================
# 02. EXPLICIT APPROVAL
# =========================================================

if (-not $Approved) {
    throw "Explicit -Approved flag required. No SQL executed."
}

# =========================================================
# 03. REQUIRED FILES
# =========================================================

if (-not (Test-Path -LiteralPath $psql -PathType Leaf)) {
    throw "PostgreSQL psql.exe not found."
}

if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) {
    throw "Concurrency SQL candidate not found."
}

$actualHash = (
    Get-FileHash -LiteralPath $candidate -Algorithm SHA256
).Hash

if ($actualHash -ne $expectedHash) {
    throw "Migration fingerprint mismatch. Execution refused."
}

Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host " JCN TWO-SESSION CONCURRENCY TEST" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan

Write-Host "PASS: Migration fingerprint verified." -ForegroundColor Green

# =========================================================
# 04. AUTHENTICATION
# =========================================================

$securePassword = Read-Host `
    "Enter LOCAL PostgreSQL password" `
    -AsSecureString

$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR(
    $securePassword
)

$previousPassword = [Environment]::GetEnvironmentVariable(
    "PGPASSWORD",
    "Process"
)

$testDir = Join-Path $env:TEMP (
    "jcn_concurrency_" +
    [guid]::NewGuid().ToString("N")
)

$processes = @()
$finished = $false

try {

    $env:PGPASSWORD =
        [Runtime.InteropServices.Marshal]::PtrToStringBSTR(
            $ptr
        )

    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
    $ptr = [IntPtr]::Zero

    New-Item `
        -ItemType Directory `
        -Path $testDir `
        -ErrorAction Stop | Out-Null

    $utf8 = New-Object System.Text.UTF8Encoding($false)

    # =====================================================
    # 05. DATABASE QUERY HELPER
    # =====================================================

    function Invoke-LocalSql {
        param(
            [string]$Sql
        )

        $output = & $psql `
            -h $dbHost `
            -p $dbPort `
            -U $dbUser `
            -d $dbName `
            -X `
            -w `
            -q `
            -A `
            -t `
            -P pager=off `
            -v "ON_ERROR_STOP=1" `
            -c $Sql

        if ($LASTEXITCODE -ne 0) {
            throw "Local PostgreSQL query failed."
        }

        return ($output | Out-String).Trim()
    }

    # =====================================================
    # 06. DATABASE IDENTITY AND SCHEMA VERIFICATION
    # =====================================================

    $identity = Invoke-LocalSql @'
SELECT
    current_database() || '|' ||
    host(inet_server_addr()) || '|' ||
    inet_server_port()::text || '|' ||
    current_user || '|' ||
    (
        to_regclass(
            'public.jcn_studio_v2_design_snapshots'
        ) IS NOT NULL
        AND
        to_regprocedure(
            'public.jcn_studio_v2_snapshot_commit_v1(uuid,uuid,integer,jsonb,text)'
        ) IS NOT NULL
        AND
        to_regprocedure(
            'public.jcn_studio_v2_snapshot_read_v1(uuid,uuid,integer)'
        ) IS NOT NULL
    )::text;
'@

    $expectedIdentity =
        "jcn_studio_v2_concurrency_test|127.0.0.1|5432|postgres|true"

    if ($identity -ne $expectedIdentity) {
        throw "Unexpected database or missing schema: $identity"
    }

    Write-Host "PASS: Exact isolated database verified." -ForegroundColor Green

    # Existing snapshots from previous runs are allowed.
    # Never delete or modify them.

    $existingCount = Invoke-LocalSql @'
SELECT count(*)
FROM public.jcn_studio_v2_design_snapshots;
'@

    if ($existingCount -notmatch '^\d+$') {
        throw "Invalid existing snapshot count."
    }

    Write-Host "Existing snapshots: $existingCount" -ForegroundColor Cyan
    Write-Host "PASS: Existing records preserved." -ForegroundColor Green

    # =====================================================
    # 07. CREATE UNIQUE TEST IDENTITIES
    # =====================================================

    $customerId = [guid]::NewGuid().ToString()
    $draftSame = [guid]::NewGuid().ToString()
    $draftConflict = [guid]::NewGuid().ToString()
    $productId = [guid]::NewGuid().ToString()

    $customerEmail =
        "jcn-test-" +
        $customerId.Substring(0, 12) +
        "@example.test"

    # =====================================================
    # 08. INSTALL TEST FIXTURES
    # =====================================================

    $fixtureSql = @"
BEGIN;

INSERT INTO public.customer_users (
    id,
    full_name,
    email,
    status
)
VALUES (
    '$customerId'::uuid,
    'JCN Concurrency Test',
    '$customerEmail',
    'active'
);

INSERT INTO public.jcn_studio_v2_artwork_manifests (
    customer_id,
    draft_id,
    draft_revision,
    assets
)
VALUES
(
    '$customerId'::uuid,
    '$draftSame'::uuid,
    1,
    '[]'::jsonb
),
(
    '$customerId'::uuid,
    '$draftConflict'::uuid,
    1,
    '[]'::jsonb
);

COMMIT;
"@

    $fixtureFile = Join-Path $testDir "fixtures.sql"

    [System.IO.File]::WriteAllText(
        $fixtureFile,
        $fixtureSql,
        $utf8
    )

    Write-Host ""
    Write-Host "Creating isolated test fixtures..." -ForegroundColor Yellow

    & $psql `
        -h $dbHost `
        -p $dbPort `
        -U $dbUser `
        -d $dbName `
        -X `
        -w `
        -q `
        -P pager=off `
        -v "ON_ERROR_STOP=1" `
        -f $fixtureFile

    if ($LASTEXITCODE -ne 0) {
        throw "Test fixture installation failed."
    }

    $fixtureCount = Invoke-LocalSql @"
SELECT count(*)
FROM public.jcn_studio_v2_artwork_manifests
WHERE customer_id = '$customerId'::uuid;
"@

    if ($fixtureCount -ne "2") {
        throw "Test fixture verification failed."
    }

    Write-Host "PASS: Unique customer and manifests created." -ForegroundColor Green

    # =====================================================
    # 09. GENERATE SNAPSHOT COMMIT SQL
    # =====================================================

    function New-CommitSql {
        param(
            [string]$DraftId,
            [int]$TotalQuantity,
            [string]$Hash,
            [int]$HoldSeconds
        )

        return @"
BEGIN;

SET LOCAL lock_timeout = '15s';
SET LOCAL statement_timeout = '30s';

SELECT (
    public.jcn_studio_v2_snapshot_commit_v1(
        '$customerId'::uuid,
        '$DraftId'::uuid,
        1,
        jsonb_build_object(
            'schemaVersion', 1,
            'source', 'studio-v2',
            'customerId', '$customerId',

            'draft', jsonb_build_object(
                'id', '$DraftId',
                'revision', 1
            ),

            'garment', jsonb_build_object(
                'productId', '$productId',
                'variants', jsonb_build_array(
                    jsonb_build_object(
                        'size', 'M',
                        'color', 'White',
                        'quantity', 2
                    )
                ),
                'totalQuantity', $TotalQuantity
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
        ),
        '$Hash'
    )
)->>'id' AS snapshot_id;

SELECT pg_sleep($HoldSeconds);

COMMIT;
"@
    }

    # =====================================================
    # 10. START INDEPENDENT POSTGRESQL SESSION
    # =====================================================

    function Start-TestSession {
        param(
            [string]$Name,
            [string]$Sql
        )

        $sqlFile = Join-Path $testDir "$Name.sql"
        $stdout = Join-Path $testDir "$Name.out"
        $stderr = Join-Path $testDir "$Name.err"

        [System.IO.File]::WriteAllText(
            $sqlFile,
            $Sql,
            $utf8
        )

        $arguments = @(
            "-h", $dbHost,
            "-p", "$dbPort",
            "-U", $dbUser,
            "-d", $dbName,
            "-X",
            "-w",
            "-q",
            "-A",
            "-t",
            "-P", "pager=off",
            "-v", "ON_ERROR_STOP=1",
            "-f", ('"{0}"' -f $sqlFile)
        )

        # Hide console windows created by child psql processes.

        $process = Start-Process `
            -FilePath $psql `
            -ArgumentList $arguments `
            -RedirectStandardOutput $stdout `
            -RedirectStandardError $stderr `
            -WindowStyle Hidden `
            -PassThru

        return [pscustomobject]@{
            Name = $Name
            Process = $process
            Stdout = $stdout
            Stderr = $stderr
        }
    }

    # =====================================================
    # 11. COLLECT SESSION RESULTS
    # =====================================================

    function Wait-TestSession {
        param($Session)

        $process = $Session.Process

        if (-not $process.WaitForExit(45000)) {
            try {
                $process.Kill()
                $process.WaitForExit()
            }
            catch {}

            throw "Session timeout: $($Session.Name)"
        }

        $process.WaitForExit()

        $exitCode = $process.ExitCode

        
# =====================================================
# SAFE POSTGRESQL OUTPUT AND ERROR HANDLING
# =====================================================

$out = ""
$err = ""

if (Test-Path -LiteralPath $Session.Stdout) {
    $content = Get-Content `
        -LiteralPath $Session.Stdout `
        -Raw `
        -ErrorAction SilentlyContinue

    if ($null -ne $content) {
        $out = [string]$content
    }
}

if (Test-Path -LiteralPath $Session.Stderr) {
    $content = Get-Content `
        -LiteralPath $Session.Stderr `
        -Raw `
        -ErrorAction SilentlyContinue

    if ($null -ne $content) {
        $err = [string]$content
    }
}

# Avoid null errors from Regex.IsMatch.

$hasError = $false

if (-not [string]::IsNullOrWhiteSpace($err)) {
    $hasError = [regex]::IsMatch(
        $err,
        '(?m)\bERROR:'
    )
}

# Extract exactly one returned snapshot UUID.

$returnedId = ""

foreach ($line in ($out -split '\r?\n')) {
    $candidateId = $line.Trim()

    if ($candidateId -match $idPattern) {
        if ($returnedId) {
            throw "Multiple snapshot IDs in $($Session.Name)."
        }

        $returnedId = $candidateId.ToLowerInvariant()
    }
}


        Write-Host ""
        Write-Host "SESSION: $($Session.Name)" -ForegroundColor Cyan
        Write-Host "Exit code: $exitCode"
        Write-Host "PostgreSQL ERROR: $hasError"

        if ($returnedId) {
            Write-Host "Snapshot ID: $returnedId"
        }

        if (-not [string]::IsNullOrWhiteSpace($err)) {
            Write-Host "Stderr:"
            Write-Host $err
        }

        return [pscustomobject]@{
            Name = $Session.Name
            ExitCode = [int]$exitCode
            Output = [string]$out
            Error = [string]$err
            HasError = [bool]$hasError
            SnapshotId = [string]$returnedId
        }
    }

    # =====================================================
    # 12. IDENTICAL CONCURRENT COMMITS
    # =====================================================

    Write-Host ""
    Write-Host "TEST A: Identical concurrent commits..." -ForegroundColor Yellow

    $sameHash = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

    $sameSqlA = New-CommitSql `
        -DraftId $draftSame `
        -TotalQuantity 2 `
        -Hash $sameHash `
        -HoldSeconds 3

    $sameSqlB = New-CommitSql `
        -DraftId $draftSame `
        -TotalQuantity 2 `
        -Hash $sameHash `
        -HoldSeconds 0

    $sameA = Start-TestSession "identical_a" $sameSqlA
    $processes += $sameA.Process

    Start-Sleep -Milliseconds 300

    $sameB = Start-TestSession "identical_b" $sameSqlB
    $processes += $sameB.Process

    $resultSameA = Wait-TestSession $sameA
    $resultSameB = Wait-TestSession $sameB

    # Both requests must have no PostgreSQL error.
    # Both must return valid, identical snapshot IDs.

    if (
        $resultSameA.HasError -or
        $resultSameB.HasError -or
        -not $resultSameA.SnapshotId -or
        -not $resultSameB.SnapshotId
    ) {
        throw "Identical concurrent commits failed."
    }

    if (
        $resultSameA.SnapshotId -ne
        $resultSameB.SnapshotId
    ) {
        throw "Identical commits returned different IDs."
    }

    $sameCount = Invoke-LocalSql @"
SELECT count(*)
FROM public.jcn_studio_v2_design_snapshots
WHERE customer_id = '$customerId'::uuid
  AND draft_id = '$draftSame'::uuid
  AND draft_revision = 1;
"@

    if ($sameCount -ne "1") {
        throw "Duplicate identical snapshot records found."
    }

    $storedSameId = Invoke-LocalSql @"
SELECT id::text
FROM public.jcn_studio_v2_design_snapshots
WHERE customer_id = '$customerId'::uuid
  AND draft_id = '$draftSame'::uuid
  AND draft_revision = 1;
"@

    if ($storedSameId -ne $resultSameA.SnapshotId) {
        throw "Stored identical snapshot ID mismatch."
    }

    Write-Host ""
    Write-Host "PASS: Identical requests accepted." -ForegroundColor Green
    Write-Host "PASS: Both returned same snapshot ID." -ForegroundColor Green
    Write-Host "PASS: Exactly one snapshot stored." -ForegroundColor Green

    # =====================================================
    # 13. CONFLICTING CONCURRENT COMMITS
    # =====================================================

    Write-Host ""
    Write-Host "TEST B: Conflicting concurrent commits..." -ForegroundColor Yellow

    $conflictHashA =
        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

    $conflictHashB =
        "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

    $conflictSqlA = New-CommitSql `
        -DraftId $draftConflict `
        -TotalQuantity 2 `
        -Hash $conflictHashA `
        -HoldSeconds 3

    $conflictSqlB = New-CommitSql `
        -DraftId $draftConflict `
        -TotalQuantity 999 `
        -Hash $conflictHashB `
        -HoldSeconds 0

    $conflictA = Start-TestSession "conflict_a" $conflictSqlA
    $processes += $conflictA.Process

    Start-Sleep -Milliseconds 300

    $conflictB = Start-TestSession "conflict_b" $conflictSqlB
    $processes += $conflictB.Process

    $resultConflictA = Wait-TestSession $conflictA
    $resultConflictB = Wait-TestSession $conflictB

    # One request must return an ID with no ERROR.
    # The other must return the exact conflict error.
    #
    # Do not assume which session wins the race.

    $successfulSessions = @(
        @($resultConflictA, $resultConflictB) |
        Where-Object {
            -not $_.HasError -and
            $_.SnapshotId -match $idPattern
        }
    )

    $rejectedSessions = @(
        @($resultConflictA, $resultConflictB) |
        Where-Object {
            $_.HasError -and
            $_.Error -match $expectedConflictError -and
            -not $_.SnapshotId
        }
    )

    if (
        $successfulSessions.Count -ne 1 -or
        $rejectedSessions.Count -ne 1
    ) {
        Write-Host ""
        Write-Host "Conflict result evaluation failed." -ForegroundColor Red

        Write-Host "Session A stderr:"
        Write-Host $resultConflictA.Error

        Write-Host "Session B stderr:"
        Write-Host $resultConflictB.Error

        throw "Expected exactly one success and one conflict rejection."
    }

    $winner = $successfulSessions[0]
    $loser = $rejectedSessions[0]

    Write-Host ""
    Write-Host "Winning session: $($winner.Name)" -ForegroundColor Green
    Write-Host "Rejected session: $($loser.Name)" -ForegroundColor Yellow

    # =====================================================
    # 14. VERIFY STORED CONFLICT RESULT
    # =====================================================

    $conflictCount = Invoke-LocalSql @"
SELECT count(*)
FROM public.jcn_studio_v2_design_snapshots
WHERE customer_id = '$customerId'::uuid
  AND draft_id = '$draftConflict'::uuid
  AND draft_revision = 1;
"@

    if ($conflictCount -ne "1") {
        throw "Conflicting requests produced incorrect row count."
    }

    $storedConflictId = Invoke-LocalSql @"
SELECT id::text
FROM public.jcn_studio_v2_design_snapshots
WHERE customer_id = '$customerId'::uuid
  AND draft_id = '$draftConflict'::uuid
  AND draft_revision = 1;
"@

    if ($storedConflictId -ne $winner.SnapshotId) {
        throw "Stored snapshot does not match winning request."
    }

    $storedQuantity = Invoke-LocalSql @"
SELECT snapshot #>> '{garment,totalQuantity}'
FROM public.jcn_studio_v2_design_snapshots
WHERE customer_id = '$customerId'::uuid
  AND draft_id = '$draftConflict'::uuid
  AND draft_revision = 1;
"@

    # The winning request determines stored content.
    # Session A sends 2, Session B sends 999.

    $expectedQuantity = ""

    if ($winner.Name -eq "conflict_a") {
        $expectedQuantity = "2"
    }
    elseif ($winner.Name -eq "conflict_b") {
        $expectedQuantity = "999"
    }
    else {
        throw "Unexpected winning session."
    }

    if ($storedQuantity -ne $expectedQuantity) {
        throw "Stored content does not match winning request."
    }

    Write-Host ""
    Write-Host "PASS: One conflicting request committed." -ForegroundColor Green
    Write-Host "PASS: Other request rejected by PostgreSQL." -ForegroundColor Green
    Write-Host "PASS: Exactly one winner persisted." -ForegroundColor Green
    Write-Host "PASS: Stored winner content verified." -ForegroundColor Green

    # =====================================================
    # 15. FINAL CUSTOMER-SCOPED VERIFICATION
    # =====================================================

    $total = Invoke-LocalSql @"
SELECT count(*)
FROM public.jcn_studio_v2_design_snapshots
WHERE customer_id = '$customerId'::uuid;
"@

    if ($total -ne "2") {
        throw "Unexpected snapshot count for current test customer."
    }

    # Ensure existing snapshot count increased by two.
    # No previous test snapshots should have been removed.

    $finalCount = Invoke-LocalSql @'
SELECT count(*)
FROM public.jcn_studio_v2_design_snapshots;
'@

    $expectedFinalCount = [int64]$existingCount + 2

    if ([int64]$finalCount -ne $expectedFinalCount) {
        throw "Unexpected global snapshot count after test."
    }

    $finished = $true

    # =====================================================
    # 16. FINAL RESULT
    # =====================================================

    Write-Host ""
    Write-Host "========================================" -ForegroundColor Green
    Write-Host " TWO-SESSION CONCURRENCY TEST PASSED" -ForegroundColor Green
    Write-Host "========================================" -ForegroundColor Green

    Write-Host "PASS: Identical concurrent commits." -ForegroundColor Green
    Write-Host "PASS: Idempotent snapshot ID." -ForegroundColor Green
    Write-Host "PASS: Conflicting request rejected." -ForegroundColor Green
    Write-Host "PASS: No duplicate draft revisions." -ForegroundColor Green
    Write-Host "PASS: Stored content matches winner." -ForegroundColor Green
    Write-Host "PASS: Previous snapshots preserved." -ForegroundColor Green

    Write-Host ""
    Write-Host "Disposable database: $dbName"
    Write-Host "Test customer: $customerId"
    Write-Host "New snapshots: 2"
    Write-Host "Total snapshots: $finalCount"

    Write-Host ""
    Write-Host "PRODUCTION SUPABASE NOT ACCESSED" -ForegroundColor Green

}
finally {

    # =====================================================
    # 17. PROCESS AND CREDENTIAL CLEANUP
    # =====================================================

    foreach ($p in $processes) {
        try {
            if (-not $p.HasExited) {
                $p.Kill()
                $p.WaitForExit()
            }
        }
        catch {}
    }

    if ($ptr -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
    }

    if ($null -eq $previousPassword) {
        Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
    }
    else {
        $env:PGPASSWORD = $previousPassword
    }

    if ($finished -and (Test-Path -LiteralPath $testDir)) {

        Remove-Item `
            -LiteralPath $testDir `
            -Recurse `
            -Force `
            -ErrorAction SilentlyContinue
    }
    elseif (Test-Path -LiteralPath $testDir) {

        Write-Host ""
        Write-Host "Test logs retained for debugging:" -ForegroundColor Yellow
        Write-Host $testDir
    }
}
