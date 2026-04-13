$ErrorActionPreference = 'Continue'
$PSNativeCommandUseErrorActionPreference = $false

$ids = Get-ChildItem retailers/*.yaml |
  ForEach-Object {
    $line = Get-Content $_.FullName | Where-Object { $_ -match '^retailer_id:\s*' } | Select-Object -First 1
    if ($line) {
      ($line -replace '^retailer_id:\s*', '' -replace '"', '' -replace "'", '').Trim()
    }
  } |
  Where-Object { $_ -and $_.Length -gt 0 } |
  Sort-Object -Unique

$runStamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$timeoutSec = 90
$logRoot = "output/crawl-logs-$runStamp"
New-Item -Path $logRoot -ItemType Directory -Force | Out-Null

$results = @()
foreach ($id in $ids) {
  Write-Host "=== CRAWL START: $id ==="

  $pdfDir = Join-Path 'output/pdfs' $id
  $imgDir = Join-Path 'output/images' $id
  $beforePdf = if (Test-Path $pdfDir) { (Get-ChildItem $pdfDir -Recurse -File | Measure-Object).Count } else { 0 }
  $beforeImg = if (Test-Path $imgDir) { (Get-ChildItem $imgDir -Recurse -File | Measure-Object).Count } else { 0 }

  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $stdoutLog = Join-Path $logRoot "$id.stdout.log"
  $stderrLog = Join-Path $logRoot "$id.stderr.log"
  $p = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "npm run crawl -- $id" -WorkingDirectory (Get-Location).Path -RedirectStandardOutput $stdoutLog -RedirectStandardError $stderrLog -PassThru

  $timedOut = $false
  try {
    Wait-Process -Id $p.Id -Timeout $timeoutSec
  } catch {
    $timedOut = $true
    try {
      Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
    } catch {
      # ignore
    }
  }
  $sw.Stop()

  if ($timedOut) {
    $exit = 124
  } else {
    $p.Refresh()
    $exit = if ($null -eq $p.ExitCode) { 1 } else { [int]$p.ExitCode }
  }

  $afterPdf = if (Test-Path $pdfDir) { (Get-ChildItem $pdfDir -Recurse -File | Measure-Object).Count } else { 0 }
  $afterImg = if (Test-Path $imgDir) { (Get-ChildItem $imgDir -Recurse -File | Measure-Object).Count } else { 0 }

  $doneLine = if (Test-Path $stdoutLog) { [string](Get-Content $stdoutLog | Where-Object { $_ -match '\[Main\] Done' } | Select-Object -Last 1) } else { '' }
  $extractLine = if (Test-Path $stdoutLog) { [string](Get-Content $stdoutLog | Where-Object { $_ -match 'Extraction complete' } | Select-Object -Last 1) } else { '' }

  $results += [PSCustomObject]@{
    retailer_id = $id
    exit_code = $exit
    duration_sec = [Math]::Round($sw.Elapsed.TotalSeconds, 2)
    extraction = $extractLine
    summary = $doneLine
    pdf_files_added = ($afterPdf - $beforePdf)
    image_files_added = ($afterImg - $beforeImg)
    timed_out = $timedOut
    stdout_log = $stdoutLog
    stderr_log = $stderrLog
  }

  Write-Host "=== CRAWL END: $id (exit=$exit, sec=$([Math]::Round($sw.Elapsed.TotalSeconds, 2))) ==="
}

$reportPath = "output/crawl-validation-$runStamp.json"
$results | ConvertTo-Json -Depth 5 | Set-Content -Path $reportPath

$results |
  Sort-Object exit_code, retailer_id |
  Format-Table retailer_id, exit_code, timed_out, duration_sec, pdf_files_added, image_files_added -AutoSize

Write-Host "REPORT=$reportPath"
Write-Host "LOGROOT=$logRoot"
Write-Host "TIMEOUT_SEC=$timeoutSec"
