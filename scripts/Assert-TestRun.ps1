param(
    [Parameter(Mandatory)][string]$Path,
    [Parameter(Mandatory)][int]$Minimum
)
$ErrorActionPreference = 'Stop'
[xml]$report = Get-Content -LiteralPath $Path -Raw -Encoding utf8
$counts = $report.TestRun.ResultSummary.Counters
Write-Output "$Path total=$($counts.total) passed=$($counts.passed) failed=$($counts.failed) skipped=$($counts.notExecuted)"
if ([int]$counts.total -lt $Minimum -or [int]$counts.passed -ne [int]$counts.total -or
    [int]$counts.executed -ne [int]$counts.total -or $report.TestRun.ResultSummary.outcome -ne 'Completed') {
    throw "Expected at least $Minimum passing cases with no failures or skipped tests."
}
