<#
.SYNOPSIS
  Upload verified AirportOps ground-handling and Mendeley CSV datasets to Amazon S3
  using the exact relative object-key layout expected by shared/dataset_store.py.
  DRY-RUN IS ENABLED BY DEFAULT. Pass -Execute after explicit AWS approval.
#>
param(
    [string]$DataBucket = "<DATA_BUCKET>",
    [string]$DataPrefix = "datasets",
    [string]$AwsRegion = "us-east-1",
    [string]$LocalDataRoot = "data/raw",
    [switch]$Execute
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$DataRootPath = if ([System.IO.Path]::IsPathRooted($LocalDataRoot)) {
    $LocalDataRoot
} else {
    Join-Path $RepoRoot $LocalDataRoot
}

$CleanPrefix = $DataPrefix.Trim("/")

# Exact curated CSV layout mirroring shared/dataset_store.py (excludes zips, models, source code, auxiliary files)
$DatasetMappings = @(
    @{ Required = $true;  RelPath = "ground-handling/airport_ground_handling_dataset-main/files/FPE.csv" },
    @{ Required = $true;  RelPath = "turnaround-ml/JATM_20_Stand_Final_Supplement_Archive/input/final_model_ready_turnarounds_PROVISIONAL_20_STANDS.csv" },
    @{ Required = $false; RelPath = "ground-handling/airport_ground_handling_dataset-main/files/FE.csv" },
    @{ Required = $false; RelPath = "ground-handling/airport_ground_handling_dataset-main/files/FU.csv" },
    @{ Required = $false; RelPath = "ground-handling/airport_ground_handling_dataset-main/files/PE.csv" },
    @{ Required = $false; RelPath = "ground-handling/airport_ground_handling_dataset-main/files/PPU.csv" },
    @{ Required = $false; RelPath = "ground-handling/airport_ground_handling_dataset-main/files/PU.csv" }
)

if (-not (Test-Path -LiteralPath $DataRootPath -PathType Container)) {
    throw "LocalDataRoot directory not found: $DataRootPath"
}

$ResolvedPairs = @()
foreach ($entry in $DatasetMappings) {
    $rel = $entry.RelPath
    $localFile = Join-Path $DataRootPath ($rel -replace "/", [System.IO.Path]::DirectorySeparatorChar)
    if (-not (Test-Path -LiteralPath $localFile -PathType Leaf) -or (Get-Item -LiteralPath $localFile).Length -le 0) {
        if ($entry.Required) {
            throw "Required dataset CSV missing or empty: $localFile"
        }
        Write-Warning "Optional benchmark CSV missing locally (skipping): $localFile"
        continue
    }
    $s3Key = if ($CleanPrefix) { "$CleanPrefix/$rel" } else { $rel }
    $ResolvedPairs += @{
        LocalFile = $localFile
        S3Key     = $s3Key
        S3Uri     = "s3://$DataBucket/$s3Key"
        Required  = $entry.Required
    }
}

if (-not $Execute) {
    Write-Host "[DRY-RUN] No AWS S3 upload commands executed. Pass -Execute after explicit AWS approval." -ForegroundColor Yellow
    Write-Host "aws sts get-caller-identity --region $AwsRegion --query Account --output text"
    foreach ($item in $ResolvedPairs) {
        Write-Host "aws s3 cp `"$($item.LocalFile)`" `"$($item.S3Uri)`" --region $AwsRegion"
    }
    foreach ($item in $ResolvedPairs) {
        Write-Host "aws s3api head-object --bucket $DataBucket --key `"$($item.S3Key)`" --region $AwsRegion"
    }
    exit 0
}

if ([string]::IsNullOrWhiteSpace($DataBucket) -or $DataBucket -match "^<.*>$") {
    throw "DataBucket must be an actual S3 bucket name in -Execute mode (got '$DataBucket')."
}
if ([string]::IsNullOrWhiteSpace($AwsRegion) -or $AwsRegion -match "^<.*>$") {
    throw "AwsRegion must be a valid AWS region in -Execute mode (got '$AwsRegion')."
}

Write-Host "Verifying AWS STS caller identity in region $AwsRegion..."
& aws sts get-caller-identity --region $AwsRegion --query Account --output text | Out-Null
if ($LASTEXITCODE -ne 0) {
    throw "aws sts get-caller-identity failed with exit code $LASTEXITCODE."
}

foreach ($item in $ResolvedPairs) {
    Write-Host "Uploading $($item.LocalFile) -> $($item.S3Uri)..."
    & aws s3 cp $item.LocalFile $item.S3Uri --region $AwsRegion
    if ($LASTEXITCODE -ne 0) {
        throw "aws s3 cp failed for $($item.S3Uri) with exit code $LASTEXITCODE."
    }
}

Write-Host "Verifying all uploaded dataset objects via S3 HeadObject..."
foreach ($item in $ResolvedPairs) {
    & aws s3api head-object --bucket $DataBucket --key $item.S3Key --region $AwsRegion --output json | Out-Null
    if ($LASTEXITCODE -ne 0) {
        throw "Verification failed (s3api head-object) for s3://$DataBucket/$($item.S3Key)."
    }
    Write-Host "Verified $($item.S3Uri)" -ForegroundColor Green
}

Write-Host "Dataset S3 upload and verification completed ($($ResolvedPairs.Count) CSV objects)." -ForegroundColor Green
