<#
.SYNOPSIS
  One local run of the profiles pipeline: refresh the RPH archive, crawl the circuit rounds, link eLorcana
  Elo, dry-run the loader, report. Person-level data lives only on this machine, so this cannot run in CI.

  powershell -File live\tools\refresh_profiles.ps1              # refresh + dry run + report; publishes NOTHING
  powershell -File live\tools\refresh_profiles.ps1 -Full        # re-list every weekly window since 2025-05 (monthly)
  powershell -File live\tools\refresh_profiles.ps1 -Commit      # ...then upsert into Supabase (needs 213 applied)
  powershell -File live\tools\refresh_profiles.ps1 -Commit -Prune   # ...and delete published events no longer selected

  Steps (each timed, all output in <RphDir>\refresh_<date>.log):
    1. back up rph.sqlite (rolling, one file)      2. rph_db.py list <Days>   3. rph_db.py fetch
       then sweep (new event ids: the only way to find UNLISTED events) and recheck (unfinished ones)
    4. node live/tools/crawl_circuit.mjs (resumes; new circuit events only)  [+ -SetChamps]
    5. scripts/link_elorcana_elo.py, scripts/elo/read_cuts.py (which Set Championship top cuts were played)
    6. scripts/load_rph_profiles.py (dry run; lists prune candidates)
    7. live/tools/refresh_report.py (counts vs the last run, new events, pair / Elo coverage)
    8. scripts/elo/build_store_stats.py: every store's totals, events and winners for Store Status (published with -Commit)
  -Commit is OFF by default and is refused when the report carries a "!!" warning.
#>
param(
  [int]$Days = 28,                 # how far back `list` looks; a multi-day event closes late, so not just last week
  [switch]$Full,                   # list every window since 2025-05 instead (slow: ~86 windows)
  [switch]$SetChamps,              # also crawl Set Championships of 8+ (see docs/claude/live-data-pipeline.md; ~1 h the first time)
  [switch]$SkipRefresh,            # steps 1-3 off: re-run the rest on the archive as it is
  [switch]$Commit,                 # PUBLISH: loader --commit after the dry run
  [switch]$Prune,                  # with -Commit: also delete published events outside the selection
  [string]$RphDir = "C:\Users\zaven\Desktop\Duels\meta\rph_db"
)
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$py = "C:\Users\zaven\AppData\Local\Python\pythoncore-3.14-64\python.exe"
if (-not (Test-Path $py)) { $py = "python" }
$log = Join-Path $RphDir ("refresh_{0}.log" -f (Get-Date -Format "yyyy-MM-dd"))
$tmp = Join-Path $env:TEMP ("refresh_profiles_{0}.out" -f $PID)
$script:report = ""
$script:times = @()

if ($Prune -and -not $Commit) { throw "-Prune only acts together with -Commit (the dry run lists what would go)" }
if (-not (Test-Path (Join-Path $RphDir "rph.sqlite"))) { throw "no rph.sqlite in $RphDir" }

function Log([string]$m) { Add-Content -Path $log -Value $m -Encoding UTF8; Write-Host $m }

# Run one command, stdout+stderr to a temp file (cmd does the redirect, so PowerShell 5.1 does not turn
# stderr into errors), then into the log and the console. Returns the exit code.
function Step([string]$name, [string]$exe, [string[]]$arguments, [switch]$Soft) {
  Log "==== [$name] $(Get-Date -Format 'HH:mm:ss')"
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $q = ($arguments | ForEach-Object { '"' + $_ + '"' }) -join " "
  Push-Location $repo
  try { cmd /c "`"$exe`" $q > `"$tmp`" 2>&1"; $code = $LASTEXITCODE } finally { Pop-Location }
  $text = if (Test-Path $tmp) { Get-Content $tmp -Raw -Encoding UTF8 } else { "" }
  if ($text) { Log $text.TrimEnd() }
  $script:times += ("{0,-26} {1,6:N1} min  exit {2}" -f $name, $sw.Elapsed.TotalMinutes, $code)
  if ($name -eq "report") { $script:report = $text }
  if ($code -ne 0) {
    if ($Soft) { Log "!! [$name] exited $code (continuing: its data is optional)"; return $code }
    throw "[$name] exited $code; stopped. Log: $log"
  }
  return 0
}

Log ("######## profiles refresh {0}  Days={1} Full={2} SetChamps={3} Commit={4} Prune={5}" -f (Get-Date -Format s), $Days, $Full, $SetChamps, $Commit, $Prune)
if (-not $SkipRefresh) {
  Copy-Item (Join-Path $RphDir "rph.sqlite") (Join-Path $RphDir "rph_prerefresh.sqlite") -Force
  Log "backed up rph.sqlite -> rph_prerefresh.sqlite"
  $listArgs = @("-u", (Join-Path $RphDir "rph_db.py"), "list"); if (-not $Full) { $listArgs += "$Days" }
  Step "rph list" $py $listArgs | Out-Null
  Step "rph fetch" $py @("-u", (Join-Path $RphDir "rph_db.py"), "fetch") | Out-Null
  Step "rph sweep (unlisted)" $py @("-u", (Join-Path $RphDir "rph_db.py"), "sweep") | Out-Null
  Step "rph recheck" $py @("-u", (Join-Path $RphDir "rph_db.py"), "recheck") | Out-Null
}
$crawl = @("live/tools/crawl_circuit.mjs"); if ($SetChamps) { $crawl += @("--setchamps", "--workers", "12") }
Step "crawl circuit" "node" $crawl | Out-Null
Step "link eLorcana Elo" $py @("-I", "scripts/link_elorcana_elo.py") -Soft | Out-Null
Step "Set Championship top cuts" $py @("-I", "scripts/elo/read_cuts.py") -Soft | Out-Null
Step "loader dry run" $py @("-I", "scripts/load_rph_profiles.py") | Out-Null
Step "report" $py @("-I", "live/tools/refresh_report.py") | Out-Null
Step "store stats dry run" $py @("-I", "scripts/elo/build_store_stats.py") | Out-Null

$warn = $script:report -split "`n" | Where-Object { $_ -match "^\s*!!" }
Log "---- timings"; $script:times | ForEach-Object { Log "  $_" }
if ($warn) { Log "---- WARNINGS"; $warn | ForEach-Object { Log $_ } }

if ($Commit) {
  if ($warn) { throw "-Commit refused: the report has warnings (above). Fix or look first; nothing was published." }
  $c = @("-I", "scripts/load_rph_profiles.py", "--commit"); if ($Prune) { $c += "--prune" }
  Step "loader COMMIT" $py $c | Out-Null
  Step "store stats COMMIT" $py @("-I", "scripts/elo/build_store_stats.py", "--commit") | Out-Null
  Log "published."
} else {
  Log "nothing published (dry run). To publish once 213 is applied: -Commit [-Prune]"
}
Remove-Item $tmp -ErrorAction SilentlyContinue
