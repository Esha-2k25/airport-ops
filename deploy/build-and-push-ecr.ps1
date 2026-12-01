<#
.SYNOPSIS
  Build linux/amd64 container images, ensure ECR repositories exist, push versioned tags, and verify.
  DRY-RUN IS ENABLED BY DEFAULT. Pass -Execute after explicit AWS approval.
#>
param(
    [string]$AwsAccountId = "<AWS_ACCOUNT_ID>",
    [string]$AwsRegion = "us-east-1",
    [string]$ImageTag = "v1",
    [switch]$Execute
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot

if ([string]::IsNullOrWhiteSpace($ImageTag) -or $ImageTag -eq "latest" -or $ImageTag -match "^<.*>$") {
    throw "ImageTag must be an explicit versioned tag (for example 'v1' or a git SHA), not 'latest' or a placeholder (got '$ImageTag')."
}
if ([string]::IsNullOrWhiteSpace($AwsRegion) -or $AwsRegion -match "^<.*>$") {
    throw "AwsRegion must be a valid AWS region (got '$AwsRegion')."
}

$Registry = "$AwsAccountId.dkr.ecr.$AwsRegion.amazonaws.com"

$Services = @(
    @{ Repo = "airportops-frontend";            Dockerfile = "frontend/Dockerfile" },
    @{ Repo = "airportops-operations-api";      Dockerfile = "services/operations_api/Dockerfile" },
    @{ Repo = "airportops-analytics-service";   Dockerfile = "services/analytics_service/Dockerfile" },
    @{ Repo = "airportops-optimization-worker"; Dockerfile = "services/optimization_worker/Dockerfile" },
    @{ Repo = "airportops-risk-worker";         Dockerfile = "services/risk_worker/Dockerfile" }
)

foreach ($svc in $Services) {
    $dfFull = Join-Path $RepoRoot $svc.Dockerfile
    if (-not (Test-Path -LiteralPath $dfFull -PathType Leaf)) {
        throw "Missing Dockerfile for $($svc.Repo): $dfFull"
    }
}

function Invoke-Checked {
    param(
        [string]$Label,
        [scriptblock]$Command
    )
    & $Command
    if ($LASTEXITCODE -ne 0) {
        throw "$Label failed with exit code $LASTEXITCODE."
    }
}

if (-not $Execute) {
    Write-Host "[DRY-RUN] No AWS or Docker commands executed. Pass -Execute after explicit AWS approval." -ForegroundColor Yellow
    Write-Host "aws sts get-caller-identity --region $AwsRegion --query Account --output text"
    Write-Host "aws ecr get-login-password --region $AwsRegion | docker login --username AWS --password-stdin $Registry"
    foreach ($svc in $Services) {
        $repo = $svc.Repo
        $df = $svc.Dockerfile
        $uri = "${Registry}/${repo}:${ImageTag}"
        Write-Host "aws ecr describe-repositories --repository-names $repo --region $AwsRegion || aws ecr create-repository --repository-name $repo --region $AwsRegion --tags Key=Project,Value=AirportOps"
        Write-Host "docker build --platform linux/amd64 -f $df -t $uri ."
        Write-Host "docker push $uri"
    }
    foreach ($svc in $Services) {
        $repo = $svc.Repo
        Write-Host "aws ecr describe-images --repository-name $repo --image-ids imageTag=$ImageTag --region $AwsRegion"
    }
    exit 0
}

if ([string]::IsNullOrWhiteSpace($AwsAccountId) -or $AwsAccountId -notmatch "^\d{12}$") {
    throw "AwsAccountId must be a 12-digit AWS account ID in -Execute mode (got '$AwsAccountId')."
}

Write-Host "Verifying AWS STS caller identity in region $AwsRegion..."
$callerAccount = (& aws sts get-caller-identity --region $AwsRegion --query Account --output text).Trim()
if ($LASTEXITCODE -ne 0) {
    throw "aws sts get-caller-identity failed with exit code $LASTEXITCODE."
}
if ($callerAccount -ne $AwsAccountId) {
    throw "Authenticated AWS account ($callerAccount) does not match target AwsAccountId ($AwsAccountId)."
}

Write-Host "Logging into Amazon ECR $Registry..."
$ecrPassword = & aws ecr get-login-password --region $AwsRegion
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($ecrPassword)) {
    throw "aws ecr get-login-password failed."
}
$ecrPassword | & docker login --username AWS --password-stdin $Registry
if ($LASTEXITCODE -ne 0) {
    throw "docker login to $Registry failed with exit code $LASTEXITCODE."
}

Push-Location $RepoRoot
try {
    foreach ($svc in $Services) {
        $repo = $svc.Repo
        $df = $svc.Dockerfile
        $uri = "${Registry}/${repo}:${ImageTag}"

        Write-Host "Ensuring ECR repository $repo exists in $AwsRegion..."
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        $descOut = & aws ecr describe-repositories --repository-names $repo --region $AwsRegion 2>&1
        $descExit = $LASTEXITCODE
        $ErrorActionPreference = $prevEap

        if ($descExit -eq 0) {
            Write-Host "Reusing existing ECR repository: $repo"
        } else {
            $descText = ($descOut | Out-String).Trim()
            if ($descText -match "RepositoryNotFoundException" -or $descText -match "RepositoryNotFound") {
                Write-Host "Creating missing ECR repository: $repo"
                Invoke-Checked "aws ecr create-repository ($repo)" {
                    aws ecr create-repository --repository-name $repo --region $AwsRegion --tags Key=Project,Value=AirportOps | Out-Null
                }
            } else {
                throw "Failed inspecting ECR repository '$repo' (exit $descExit): $descText"
            }
        }

        Write-Host "Building $uri from $df (linux/amd64, context: $RepoRoot)..."
        Invoke-Checked "docker build ($repo)" {
            docker build --platform linux/amd64 -f $df -t $uri .
        }

        Write-Host "Pushing $uri..."
        Invoke-Checked "docker push ($repo)" {
            docker push $uri
        }
    }

    Write-Host "Verifying all 5 pushed image tags in ECR..."
    foreach ($svc in $Services) {
        $repo = $svc.Repo
        Invoke-Checked "aws ecr describe-images ($repo`:$ImageTag)" {
            aws ecr describe-images --repository-name $repo --image-ids imageTag=$ImageTag --region $AwsRegion --output json | Out-Null
        }
        Write-Host "Verified ${Registry}/${repo}:${ImageTag}" -ForegroundColor Green
    }
}
finally {
    Pop-Location
}

Write-Host "All 5 AirportOps images built, pushed, and verified with tag '$ImageTag'." -ForegroundColor Green
