$ids = Get-ChildItem retailers/*.yaml |
  ForEach-Object {
    $line = Get-Content $_.FullName | Where-Object { $_ -match '^retailer_id:\s*' } | Select-Object -First 1
    if ($line) {
      ($line -replace '^retailer_id:\s*', '' -replace '"', '' -replace "'", '').Trim()
    }
  } |
  Where-Object { $_ } |
  Sort-Object -Unique

$roots = @(
  'output/crawl-logs-20260410-132345',
  'output/crawl-logs-remaining-20260410-133544'
)

$rows = @()
foreach ($id in $ids) {
  $files = @()
  foreach ($r in $roots) {
    if (Test-Path $r) {
      $files += Get-ChildItem $r -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -like "$id*" }
    }
  }

  if (-not $files) {
    $rows += [PSCustomObject]@{
      retailer_id = $id
      status = 'NO_LOG'
      extraction = ''
      summary = ''
      pdf_files_total = 0
      image_files_total = 0
      log_file = ''
    }
    continue
  }

  $latest = $files | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  $txt = Get-Content $latest.FullName -Raw -ErrorAction SilentlyContinue
  $extract = ([regex]::Matches($txt, '\[Main\] Extraction complete[^\r\n]*') | Select-Object -Last 1).Value
  $summary = ([regex]::Matches($txt, '\[Main\] Done[^\r\n]*') | Select-Object -Last 1).Value
  $hasFatal = ($txt -match '\[FATAL\]') -or ($txt -match '\[ERROR\]')
  $status = if ($summary) { 'DONE' } elseif ($hasFatal) { 'ERROR_NO_DONE' } else { 'INCOMPLETE' }

  $pdfDir = Join-Path 'output/pdfs' $id
  $imgDir = Join-Path 'output/images' $id
  $pdfCount = if (Test-Path $pdfDir) { (Get-ChildItem $pdfDir -Recurse -File | Measure-Object).Count } else { 0 }
  $imgCount = if (Test-Path $imgDir) { (Get-ChildItem $imgDir -Recurse -File | Measure-Object).Count } else { 0 }

  $rows += [PSCustomObject]@{
    retailer_id = $id
    status = $status
    extraction = $extract
    summary = $summary
    pdf_files_total = $pdfCount
    image_files_total = $imgCount
    log_file = $latest.FullName
  }
}

$report = 'output/crawl-validation-aggregate-20260410-1339.json'
$rows | ConvertTo-Json -Depth 4 | Set-Content $report
$rows | Sort-Object status, retailer_id | Format-Table retailer_id, status, pdf_files_total, image_files_total -AutoSize
Write-Host "REPORT=$report"
