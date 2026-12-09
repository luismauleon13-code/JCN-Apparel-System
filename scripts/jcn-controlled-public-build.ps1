
param(
    [switch]$Approved
)

$ErrorActionPreference = "Stop"

$expectedBranch = "feature/manual-studio-v2-integration"

$branch = (git branch --show-current).Trim()

if (-not $Approved) {
    throw "Explicit -Approved flag required."
}

if ($branch -ne $expectedBranch) {
    throw "Wrong Git branch. Build refused."
}

$root = (Get-Location).Path
$publicPath = Join-Path $root "public"
$sourcePath = Join-Path $root "customer"

if (
    -not (Test-Path -LiteralPath $publicPath -PathType Container) -or
    -not (Test-Path -LiteralPath $sourcePath -PathType Container)
) {
    throw "Required frontend folders missing."
}

if (
    -not (Test-Path -LiteralPath ".\scripts\prepare-public.js") -or
    -not (Test-Path -LiteralPath ".\package.json")
) {
    throw "Build configuration missing."
}

$backupRoot = Join-Path $env:TEMP (
    "jcn-public-backup-" +
    [guid]::NewGuid().ToString("N")
)

$backupPublic = Join-Path $backupRoot "public"

Write-Host "=== JCN CONTROLLED PUBLIC BUILD ===" -ForegroundColor Cyan

# =====================================================
# 01. BACK UP ENTIRE EXISTING PUBLIC DIRECTORY
# =====================================================

Write-Host "Backing up current public folder..." -ForegroundColor Yellow

New-Item -ItemType Directory -Path $backupPublic -Force |
    Out-Null

Get-ChildItem -LiteralPath $publicPath -Force |
    Copy-Item `
        -Destination $backupPublic `
        -Recurse `
        -Force `
        -ErrorAction Stop

$importantFiles = @(
    "customer/css/jcn-studio-v2-focus-layout.css",
    "customer/js/jcn-studio-v2-draft-store.js",
    "customer/js/jcn-studio-v2-drafts.js",
    "customer/js/jcn-studio-v2-phase1-base.js",
    "customer/html/jcn-customize-v2-phase1.html"
)

foreach ($relative in $importantFiles) {
    $original = Join-Path $publicPath $relative
    $backup = Join-Path $backupPublic $relative

    if (
        -not (Test-Path -LiteralPath $original -PathType Leaf) -or
        -not (Test-Path -LiteralPath $backup -PathType Leaf)
    ) {
        throw "Backup verification failed: $relative"
    }

    $hashA = (Get-FileHash -LiteralPath $original -Algorithm SHA256).Hash
    $hashB = (Get-FileHash -LiteralPath $backup -Algorithm SHA256).Hash

    if ($hashA -ne $hashB) {
        throw "Backup hash mismatch: $relative"
    }
}

Write-Host "PASS: Existing public files backed up." -ForegroundColor Green
Write-Host "Backup directory: $backupRoot" -ForegroundColor Cyan

# =====================================================
# 02. EXECUTE EXISTING BUILD
# =====================================================

Write-Host ""
Write-Host "Running existing JCN public build..." -ForegroundColor Yellow

npm run build

if ($LASTEXITCODE -ne 0) {
    throw "Build failed. Backup preserved at: $backupRoot"
}

Write-Host "PASS: Public build command completed." -ForegroundColor Green

# =====================================================
# 03. VERIFY STUDIO V2 DEPLOYMENT ASSETS
# =====================================================

$files = @(
    "css/jcn-studio-v2-focus-layout.css",
    "js/jcn-studio-v2-draft-store.js",
    "js/jcn-studio-v2-drafts.js",
    "js/jcn-studio-v2-phase1-base.js",
    "js/jcn-studio-v2-design-snapshot.js",
    "js/jcn-studio-v2-quote-review.js",
    "js/jcn-studio-v2-review-payload.js",
    "html/jcn-customize-v2-phase1.html"
)

foreach ($relative in $files) {
    $source = Join-Path $sourcePath $relative
    $destination = Join-Path $publicPath "customer/$relative"

    if (
        -not (Test-Path -LiteralPath $source -PathType Leaf) -or
        -not (Test-Path -LiteralPath $destination -PathType Leaf)
    ) {
        throw "Missing deployment file: $relative"
    }

    $sourceHash = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash
    $destinationHash = (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash

    if ($sourceHash -ne $destinationHash) {
        throw "Deployment asset mismatch: $relative"
    }

    Write-Host "PASS: $relative" -ForegroundColor Green
}

# =====================================================
# 04. FINAL RESULT
# =====================================================

Write-Host ""
Write-Host "========================================" -ForegroundColor Green
Write-Host " JCN CONTROLLED PUBLIC BUILD PASSED" -ForegroundColor Green
Write-Host "========================================" -ForegroundColor Green

Write-Host "Verified Studio V2 assets: $($files.Count)"
Write-Host "Backup: $backupRoot"
Write-Host "NO GIT PUSH OR LIVE DEPLOYMENT PERFORMED" -ForegroundColor Green
