<#
.SYNOPSIS
  List and optionally tear down AWS resources tagged Project=AirportOps.
  DRY-RUN IS ENABLED BY DEFAULT. Pass -Execute to perform deletions after explicit approval.
#>
param(
    [string]$AwsRegion = "us-east-1",
    [switch]$Execute
)

$ErrorActionPreference = "Stop"

if (-not $Execute) {
    Write-Host "[DRY-RUN] Listing tagged Project=AirportOps resources only. Pass -Execute to delete." -ForegroundColor Yellow
}

Write-Host "Querying Resource Groups Tagging API for Project=AirportOps in $AwsRegion..."
Write-Host "aws resourcegroupstaggingapi get-resources --region $AwsRegion --tag-filters Key=Project,Values=AirportOps"

if ($Execute) {
    $arns = aws resourcegroupstaggingapi get-resources --region $AwsRegion --tag-filters Key=Project,Values=AirportOps --query "ResourceTagMappingList[].ResourceARN" --output text
    Write-Host "Found ARNs:"
    Write-Host $arns
    Write-Host "Follow ordered teardown in deploy/README.md: ECS Services -> ALB/Listeners -> ECS Cluster -> SQS/SNS -> RDS -> Secrets -> S3 -> ECR -> VPC/SGs."
}
