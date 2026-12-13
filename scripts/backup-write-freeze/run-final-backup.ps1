# ClassTime final backup under a verified write freeze. Run by the operator in a normal PowerShell window.
# Separate approval required (docs/backend/BACKUP_WRITE_FREEZE.md). Passwords and R2 keys are typed into hidden
# prompts, live only in this process's environment, and are never written to disk, logs or the command line.
#
#   powershell -NoProfile -File run-final-backup.ps1 -PreflightOnly
#   powershell -ExecutionPolicy Bypass -File run-final-backup.ps1 -ReleaseOnly -DbHost <pooler host>     # manual release
#
# Order: preflight (no changes) -> frozen Worker version -> freeze.sql -> drain and evidence -> pg_dump, roles, R2 copy
# -> evidence again -> manifest. `finally` ALWAYS runs release.sql and redeploys the original version 19.
param(
  [string]$OutRoot,
  [string]$DbHost,
  [switch]$PreflightOnly,
  [string]$ApprovalFile,
  [string]$DbUser = 'postgres.ubwtikzzocuusknonxwp',
  [int]$DbPort = 5432,
  [string]$RcloneImage,
  [switch]$ReleaseOnly
)
$ErrorActionPreference = 'Stop'
$Ref = 'ubwtikzzocuusknonxwp'
$Account = 'a0725a28192795b8ea0e576af2ac85c3'
$PgImage = 'supabase/postgres@sha256:1fe65f6411963e7aee04b9bbf4dbec784879cf179e447ca54b040454bb01e6a7'
$Original = '23d5cbdd-e5a6-4d47-8b74-0fe32782f3bc'   # version 19, the approved service version
$FreezeSource = Join-Path $PSScriptRoot '../../.claude/worktrees/v19-repro/workers/api'
$FreezeCommit = '8fa8b6fa'
$Sql = Join-Path $PSScriptRoot '.'
$Api = 'https://api-dev.class-time.app'
$Rest = "https://$Ref.supabase.co/rest/v1"
$Publishable = 'sb_publishable_aXe52qeBqytHxq4VbTxJ8A_2miXjT6C'
$Log = [System.Collections.Generic.List[string]]::new()
function Say($m) { $line = "$(Get-Date -Format o) $m"; $Log.Add($line); Write-Host $line }
function Need($ok, $m) { if (-not $ok) { throw "STOP: $m" } ; Say "ok  $m" }

function Read-Secret($prompt) {
  $s = Read-Host -AsSecureString $prompt
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}
function Psql([string]$q) {
  # Values reach the container by name from this process's environment, never on the command line.
  $out = $q | docker run --rm -i -e PGPASSWORD -e PGHOST -e PGPORT -e PGUSER -e PGDATABASE -e PGSSLMODE $PgImage psql -X -q -At -v ON_ERROR_STOP=1
  if ($LASTEXITCODE) { throw "psql failed ($LASTEXITCODE)" }
  ($out -join "`n").Trim()
}
function Wrangler([string[]]$a) {
  Push-Location $FreezeSource
  try { $env:WRANGLER_SEND_METRICS = 'false'; $ErrorActionPreference = 'Continue'; $o = & npx wrangler @a 2>&1 | ForEach-Object { "$_" }; if ($LASTEXITCODE) { throw "wrangler $($a[0]) $($a[1]) failed" }; ($o -join "`n") }
  finally { Pop-Location }
}
function Status($method, $url, $headers, $body) {
  try { $r = Invoke-WebRequest -UseBasicParsing -Method $method -Uri $url -Headers $headers -Body $body -ContentType 'application/json' -TimeoutSec 30; return @{ s = [int]$r.StatusCode; b = $r.Content } }
  catch { $resp = $_.Exception.Response; if (-not $resp) { throw }; $b = "$($_.ErrorDetails.Message)"; return @{ s = [int]$resp.StatusCode; b = $b } }
}
# Account-free probes: the Worker gate runs before authentication; the PostgREST guard runs before RLS.
function Probe-Worker { Status POST "$Api/v1/workspaces" @{ 'ClassTime-Client' = 'editor/2.0.1 (win32-x64)' } '{}' }
function Probe-Rest { Status PATCH "$Rest/profiles?id=eq.00000000-0000-0000-0000-000000000000" @{ apikey = $Publishable; Prefer = 'return=minimal' } '{"display_name":null}' }

function Read-FreezeSnapshot {
  $snap = (Psql $snapshotSql) | ConvertFrom-Json
  Need ($snap.writers -eq 0) 'snapshot has zero writers'
  Need ($snap.databaseReadOnly -eq $true -and $snap.postgrestGuard -eq $true) 'database default and PostgREST guard active'
  foreach ($schema in 'public','private','api','auth','storage','vault','supabase_migrations') {
    $value = $snap.tuples.$schema
    Need ($value -is [string] -and $value -cmatch '^[0-9]+
  return $snap
}

if ($PreflightOnly -and $ReleaseOnly) { throw 'Choose only one mode' }
if (!$ReleaseOnly) {
  # No credentials, network calls or output directories until the exact source is eligible.
  $issues = @()
  if (!$ApprovalFile) { $issues += 'Missing explicit write-freeze approval record' }
  else {
    $jsonArgs = @{}
    if ((Get-Command ConvertFrom-Json).Parameters.ContainsKey('DateKind')) { $jsonArgs.DateKind = 'String' }
    $approval = Get-Content -LiteralPath $ApprovalFile -Raw -Encoding UTF8 | ConvertFrom-Json @jsonArgs
    if ($approval.backupId -isnot [string] -or $approval.backupId -cnotmatch '^CT-[0-9]{8}T[0-9]{9}Z -or $approval.scope -isnot [string] -or $approval.scope -cne 'write-freeze' -or $approval.approvedBy -isnot [string] -or
        [string]::IsNullOrWhiteSpace($approval.approvedBy) -or $approval.approvedBy.Length -gt 80 -or
        $approval.approvedAt -isnot [string] -or $approval.approvedAt -notmatch '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$' -or
        [DateTimeOffset]::Parse($approval.approvedAt) -gt [DateTimeOffset]::UtcNow) {
      throw 'Invalid write-freeze approval record'
    }
  }
  # The hosted postgres dump connection can still write in an explicit transaction.
  # A report from another window must never unlock this connection.
  $issues += 'databaseWritesBlocked: explicit READ WRITE allowed on the current backup connection'
  $issues += 'cronSkipped: v2 needs whole-window execution logs even for fetch-only v19'
  if ($issues.Count) { throw ("STOP before credentials or remote changes: " + ($issues -join '; ')) }
  if ($PreflightOnly) { return }
  $snapshotSql = (node (Join-Path $Sql '../backup-write-freeze.cjs') sql) -join "`n"
  if ($LASTEXITCODE -or !$snapshotSql) { throw 'Snapshot SQL unavailable' }
}
if ([string]::IsNullOrWhiteSpace($DbHost)) { throw 'DbHost required' }
$env:PGHOST = $DbHost; $env:PGPORT = "$DbPort"; $env:PGUSER = $DbUser; $env:PGDATABASE = 'postgres'; $env:PGSSLMODE = 'require'
$env:PGPASSWORD = Read-Secret 'Supabase database password (hidden)'
$frozenWorker = $false; $frozenDb = $false; $out = $null; $result = 'STOPPED'
try {
  Need ((Psql 'select current_user') -eq 'postgres') 'connected as postgres'
  if ($ReleaseOnly) { $frozenWorker = $true; $frozenDb = $true; $result = 'RELEASE_ONLY'; return }

  # ---------- preflight: nothing changes here ----------
  Need ($RcloneImage -match '^rclone/rclone@sha256:[0-9a-f]{64}$') 'rclone image pinned by digest'
  Need ($OutRoot -match '^[A-Za-z]:\\$' -and $OutRoot -notmatch '^[CDRX]:') 'use a fresh dedicated backup volume'
  $drive = $OutRoot.Substring(0, 1).ToUpper()
  Need ($drive -ne 'X' -and (Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${drive}:'") ) 'output drive exists and is not the original backup X:'
  Need ((Get-PSDrive $drive).Free -gt 2GB) 'output drive has more than 2 GB free'
  $out = Join-Path $OutRoot $approval.backupId
  Need (-not (Test-Path $out)) 'new backup folder does not exist yet'
  Need ((git -C $FreezeSource rev-parse --short=8 HEAD) -eq $FreezeCommit -and -not (git -C $FreezeSource status --porcelain -- src wrangler.jsonc)) 'freeze source is the reviewed commit, unmodified'
  Need ((Wrangler @('deployments', 'status')) -match [regex]::Escape($Original)) 'version 19 is the active deployment'
  Need ((Psql "select count(*) from pg_db_role_setting s left join pg_roles r on r.oid = s.setrole where (s.setrole = 0 or r.rolname = 'authenticator') and array_to_string(s.setconfig, ',') ~ 'default_transaction_read_only|db_pre_request'") -eq '0') 'no freeze settings before start'
  Need ((Psql "begin; alter role authenticator set pgrst.db_pre_request = 'public.classtime_write_freeze_guard'; alter database postgres set default_transaction_read_only = on; rollback; select 'permitted'") -eq 'permitted') 'postgres may set both freeze settings (rolled back)'
  $w = Probe-Worker; $p = Probe-Rest
  Need ($w.s -ne 503 -and $p.s -ne 405) "service open before freeze (worker $($w.s), rest $($p.s))"
  $env:RCLONE_CONFIG_R2_TYPE = 's3'; $env:RCLONE_CONFIG_R2_PROVIDER = 'Cloudflare'
  $env:RCLONE_CONFIG_R2_ENDPOINT = "https://$Account.r2.cloudflarestorage.com"
  $env:RCLONE_CONFIG_R2_ACCESS_KEY_ID = Read-Secret 'R2 read-only access key ID (hidden)'
  $env:RCLONE_CONFIG_R2_SECRET_ACCESS_KEY = Read-Secret 'R2 read-only secret access key (hidden)'
  New-Item -ItemType Directory -Path $out | Out-Null
  New-Item -ItemType Directory (Join-Path $out 'database'), (Join-Path $out 'r2') | Out-Null
  $rc = @('run', '--rm', '-e', 'RCLONE_CONFIG_R2_TYPE', '-e', 'RCLONE_CONFIG_R2_PROVIDER', '-e', 'RCLONE_CONFIG_R2_ENDPOINT', '-e', 'RCLONE_CONFIG_R2_ACCESS_KEY_ID', '-e', 'RCLONE_CONFIG_R2_SECRET_ACCESS_KEY', '-v', "${out}:/out", $RcloneImage)
  function Rclone([string[]]$a, $logName) { $o = & docker @rc @a --log-file "/out/rclone-$logName.log" --log-level INFO; if ($LASTEXITCODE) { throw "rclone $logName failed" }; ($o -join "`n") }
  $inv = Rclone @('lsjson', '-R', '--files-only', '--hash', 'R2:classtime-dev') 'before'
  Need (($inv | ConvertFrom-Json).Count -gt 0) 'R2 readable with the read-only key'

  # ---------- freeze ----------
  $id = [regex]::Match((Wrangler @('versions', 'upload', '--var', 'WRITE_FREEZE:true', '--var', 'ACCOUNT_WEB_URL:https://account-dev.class-time.app', '--var', 'EMAIL_DAILY_BUDGET_LIMIT:85', '--var', 'EMAIL_FROM_NOTICE:ClassTime <notice@notify.class-time.app>', '--var', 'EMAIL_REPLY_TO:support@class-time.app', '--var', "SUPABASE_PUBLISHABLE_KEY:$Publishable", '--message', 'backup write freeze')), '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}').Value
  Need ($id) "frozen version uploaded ($id)"
  # The uploaded version must carry exactly version 19's bindings (secrets inherited) plus WRITE_FREEZE.
  $names = { param($v) ((Wrangler @('versions', 'view', $v, '--json')) | ConvertFrom-Json).resources.bindings.name | Sort-Object }
  $want = @(& $names $Original) + 'WRITE_FREEZE' | Sort-Object
  Need ((Compare-Object $want (& $names $id)) -eq $null) 'frozen version bindings = version 19 + WRITE_FREEZE'
  $frozenWorker = $true
  Wrangler @('versions', 'deploy', "$id@100", '-y', '--message', 'backup write freeze') | Out-Null
  $frozenDb = $true
  $at = Psql (Get-Content -Raw (Join-Path $Sql 'freeze.sql'))
  $freezeAt = Psql "select now()"
  Say "freeze applied at $freezeAt (recycled $(($at -split "`n")[-1]))"
  $timer = [Diagnostics.Stopwatch]::StartNew()
  Start-Sleep -Seconds 300
  $waited = [math]::Floor($timer.Elapsed.TotalSeconds)
  Need ($waited -ge 300) 'drain waited at least 300 seconds'
  Need ((Psql "select count(*) from pg_db_role_setting s left join pg_roles r on r.oid = s.setrole where (s.setrole = 0 and array_to_string(s.setconfig, ',') ~ 'default_transaction_read_only=on') or (r.rolname = 'authenticator' and array_to_string(s.setconfig, ',') ~ 'db_pre_request=public.classtime_write_freeze_guard')") -eq '2') 'both freeze settings active'
  Need ((Psql "select count(*) from pg_stat_activity where usename in ('authenticator','supabase_auth_admin') and backend_start < '$freezeAt'") -eq '0') 'every API and Auth connection started after the freeze'
  Need ((Psql "select count(*) from pg_stat_activity where backend_xid is not null and pid <> pg_backend_pid()") -eq '0') 'no session holds a write transaction'
  Need ((Psql "select count(*) from public.storage_objects where status <> 'ready' and reservation_expires_at > now()") -eq '0') 'no open upload reservation (the only R2 write path)'
  $w = Probe-Worker; $p = Probe-Rest
  Need ($w.s -eq 503 -and $w.b -match 'write_freeze') "Worker refuses writes ($($w.s))"
  $frozenStatus = $w.s
  Need ($p.s -eq 405 -and $p.b -match '25006') "PostgREST refuses writes ($($p.s))"
  Need ((Psql "select current_setting('default_transaction_read_only')") -eq 'on') 'new direct DB sessions are read-only'
  $before = Read-FreezeSnapshot

  # ---------- backup ----------
  $inv = Rclone @('lsjson', '-R', '--files-only', '--hash', 'R2:classtime-dev') 'frozen'
  docker run --rm -e PGPASSWORD -e PGHOST -e PGPORT -e PGUSER -e PGDATABASE -e PGSSLMODE -v "${out}:/out" $PgImage pg_dump -Fc -f /out/database/postgres.dump
  if ($LASTEXITCODE) { throw 'pg_dump failed' }
  docker run --rm -v "${out}:/out" $PgImage sh -c 'pg_restore -l /out/database/postgres.dump > /out/database/archive-toc.txt'
  if ($LASTEXITCODE) { throw 'pg_restore -l failed' }
  docker run --rm -e PGPASSWORD -e PGHOST -e PGPORT -e PGUSER -e PGDATABASE -e PGSSLMODE -v "${out}:/out" $PgImage sh -c 'pg_dumpall --roles-only --no-role-passwords -f /out/database/roles-no-passwords.sql'
  if ($LASTEXITCODE) { throw 'roles dump failed' }
  Rclone @('copy', '--checksum', 'R2:classtime-dev', '/out/r2') 'copy' | Out-Null
  Rclone @('check', '--one-way', 'R2:classtime-dev', '/out/r2') 'check' | Out-Null
  $inv2 = Rclone @('lsjson', '-R', '--files-only', '--hash', 'R2:classtime-dev') 'after'
  [IO.File]::WriteAllText((Join-Path $out 'r2-inventory-before.json'), $inv)
  [IO.File]::WriteAllText((Join-Path $out 'r2-inventory-after.json'), $inv2)
  Need ($inv -ceq $inv2) 'R2 listing identical before and after'

  # ---------- evidence again, still frozen ----------
  $after = Read-FreezeSnapshot
  foreach ($schema in @($before.tuples.PSObject.Properties.Name) + @($after.tuples.PSObject.Properties.Name)) {
    Need ($null -ne $before.tuples.$schema -and $before.tuples.$schema -ceq $after.tuples.$schema) "stable counters for $schema"
  }
  $w = Probe-Worker; $p = Probe-Rest
  Need ($w.s -eq 503 -and $p.s -eq 405) 'freeze held for the whole backup'
  $result = 'BACKUP_TAKEN'
} finally {
  $dbCleared = $false; $workerRestored = $false
  if ($frozenDb) {
    try {
      Psql (Get-Content -Raw (Join-Path $Sql 'release.sql')) | Out-Null
      $dbCleared = (Psql "select to_regprocedure('public.classtime_write_freeze_guard()') is null and current_setting('default_transaction_read_only')='off' and not exists (select 1 from pg_db_role_setting s left join pg_roles r on r.oid=s.setrole, unnest(s.setconfig) c where (s.setrole=0 or r.rolname in ('postgres','authenticator','service_role','supabase_auth_admin')) and c ~ '^(default_transaction_read_only=on|pgrst.db_pre_request=public.classtime_write_freeze_guard)$')") -eq 't'
      Need $dbCleared 'database freeze settings removed'
    } catch { Say "RELEASE FAILED: database. Run again with -ReleaseOnly. $($_.Exception.Message)" }
  }
  if ($frozenWorker) {
    try {
      Wrangler @('versions', 'deploy', "$Original@100", '-y', '--message', 'release backup write freeze') | Out-Null
      $workerRestored = (Wrangler @('deployments','status')) -match [regex]::Escape($Original)
      Need $workerRestored 'version 19 redeployed'
    }
    catch { Say "RELEASE FAILED: Worker. Run: npx wrangler versions deploy $Original@100 -y (in $FreezeSource) or roll back to version 19 in the dashboard." }
  }
  foreach ($n in 'PGPASSWORD', 'RCLONE_CONFIG_R2_ACCESS_KEY_ID', 'RCLONE_CONFIG_R2_SECRET_ACCESS_KEY') { Remove-Item "Env:$n" -ErrorAction SilentlyContinue }
  if ($frozenDb -or $frozenWorker) {
    Start-Sleep -Seconds 10
    $w = Probe-Worker; $p = Probe-Rest
    Say "after release: worker $($w.s) (expect 401), rest $($p.s) (expect not 405)"
    Need ($dbCleared -and $workerRestored -and $w.s -eq 401 -and $p.s -eq 401) 'release verified'
  }
  if ($out -and (Test-Path $out) -and $result -eq 'BACKUP_TAKEN') {
    $summary = [ordered]@{ criteriaVersion = 2; backupId = $approval.backupId; CreatedUtc = (Get-Date).ToUniversalTime().ToString('o'); Project = $Ref; FreezeAt = $freezeAt; WorkerFrozenVersion = $id
      WorkerRestoredVersion = $Original; FreezeSourceCommit = $FreezeCommit; R2Objects = ($inv | ConvertFrom-Json).Count; R2Bytes = (($inv | ConvertFrom-Json) | Measure-Object Size -Sum).Sum; R2ListingStable = $true
      R2DownloadCheck = 'PASS'; WriteFreezeVerified = $false; Evidence = $Log
      FreezeRecords = [ordered]@{
        criteriaVersion = 2; backupId = $approval.backupId
        approval = @{scope='write-freeze'; backupId=$approval.backupId; approvedBy=$approval.approvedBy; approvedAt=$approval.approvedAt}
        worker = @{versionId=$id; writeFreezeVar='true'; probeStatus=$frozenStatus}
        drain = @{waitedSeconds=$waited}; before=$before; after=$after
        released = @{workerVersionId=$Original; roleSettingsCleared=$dbCleared; probeStatus=$w.s}
        listing = @{before=($inv | ConvertFrom-Json).Count; after=($inv2 | ConvertFrom-Json).Count; identical=($inv -ceq $inv2)}
      } }
    [IO.File]::WriteAllText((Join-Path $out 'summary.json'), ($summary | ConvertTo-Json -Depth 8))
    $base = (Resolve-Path $out).Path.TrimEnd('\') + '\'
    Get-ChildItem $out -Recurse -File | Where-Object { $_.Name -notin 'sha256-manifest.json', 'summary.json' } |
      ForEach-Object { [ordered]@{ Path = $_.FullName.Substring($base.Length).Replace('\', '/'); SHA256 = (Get-FileHash $_.FullName -Algorithm SHA256).Hash; Bytes = $_.Length } } |
      ConvertTo-Json -Depth 3 | Set-Content -Encoding utf8 (Join-Path $out 'sha256-manifest.json')
    Say "backup folder: $out"
  }
  Say "result: $result"
}
) "valid counter for $schema"
  }
  return $snap
}

if ($PreflightOnly -and $ReleaseOnly) { throw 'Choose only one mode' }
if (!$ReleaseOnly) {
  # No credentials, network calls or output directories until the exact source is eligible.
  $issues = @()
  if (!$ApprovalFile) { $issues += 'Missing explicit write-freeze approval record' }
  else {
    $jsonArgs = @{}
    if ((Get-Command ConvertFrom-Json).Parameters.ContainsKey('DateKind')) { $jsonArgs.DateKind = 'String' }
    $approval = Get-Content -LiteralPath $ApprovalFile -Raw -Encoding UTF8 | ConvertFrom-Json @jsonArgs
    if ($approval.backupId -isnot [string] -or $approval.backupId -notmatch '^CT-[0-9]{8}T[0-9]{9}Z$' -or $approval.scope -isnot [string] -or $approval.scope -cne 'write-freeze' -or $approval.approvedBy -isnot [string] -or
        [string]::IsNullOrWhiteSpace($approval.approvedBy) -or $approval.approvedBy.Length -gt 80 -or
        $approval.approvedAt -isnot [string] -or $approval.approvedAt -notmatch '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$' -or
        [DateTimeOffset]::Parse($approval.approvedAt) -gt [DateTimeOffset]::UtcNow) {
      throw 'Invalid write-freeze approval record'
    }
  }
  # The hosted postgres dump connection can still write in an explicit transaction.
  # A report from another window must never unlock this connection.
  $issues += 'databaseWritesBlocked: explicit READ WRITE allowed on the current backup connection'
  $issues += 'cronSkipped: v2 needs whole-window execution logs even for fetch-only v19'
  if ($issues.Count) { throw ("STOP before credentials or remote changes: " + ($issues -join '; ')) }
  if ($PreflightOnly) { return }
  $snapshotSql = (node (Join-Path $Sql '../backup-write-freeze.cjs') sql) -join "`n"
  if ($LASTEXITCODE -or !$snapshotSql) { throw 'Snapshot SQL unavailable' }
}
if ([string]::IsNullOrWhiteSpace($DbHost)) { throw 'DbHost required' }
$env:PGHOST = $DbHost; $env:PGPORT = "$DbPort"; $env:PGUSER = $DbUser; $env:PGDATABASE = 'postgres'; $env:PGSSLMODE = 'require'
$env:PGPASSWORD = Read-Secret 'Supabase database password (hidden)'
$frozenWorker = $false; $frozenDb = $false; $out = $null; $result = 'STOPPED'
try {
  Need ((Psql 'select current_user') -eq 'postgres') 'connected as postgres'
  if ($ReleaseOnly) { $frozenWorker = $true; $frozenDb = $true; $result = 'RELEASE_ONLY'; return }

  # ---------- preflight: nothing changes here ----------
  Need ($RcloneImage -match '^rclone/rclone@sha256:[0-9a-f]{64}$') 'rclone image pinned by digest'
  Need ($OutRoot -match '^[A-Za-z]:\\$' -and $OutRoot -notmatch '^[CDRX]:') 'use a fresh dedicated backup volume'
  $drive = $OutRoot.Substring(0, 1).ToUpper()
  Need ($drive -ne 'X' -and (Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${drive}:'") ) 'output drive exists and is not the original backup X:'
  Need ((Get-PSDrive $drive).Free -gt 2GB) 'output drive has more than 2 GB free'
  $out = Join-Path $OutRoot ('CT-' + (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssfffZ'))
  Need (-not (Test-Path $out)) 'new backup folder does not exist yet'
  Need ((git -C $FreezeSource rev-parse --short=8 HEAD) -eq $FreezeCommit -and -not (git -C $FreezeSource status --porcelain -- src wrangler.jsonc)) 'freeze source is the reviewed commit, unmodified'
  Need ((Wrangler @('deployments', 'status')) -match [regex]::Escape($Original)) 'version 19 is the active deployment'
  Need ((Psql "select count(*) from pg_db_role_setting s left join pg_roles r on r.oid = s.setrole where (s.setrole = 0 or r.rolname = 'authenticator') and array_to_string(s.setconfig, ',') ~ 'default_transaction_read_only|db_pre_request'") -eq '0') 'no freeze settings before start'
  Need ((Psql "begin; alter role authenticator set pgrst.db_pre_request = 'public.classtime_write_freeze_guard'; alter database postgres set default_transaction_read_only = on; rollback; select 'permitted'") -eq 'permitted') 'postgres may set both freeze settings (rolled back)'
  $w = Probe-Worker; $p = Probe-Rest
  Need ($w.s -ne 503 -and $p.s -ne 405) "service open before freeze (worker $($w.s), rest $($p.s))"
  $env:RCLONE_CONFIG_R2_TYPE = 's3'; $env:RCLONE_CONFIG_R2_PROVIDER = 'Cloudflare'
  $env:RCLONE_CONFIG_R2_ENDPOINT = "https://$Account.r2.cloudflarestorage.com"
  $env:RCLONE_CONFIG_R2_ACCESS_KEY_ID = Read-Secret 'R2 read-only access key ID (hidden)'
  $env:RCLONE_CONFIG_R2_SECRET_ACCESS_KEY = Read-Secret 'R2 read-only secret access key (hidden)'
  New-Item -ItemType Directory -Path $out | Out-Null
  New-Item -ItemType Directory (Join-Path $out 'database'), (Join-Path $out 'r2') | Out-Null
  $rc = @('run', '--rm', '-e', 'RCLONE_CONFIG_R2_TYPE', '-e', 'RCLONE_CONFIG_R2_PROVIDER', '-e', 'RCLONE_CONFIG_R2_ENDPOINT', '-e', 'RCLONE_CONFIG_R2_ACCESS_KEY_ID', '-e', 'RCLONE_CONFIG_R2_SECRET_ACCESS_KEY', '-v', "${out}:/out", $RcloneImage)
  function Rclone([string[]]$a, $logName) { $o = & docker @rc @a --log-file "/out/rclone-$logName.log" --log-level INFO; if ($LASTEXITCODE) { throw "rclone $logName failed" }; ($o -join "`n") }
  $inv = Rclone @('lsjson', '-R', '--files-only', '--hash', 'R2:classtime-dev') 'before'
  Need (($inv | ConvertFrom-Json).Count -gt 0) 'R2 readable with the read-only key'

  # ---------- freeze ----------
  $id = [regex]::Match((Wrangler @('versions', 'upload', '--var', 'WRITE_FREEZE:true', '--var', 'ACCOUNT_WEB_URL:https://account-dev.class-time.app', '--var', 'EMAIL_DAILY_BUDGET_LIMIT:85', '--var', 'EMAIL_FROM_NOTICE:ClassTime <notice@notify.class-time.app>', '--var', 'EMAIL_REPLY_TO:support@class-time.app', '--var', "SUPABASE_PUBLISHABLE_KEY:$Publishable", '--message', 'backup write freeze')), '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}').Value
  Need ($id) "frozen version uploaded ($id)"
  # The uploaded version must carry exactly version 19's bindings (secrets inherited) plus WRITE_FREEZE.
  $names = { param($v) ((Wrangler @('versions', 'view', $v, '--json')) | ConvertFrom-Json).resources.bindings.name | Sort-Object }
  $want = @(& $names $Original) + 'WRITE_FREEZE' | Sort-Object
  Need ((Compare-Object $want (& $names $id)) -eq $null) 'frozen version bindings = version 19 + WRITE_FREEZE'
  $frozenWorker = $true
  Wrangler @('versions', 'deploy', "$id@100", '-y', '--message', 'backup write freeze') | Out-Null
  $frozenDb = $true
  $at = Psql (Get-Content -Raw (Join-Path $Sql 'freeze.sql'))
  $freezeAt = Psql "select now()"
  Say "freeze applied at $freezeAt (recycled $(($at -split "`n")[-1]))"
  $timer = [Diagnostics.Stopwatch]::StartNew()
  Start-Sleep -Seconds 300
  $waited = [math]::Floor($timer.Elapsed.TotalSeconds)
  Need ($waited -ge 300) 'drain waited at least 300 seconds'
  Need ((Psql "select count(*) from pg_db_role_setting s left join pg_roles r on r.oid = s.setrole where (s.setrole = 0 and array_to_string(s.setconfig, ',') ~ 'default_transaction_read_only=on') or (r.rolname = 'authenticator' and array_to_string(s.setconfig, ',') ~ 'db_pre_request=public.classtime_write_freeze_guard')") -eq '2') 'both freeze settings active'
  Need ((Psql "select count(*) from pg_stat_activity where usename in ('authenticator','supabase_auth_admin') and backend_start < '$freezeAt'") -eq '0') 'every API and Auth connection started after the freeze'
  Need ((Psql "select count(*) from pg_stat_activity where backend_xid is not null and pid <> pg_backend_pid()") -eq '0') 'no session holds a write transaction'
  Need ((Psql "select count(*) from public.storage_objects where status <> 'ready' and reservation_expires_at > now()") -eq '0') 'no open upload reservation (the only R2 write path)'
  $w = Probe-Worker; $p = Probe-Rest
  Need ($w.s -eq 503 -and $w.b -match 'write_freeze') "Worker refuses writes ($($w.s))"
  $frozenStatus = $w.s
  Need ($p.s -eq 405 -and $p.b -match '25006') "PostgREST refuses writes ($($p.s))"
  Need ((Psql "select current_setting('default_transaction_read_only')") -eq 'on') 'new direct DB sessions are read-only'
  $before = Read-FreezeSnapshot

  # ---------- backup ----------
  $inv = Rclone @('lsjson', '-R', '--files-only', '--hash', 'R2:classtime-dev') 'frozen'
  docker run --rm -e PGPASSWORD -e PGHOST -e PGPORT -e PGUSER -e PGDATABASE -e PGSSLMODE -v "${out}:/out" $PgImage pg_dump -Fc -f /out/database/postgres.dump
  if ($LASTEXITCODE) { throw 'pg_dump failed' }
  docker run --rm -v "${out}:/out" $PgImage sh -c 'pg_restore -l /out/database/postgres.dump > /out/database/archive-toc.txt'
  if ($LASTEXITCODE) { throw 'pg_restore -l failed' }
  docker run --rm -e PGPASSWORD -e PGHOST -e PGPORT -e PGUSER -e PGDATABASE -e PGSSLMODE -v "${out}:/out" $PgImage sh -c 'pg_dumpall --roles-only --no-role-passwords -f /out/database/roles-no-passwords.sql'
  if ($LASTEXITCODE) { throw 'roles dump failed' }
  Rclone @('copy', '--checksum', 'R2:classtime-dev', '/out/r2') 'copy' | Out-Null
  Rclone @('check', '--one-way', 'R2:classtime-dev', '/out/r2') 'check' | Out-Null
  $inv2 = Rclone @('lsjson', '-R', '--files-only', '--hash', 'R2:classtime-dev') 'after'
  [IO.File]::WriteAllText((Join-Path $out 'r2-inventory-before.json'), $inv)
  [IO.File]::WriteAllText((Join-Path $out 'r2-inventory-after.json'), $inv2)
  Need ($inv -ceq $inv2) 'R2 listing identical before and after'

  # ---------- evidence again, still frozen ----------
  $after = Read-FreezeSnapshot
  foreach ($schema in @($before.tuples.PSObject.Properties.Name) + @($after.tuples.PSObject.Properties.Name)) {
    Need ($null -ne $before.tuples.$schema -and $before.tuples.$schema -ceq $after.tuples.$schema) "stable counters for $schema"
  }
  $w = Probe-Worker; $p = Probe-Rest
  Need ($w.s -eq 503 -and $p.s -eq 405) 'freeze held for the whole backup'
  $result = 'BACKUP_TAKEN'
} finally {
  $dbCleared = $false; $workerRestored = $false
  if ($frozenDb) {
    try {
      Psql (Get-Content -Raw (Join-Path $Sql 'release.sql')) | Out-Null
      $dbCleared = (Psql "select to_regprocedure('public.classtime_write_freeze_guard()') is null and current_setting('default_transaction_read_only')='off' and not exists (select 1 from pg_db_role_setting s left join pg_roles r on r.oid=s.setrole, unnest(s.setconfig) c where (s.setrole=0 or r.rolname in ('postgres','authenticator','service_role','supabase_auth_admin')) and c ~ '^(default_transaction_read_only=on|pgrst.db_pre_request=public.classtime_write_freeze_guard)$')") -eq 't'
      Need $dbCleared 'database freeze settings removed'
    } catch { Say "RELEASE FAILED: database. Run again with -ReleaseOnly. $($_.Exception.Message)" }
  }
  if ($frozenWorker) {
    try {
      Wrangler @('versions', 'deploy', "$Original@100", '-y', '--message', 'release backup write freeze') | Out-Null
      $workerRestored = (Wrangler @('deployments','status')) -match [regex]::Escape($Original)
      Need $workerRestored 'version 19 redeployed'
    }
    catch { Say "RELEASE FAILED: Worker. Run: npx wrangler versions deploy $Original@100 -y (in $FreezeSource) or roll back to version 19 in the dashboard." }
  }
  foreach ($n in 'PGPASSWORD', 'RCLONE_CONFIG_R2_ACCESS_KEY_ID', 'RCLONE_CONFIG_R2_SECRET_ACCESS_KEY') { Remove-Item "Env:$n" -ErrorAction SilentlyContinue }
  if ($frozenDb -or $frozenWorker) {
    Start-Sleep -Seconds 10
    $w = Probe-Worker; $p = Probe-Rest
    Say "after release: worker $($w.s) (expect 401), rest $($p.s) (expect not 405)"
    Need ($dbCleared -and $workerRestored -and $w.s -eq 401 -and $p.s -eq 401) 'release verified'
  }
  if ($out -and (Test-Path $out) -and $result -eq 'BACKUP_TAKEN') {
    $summary = [ordered]@{ CreatedUtc = (Get-Date).ToUniversalTime().ToString('o'); Project = $Ref; FreezeAt = $freezeAt; WorkerFrozenVersion = $id
      WorkerRestoredVersion = $Original; FreezeSourceCommit = $FreezeCommit; R2Objects = ($inv | ConvertFrom-Json).Count; R2Bytes = (($inv | ConvertFrom-Json) | Measure-Object Size -Sum).Sum; R2ListingStable = $true
      R2DownloadCheck = 'PASS'; WriteFreezeVerified = $false; Evidence = $Log
      FreezeRecords = [ordered]@{
        approval = @{scope='write-freeze'; approvedBy=$approval.approvedBy; approvedAt=$approval.approvedAt}
        worker = @{versionId=$id; writeFreezeVar='true'; probeStatus=$frozenStatus}
        drain = @{waitedSeconds=$waited}; before=$before; after=$after
        released = @{workerVersionId=$Original; roleSettingsCleared=$dbCleared; probeStatus=$w.s}
        listing = @{before=($inv | ConvertFrom-Json).Count; after=($inv2 | ConvertFrom-Json).Count; identical=($inv -ceq $inv2)}
      } }
    [IO.File]::WriteAllText((Join-Path $out 'summary.json'), ($summary | ConvertTo-Json -Depth 8))
    $base = (Resolve-Path $out).Path.TrimEnd('\') + '\'
    Get-ChildItem $out -Recurse -File | Where-Object { $_.Name -notin 'sha256-manifest.json', 'summary.json' } |
      ForEach-Object { [ordered]@{ Path = $_.FullName.Substring($base.Length).Replace('\', '/'); SHA256 = (Get-FileHash $_.FullName -Algorithm SHA256).Hash; Bytes = $_.Length } } |
      ConvertTo-Json -Depth 3 | Set-Content -Encoding utf8 (Join-Path $out 'sha256-manifest.json')
    Say "backup folder: $out"
  }
  Say "result: $result"
}
 -or $approval.scope -isnot [string] -or $approval.scope -cne 'write-freeze' -or $approval.approvedBy -isnot [string] -or
        [string]::IsNullOrWhiteSpace($approval.approvedBy) -or $approval.approvedBy.Length -gt 80 -or
        $approval.approvedAt -isnot [string] -or $approval.approvedAt -notmatch '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$' -or
        [DateTimeOffset]::Parse($approval.approvedAt) -gt [DateTimeOffset]::UtcNow) {
      throw 'Invalid write-freeze approval record'
    }
  }
  # The hosted postgres dump connection can still write in an explicit transaction.
  # A report from another window must never unlock this connection.
  $issues += 'databaseWritesBlocked: explicit READ WRITE allowed on the current backup connection'
  $issues += 'cronSkipped: v2 needs whole-window execution logs even for fetch-only v19'
  if ($issues.Count) { throw ("STOP before credentials or remote changes: " + ($issues -join '; ')) }
  if ($PreflightOnly) { return }
  $snapshotSql = (node (Join-Path $Sql '../backup-write-freeze.cjs') sql) -join "`n"
  if ($LASTEXITCODE -or !$snapshotSql) { throw 'Snapshot SQL unavailable' }
}
if ([string]::IsNullOrWhiteSpace($DbHost)) { throw 'DbHost required' }
$env:PGHOST = $DbHost; $env:PGPORT = "$DbPort"; $env:PGUSER = $DbUser; $env:PGDATABASE = 'postgres'; $env:PGSSLMODE = 'require'
$env:PGPASSWORD = Read-Secret 'Supabase database password (hidden)'
$frozenWorker = $false; $frozenDb = $false; $out = $null; $result = 'STOPPED'
try {
  Need ((Psql 'select current_user') -eq 'postgres') 'connected as postgres'
  if ($ReleaseOnly) { $frozenWorker = $true; $frozenDb = $true; $result = 'RELEASE_ONLY'; return }

  # ---------- preflight: nothing changes here ----------
  Need ($RcloneImage -match '^rclone/rclone@sha256:[0-9a-f]{64}$') 'rclone image pinned by digest'
  Need ($OutRoot -match '^[A-Za-z]:\\$' -and $OutRoot -notmatch '^[CDRX]:') 'use a fresh dedicated backup volume'
  $drive = $OutRoot.Substring(0, 1).ToUpper()
  Need ($drive -ne 'X' -and (Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${drive}:'") ) 'output drive exists and is not the original backup X:'
  Need ((Get-PSDrive $drive).Free -gt 2GB) 'output drive has more than 2 GB free'
  $out = Join-Path $OutRoot ('CT-' + (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssfffZ'))
  Need (-not (Test-Path $out)) 'new backup folder does not exist yet'
  Need ((git -C $FreezeSource rev-parse --short=8 HEAD) -eq $FreezeCommit -and -not (git -C $FreezeSource status --porcelain -- src wrangler.jsonc)) 'freeze source is the reviewed commit, unmodified'
  Need ((Wrangler @('deployments', 'status')) -match [regex]::Escape($Original)) 'version 19 is the active deployment'
  Need ((Psql "select count(*) from pg_db_role_setting s left join pg_roles r on r.oid = s.setrole where (s.setrole = 0 or r.rolname = 'authenticator') and array_to_string(s.setconfig, ',') ~ 'default_transaction_read_only|db_pre_request'") -eq '0') 'no freeze settings before start'
  Need ((Psql "begin; alter role authenticator set pgrst.db_pre_request = 'public.classtime_write_freeze_guard'; alter database postgres set default_transaction_read_only = on; rollback; select 'permitted'") -eq 'permitted') 'postgres may set both freeze settings (rolled back)'
  $w = Probe-Worker; $p = Probe-Rest
  Need ($w.s -ne 503 -and $p.s -ne 405) "service open before freeze (worker $($w.s), rest $($p.s))"
  $env:RCLONE_CONFIG_R2_TYPE = 's3'; $env:RCLONE_CONFIG_R2_PROVIDER = 'Cloudflare'
  $env:RCLONE_CONFIG_R2_ENDPOINT = "https://$Account.r2.cloudflarestorage.com"
  $env:RCLONE_CONFIG_R2_ACCESS_KEY_ID = Read-Secret 'R2 read-only access key ID (hidden)'
  $env:RCLONE_CONFIG_R2_SECRET_ACCESS_KEY = Read-Secret 'R2 read-only secret access key (hidden)'
  New-Item -ItemType Directory -Path $out | Out-Null
  New-Item -ItemType Directory (Join-Path $out 'database'), (Join-Path $out 'r2') | Out-Null
  $rc = @('run', '--rm', '-e', 'RCLONE_CONFIG_R2_TYPE', '-e', 'RCLONE_CONFIG_R2_PROVIDER', '-e', 'RCLONE_CONFIG_R2_ENDPOINT', '-e', 'RCLONE_CONFIG_R2_ACCESS_KEY_ID', '-e', 'RCLONE_CONFIG_R2_SECRET_ACCESS_KEY', '-v', "${out}:/out", $RcloneImage)
  function Rclone([string[]]$a, $logName) { $o = & docker @rc @a --log-file "/out/rclone-$logName.log" --log-level INFO; if ($LASTEXITCODE) { throw "rclone $logName failed" }; ($o -join "`n") }
  $inv = Rclone @('lsjson', '-R', '--files-only', '--hash', 'R2:classtime-dev') 'before'
  Need (($inv | ConvertFrom-Json).Count -gt 0) 'R2 readable with the read-only key'

  # ---------- freeze ----------
  $id = [regex]::Match((Wrangler @('versions', 'upload', '--var', 'WRITE_FREEZE:true', '--var', 'ACCOUNT_WEB_URL:https://account-dev.class-time.app', '--var', 'EMAIL_DAILY_BUDGET_LIMIT:85', '--var', 'EMAIL_FROM_NOTICE:ClassTime <notice@notify.class-time.app>', '--var', 'EMAIL_REPLY_TO:support@class-time.app', '--var', "SUPABASE_PUBLISHABLE_KEY:$Publishable", '--message', 'backup write freeze')), '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}').Value
  Need ($id) "frozen version uploaded ($id)"
  # The uploaded version must carry exactly version 19's bindings (secrets inherited) plus WRITE_FREEZE.
  $names = { param($v) ((Wrangler @('versions', 'view', $v, '--json')) | ConvertFrom-Json).resources.bindings.name | Sort-Object }
  $want = @(& $names $Original) + 'WRITE_FREEZE' | Sort-Object
  Need ((Compare-Object $want (& $names $id)) -eq $null) 'frozen version bindings = version 19 + WRITE_FREEZE'
  $frozenWorker = $true
  Wrangler @('versions', 'deploy', "$id@100", '-y', '--message', 'backup write freeze') | Out-Null
  $frozenDb = $true
  $at = Psql (Get-Content -Raw (Join-Path $Sql 'freeze.sql'))
  $freezeAt = Psql "select now()"
  Say "freeze applied at $freezeAt (recycled $(($at -split "`n")[-1]))"
  $timer = [Diagnostics.Stopwatch]::StartNew()
  Start-Sleep -Seconds 300
  $waited = [math]::Floor($timer.Elapsed.TotalSeconds)
  Need ($waited -ge 300) 'drain waited at least 300 seconds'
  Need ((Psql "select count(*) from pg_db_role_setting s left join pg_roles r on r.oid = s.setrole where (s.setrole = 0 and array_to_string(s.setconfig, ',') ~ 'default_transaction_read_only=on') or (r.rolname = 'authenticator' and array_to_string(s.setconfig, ',') ~ 'db_pre_request=public.classtime_write_freeze_guard')") -eq '2') 'both freeze settings active'
  Need ((Psql "select count(*) from pg_stat_activity where usename in ('authenticator','supabase_auth_admin') and backend_start < '$freezeAt'") -eq '0') 'every API and Auth connection started after the freeze'
  Need ((Psql "select count(*) from pg_stat_activity where backend_xid is not null and pid <> pg_backend_pid()") -eq '0') 'no session holds a write transaction'
  Need ((Psql "select count(*) from public.storage_objects where status <> 'ready' and reservation_expires_at > now()") -eq '0') 'no open upload reservation (the only R2 write path)'
  $w = Probe-Worker; $p = Probe-Rest
  Need ($w.s -eq 503 -and $w.b -match 'write_freeze') "Worker refuses writes ($($w.s))"
  $frozenStatus = $w.s
  Need ($p.s -eq 405 -and $p.b -match '25006') "PostgREST refuses writes ($($p.s))"
  Need ((Psql "select current_setting('default_transaction_read_only')") -eq 'on') 'new direct DB sessions are read-only'
  $before = Read-FreezeSnapshot

  # ---------- backup ----------
  $inv = Rclone @('lsjson', '-R', '--files-only', '--hash', 'R2:classtime-dev') 'frozen'
  docker run --rm -e PGPASSWORD -e PGHOST -e PGPORT -e PGUSER -e PGDATABASE -e PGSSLMODE -v "${out}:/out" $PgImage pg_dump -Fc -f /out/database/postgres.dump
  if ($LASTEXITCODE) { throw 'pg_dump failed' }
  docker run --rm -v "${out}:/out" $PgImage sh -c 'pg_restore -l /out/database/postgres.dump > /out/database/archive-toc.txt'
  if ($LASTEXITCODE) { throw 'pg_restore -l failed' }
  docker run --rm -e PGPASSWORD -e PGHOST -e PGPORT -e PGUSER -e PGDATABASE -e PGSSLMODE -v "${out}:/out" $PgImage sh -c 'pg_dumpall --roles-only --no-role-passwords -f /out/database/roles-no-passwords.sql'
  if ($LASTEXITCODE) { throw 'roles dump failed' }
  Rclone @('copy', '--checksum', 'R2:classtime-dev', '/out/r2') 'copy' | Out-Null
  Rclone @('check', '--one-way', 'R2:classtime-dev', '/out/r2') 'check' | Out-Null
  $inv2 = Rclone @('lsjson', '-R', '--files-only', '--hash', 'R2:classtime-dev') 'after'
  [IO.File]::WriteAllText((Join-Path $out 'r2-inventory-before.json'), $inv)
  [IO.File]::WriteAllText((Join-Path $out 'r2-inventory-after.json'), $inv2)
  Need ($inv -ceq $inv2) 'R2 listing identical before and after'

  # ---------- evidence again, still frozen ----------
  $after = Read-FreezeSnapshot
  foreach ($schema in @($before.tuples.PSObject.Properties.Name) + @($after.tuples.PSObject.Properties.Name)) {
    Need ($null -ne $before.tuples.$schema -and $before.tuples.$schema -ceq $after.tuples.$schema) "stable counters for $schema"
  }
  $w = Probe-Worker; $p = Probe-Rest
  Need ($w.s -eq 503 -and $p.s -eq 405) 'freeze held for the whole backup'
  $result = 'BACKUP_TAKEN'
} finally {
  $dbCleared = $false; $workerRestored = $false
  if ($frozenDb) {
    try {
      Psql (Get-Content -Raw (Join-Path $Sql 'release.sql')) | Out-Null
      $dbCleared = (Psql "select to_regprocedure('public.classtime_write_freeze_guard()') is null and current_setting('default_transaction_read_only')='off' and not exists (select 1 from pg_db_role_setting s left join pg_roles r on r.oid=s.setrole, unnest(s.setconfig) c where (s.setrole=0 or r.rolname in ('postgres','authenticator','service_role','supabase_auth_admin')) and c ~ '^(default_transaction_read_only=on|pgrst.db_pre_request=public.classtime_write_freeze_guard)$')") -eq 't'
      Need $dbCleared 'database freeze settings removed'
    } catch { Say "RELEASE FAILED: database. Run again with -ReleaseOnly. $($_.Exception.Message)" }
  }
  if ($frozenWorker) {
    try {
      Wrangler @('versions', 'deploy', "$Original@100", '-y', '--message', 'release backup write freeze') | Out-Null
      $workerRestored = (Wrangler @('deployments','status')) -match [regex]::Escape($Original)
      Need $workerRestored 'version 19 redeployed'
    }
    catch { Say "RELEASE FAILED: Worker. Run: npx wrangler versions deploy $Original@100 -y (in $FreezeSource) or roll back to version 19 in the dashboard." }
  }
  foreach ($n in 'PGPASSWORD', 'RCLONE_CONFIG_R2_ACCESS_KEY_ID', 'RCLONE_CONFIG_R2_SECRET_ACCESS_KEY') { Remove-Item "Env:$n" -ErrorAction SilentlyContinue }
  if ($frozenDb -or $frozenWorker) {
    Start-Sleep -Seconds 10
    $w = Probe-Worker; $p = Probe-Rest
    Say "after release: worker $($w.s) (expect 401), rest $($p.s) (expect not 405)"
    Need ($dbCleared -and $workerRestored -and $w.s -eq 401 -and $p.s -eq 401) 'release verified'
  }
  if ($out -and (Test-Path $out) -and $result -eq 'BACKUP_TAKEN') {
    $summary = [ordered]@{ CreatedUtc = (Get-Date).ToUniversalTime().ToString('o'); Project = $Ref; FreezeAt = $freezeAt; WorkerFrozenVersion = $id
      WorkerRestoredVersion = $Original; FreezeSourceCommit = $FreezeCommit; R2Objects = ($inv | ConvertFrom-Json).Count; R2Bytes = (($inv | ConvertFrom-Json) | Measure-Object Size -Sum).Sum; R2ListingStable = $true
      R2DownloadCheck = 'PASS'; WriteFreezeVerified = $false; Evidence = $Log
      FreezeRecords = [ordered]@{
        approval = @{scope='write-freeze'; approvedBy=$approval.approvedBy; approvedAt=$approval.approvedAt}
        worker = @{versionId=$id; writeFreezeVar='true'; probeStatus=$frozenStatus}
        drain = @{waitedSeconds=$waited}; before=$before; after=$after
        released = @{workerVersionId=$Original; roleSettingsCleared=$dbCleared; probeStatus=$w.s}
        listing = @{before=($inv | ConvertFrom-Json).Count; after=($inv2 | ConvertFrom-Json).Count; identical=($inv -ceq $inv2)}
      } }
    [IO.File]::WriteAllText((Join-Path $out 'summary.json'), ($summary | ConvertTo-Json -Depth 8))
    $base = (Resolve-Path $out).Path.TrimEnd('\') + '\'
    Get-ChildItem $out -Recurse -File | Where-Object { $_.Name -notin 'sha256-manifest.json', 'summary.json' } |
      ForEach-Object { [ordered]@{ Path = $_.FullName.Substring($base.Length).Replace('\', '/'); SHA256 = (Get-FileHash $_.FullName -Algorithm SHA256).Hash; Bytes = $_.Length } } |
      ConvertTo-Json -Depth 3 | Set-Content -Encoding utf8 (Join-Path $out 'sha256-manifest.json')
    Say "backup folder: $out"
  }
  Say "result: $result"
}
) "valid counter for $schema"
  }
  return $snap
}

if ($PreflightOnly -and $ReleaseOnly) { throw 'Choose only one mode' }
if (!$ReleaseOnly) {
  # No credentials, network calls or output directories until the exact source is eligible.
  $issues = @()
  if (!$ApprovalFile) { $issues += 'Missing explicit write-freeze approval record' }
  else {
    $jsonArgs = @{}
    if ((Get-Command ConvertFrom-Json).Parameters.ContainsKey('DateKind')) { $jsonArgs.DateKind = 'String' }
    $approval = Get-Content -LiteralPath $ApprovalFile -Raw -Encoding UTF8 | ConvertFrom-Json @jsonArgs
    if ($approval.backupId -isnot [string] -or $approval.backupId -notmatch '^CT-[0-9]{8}T[0-9]{9}Z$' -or $approval.scope -isnot [string] -or $approval.scope -cne 'write-freeze' -or $approval.approvedBy -isnot [string] -or
        [string]::IsNullOrWhiteSpace($approval.approvedBy) -or $approval.approvedBy.Length -gt 80 -or
        $approval.approvedAt -isnot [string] -or $approval.approvedAt -notmatch '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$' -or
        [DateTimeOffset]::Parse($approval.approvedAt) -gt [DateTimeOffset]::UtcNow) {
      throw 'Invalid write-freeze approval record'
    }
  }
  # The hosted postgres dump connection can still write in an explicit transaction.
  # A report from another window must never unlock this connection.
  $issues += 'databaseWritesBlocked: explicit READ WRITE allowed on the current backup connection'
  $issues += 'cronSkipped: v2 needs whole-window execution logs even for fetch-only v19'
  if ($issues.Count) { throw ("STOP before credentials or remote changes: " + ($issues -join '; ')) }
  if ($PreflightOnly) { return }
  $snapshotSql = (node (Join-Path $Sql '../backup-write-freeze.cjs') sql) -join "`n"
  if ($LASTEXITCODE -or !$snapshotSql) { throw 'Snapshot SQL unavailable' }
}
if ([string]::IsNullOrWhiteSpace($DbHost)) { throw 'DbHost required' }
$env:PGHOST = $DbHost; $env:PGPORT = "$DbPort"; $env:PGUSER = $DbUser; $env:PGDATABASE = 'postgres'; $env:PGSSLMODE = 'require'
$env:PGPASSWORD = Read-Secret 'Supabase database password (hidden)'
$frozenWorker = $false; $frozenDb = $false; $out = $null; $result = 'STOPPED'
try {
  Need ((Psql 'select current_user') -eq 'postgres') 'connected as postgres'
  if ($ReleaseOnly) { $frozenWorker = $true; $frozenDb = $true; $result = 'RELEASE_ONLY'; return }

  # ---------- preflight: nothing changes here ----------
  Need ($RcloneImage -match '^rclone/rclone@sha256:[0-9a-f]{64}$') 'rclone image pinned by digest'
  Need ($OutRoot -match '^[A-Za-z]:\\$' -and $OutRoot -notmatch '^[CDRX]:') 'use a fresh dedicated backup volume'
  $drive = $OutRoot.Substring(0, 1).ToUpper()
  Need ($drive -ne 'X' -and (Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${drive}:'") ) 'output drive exists and is not the original backup X:'
  Need ((Get-PSDrive $drive).Free -gt 2GB) 'output drive has more than 2 GB free'
  $out = Join-Path $OutRoot ('CT-' + (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssfffZ'))
  Need (-not (Test-Path $out)) 'new backup folder does not exist yet'
  Need ((git -C $FreezeSource rev-parse --short=8 HEAD) -eq $FreezeCommit -and -not (git -C $FreezeSource status --porcelain -- src wrangler.jsonc)) 'freeze source is the reviewed commit, unmodified'
  Need ((Wrangler @('deployments', 'status')) -match [regex]::Escape($Original)) 'version 19 is the active deployment'
  Need ((Psql "select count(*) from pg_db_role_setting s left join pg_roles r on r.oid = s.setrole where (s.setrole = 0 or r.rolname = 'authenticator') and array_to_string(s.setconfig, ',') ~ 'default_transaction_read_only|db_pre_request'") -eq '0') 'no freeze settings before start'
  Need ((Psql "begin; alter role authenticator set pgrst.db_pre_request = 'public.classtime_write_freeze_guard'; alter database postgres set default_transaction_read_only = on; rollback; select 'permitted'") -eq 'permitted') 'postgres may set both freeze settings (rolled back)'
  $w = Probe-Worker; $p = Probe-Rest
  Need ($w.s -ne 503 -and $p.s -ne 405) "service open before freeze (worker $($w.s), rest $($p.s))"
  $env:RCLONE_CONFIG_R2_TYPE = 's3'; $env:RCLONE_CONFIG_R2_PROVIDER = 'Cloudflare'
  $env:RCLONE_CONFIG_R2_ENDPOINT = "https://$Account.r2.cloudflarestorage.com"
  $env:RCLONE_CONFIG_R2_ACCESS_KEY_ID = Read-Secret 'R2 read-only access key ID (hidden)'
  $env:RCLONE_CONFIG_R2_SECRET_ACCESS_KEY = Read-Secret 'R2 read-only secret access key (hidden)'
  New-Item -ItemType Directory -Path $out | Out-Null
  New-Item -ItemType Directory (Join-Path $out 'database'), (Join-Path $out 'r2') | Out-Null
  $rc = @('run', '--rm', '-e', 'RCLONE_CONFIG_R2_TYPE', '-e', 'RCLONE_CONFIG_R2_PROVIDER', '-e', 'RCLONE_CONFIG_R2_ENDPOINT', '-e', 'RCLONE_CONFIG_R2_ACCESS_KEY_ID', '-e', 'RCLONE_CONFIG_R2_SECRET_ACCESS_KEY', '-v', "${out}:/out", $RcloneImage)
  function Rclone([string[]]$a, $logName) { $o = & docker @rc @a --log-file "/out/rclone-$logName.log" --log-level INFO; if ($LASTEXITCODE) { throw "rclone $logName failed" }; ($o -join "`n") }
  $inv = Rclone @('lsjson', '-R', '--files-only', '--hash', 'R2:classtime-dev') 'before'
  Need (($inv | ConvertFrom-Json).Count -gt 0) 'R2 readable with the read-only key'

  # ---------- freeze ----------
  $id = [regex]::Match((Wrangler @('versions', 'upload', '--var', 'WRITE_FREEZE:true', '--var', 'ACCOUNT_WEB_URL:https://account-dev.class-time.app', '--var', 'EMAIL_DAILY_BUDGET_LIMIT:85', '--var', 'EMAIL_FROM_NOTICE:ClassTime <notice@notify.class-time.app>', '--var', 'EMAIL_REPLY_TO:support@class-time.app', '--var', "SUPABASE_PUBLISHABLE_KEY:$Publishable", '--message', 'backup write freeze')), '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}').Value
  Need ($id) "frozen version uploaded ($id)"
  # The uploaded version must carry exactly version 19's bindings (secrets inherited) plus WRITE_FREEZE.
  $names = { param($v) ((Wrangler @('versions', 'view', $v, '--json')) | ConvertFrom-Json).resources.bindings.name | Sort-Object }
  $want = @(& $names $Original) + 'WRITE_FREEZE' | Sort-Object
  Need ((Compare-Object $want (& $names $id)) -eq $null) 'frozen version bindings = version 19 + WRITE_FREEZE'
  $frozenWorker = $true
  Wrangler @('versions', 'deploy', "$id@100", '-y', '--message', 'backup write freeze') | Out-Null
  $frozenDb = $true
  $at = Psql (Get-Content -Raw (Join-Path $Sql 'freeze.sql'))
  $freezeAt = Psql "select now()"
  Say "freeze applied at $freezeAt (recycled $(($at -split "`n")[-1]))"
  $timer = [Diagnostics.Stopwatch]::StartNew()
  Start-Sleep -Seconds 300
  $waited = [math]::Floor($timer.Elapsed.TotalSeconds)
  Need ($waited -ge 300) 'drain waited at least 300 seconds'
  Need ((Psql "select count(*) from pg_db_role_setting s left join pg_roles r on r.oid = s.setrole where (s.setrole = 0 and array_to_string(s.setconfig, ',') ~ 'default_transaction_read_only=on') or (r.rolname = 'authenticator' and array_to_string(s.setconfig, ',') ~ 'db_pre_request=public.classtime_write_freeze_guard')") -eq '2') 'both freeze settings active'
  Need ((Psql "select count(*) from pg_stat_activity where usename in ('authenticator','supabase_auth_admin') and backend_start < '$freezeAt'") -eq '0') 'every API and Auth connection started after the freeze'
  Need ((Psql "select count(*) from pg_stat_activity where backend_xid is not null and pid <> pg_backend_pid()") -eq '0') 'no session holds a write transaction'
  Need ((Psql "select count(*) from public.storage_objects where status <> 'ready' and reservation_expires_at > now()") -eq '0') 'no open upload reservation (the only R2 write path)'
  $w = Probe-Worker; $p = Probe-Rest
  Need ($w.s -eq 503 -and $w.b -match 'write_freeze') "Worker refuses writes ($($w.s))"
  $frozenStatus = $w.s
  Need ($p.s -eq 405 -and $p.b -match '25006') "PostgREST refuses writes ($($p.s))"
  Need ((Psql "select current_setting('default_transaction_read_only')") -eq 'on') 'new direct DB sessions are read-only'
  $before = Read-FreezeSnapshot

  # ---------- backup ----------
  $inv = Rclone @('lsjson', '-R', '--files-only', '--hash', 'R2:classtime-dev') 'frozen'
  docker run --rm -e PGPASSWORD -e PGHOST -e PGPORT -e PGUSER -e PGDATABASE -e PGSSLMODE -v "${out}:/out" $PgImage pg_dump -Fc -f /out/database/postgres.dump
  if ($LASTEXITCODE) { throw 'pg_dump failed' }
  docker run --rm -v "${out}:/out" $PgImage sh -c 'pg_restore -l /out/database/postgres.dump > /out/database/archive-toc.txt'
  if ($LASTEXITCODE) { throw 'pg_restore -l failed' }
  docker run --rm -e PGPASSWORD -e PGHOST -e PGPORT -e PGUSER -e PGDATABASE -e PGSSLMODE -v "${out}:/out" $PgImage sh -c 'pg_dumpall --roles-only --no-role-passwords -f /out/database/roles-no-passwords.sql'
  if ($LASTEXITCODE) { throw 'roles dump failed' }
  Rclone @('copy', '--checksum', 'R2:classtime-dev', '/out/r2') 'copy' | Out-Null
  Rclone @('check', '--one-way', 'R2:classtime-dev', '/out/r2') 'check' | Out-Null
  $inv2 = Rclone @('lsjson', '-R', '--files-only', '--hash', 'R2:classtime-dev') 'after'
  [IO.File]::WriteAllText((Join-Path $out 'r2-inventory-before.json'), $inv)
  [IO.File]::WriteAllText((Join-Path $out 'r2-inventory-after.json'), $inv2)
  Need ($inv -ceq $inv2) 'R2 listing identical before and after'

  # ---------- evidence again, still frozen ----------
  $after = Read-FreezeSnapshot
  foreach ($schema in @($before.tuples.PSObject.Properties.Name) + @($after.tuples.PSObject.Properties.Name)) {
    Need ($null -ne $before.tuples.$schema -and $before.tuples.$schema -ceq $after.tuples.$schema) "stable counters for $schema"
  }
  $w = Probe-Worker; $p = Probe-Rest
  Need ($w.s -eq 503 -and $p.s -eq 405) 'freeze held for the whole backup'
  $result = 'BACKUP_TAKEN'
} finally {
  $dbCleared = $false; $workerRestored = $false
  if ($frozenDb) {
    try {
      Psql (Get-Content -Raw (Join-Path $Sql 'release.sql')) | Out-Null
      $dbCleared = (Psql "select to_regprocedure('public.classtime_write_freeze_guard()') is null and current_setting('default_transaction_read_only')='off' and not exists (select 1 from pg_db_role_setting s left join pg_roles r on r.oid=s.setrole, unnest(s.setconfig) c where (s.setrole=0 or r.rolname in ('postgres','authenticator','service_role','supabase_auth_admin')) and c ~ '^(default_transaction_read_only=on|pgrst.db_pre_request=public.classtime_write_freeze_guard)$')") -eq 't'
      Need $dbCleared 'database freeze settings removed'
    } catch { Say "RELEASE FAILED: database. Run again with -ReleaseOnly. $($_.Exception.Message)" }
  }
  if ($frozenWorker) {
    try {
      Wrangler @('versions', 'deploy', "$Original@100", '-y', '--message', 'release backup write freeze') | Out-Null
      $workerRestored = (Wrangler @('deployments','status')) -match [regex]::Escape($Original)
      Need $workerRestored 'version 19 redeployed'
    }
    catch { Say "RELEASE FAILED: Worker. Run: npx wrangler versions deploy $Original@100 -y (in $FreezeSource) or roll back to version 19 in the dashboard." }
  }
  foreach ($n in 'PGPASSWORD', 'RCLONE_CONFIG_R2_ACCESS_KEY_ID', 'RCLONE_CONFIG_R2_SECRET_ACCESS_KEY') { Remove-Item "Env:$n" -ErrorAction SilentlyContinue }
  if ($frozenDb -or $frozenWorker) {
    Start-Sleep -Seconds 10
    $w = Probe-Worker; $p = Probe-Rest
    Say "after release: worker $($w.s) (expect 401), rest $($p.s) (expect not 405)"
    Need ($dbCleared -and $workerRestored -and $w.s -eq 401 -and $p.s -eq 401) 'release verified'
  }
  if ($out -and (Test-Path $out) -and $result -eq 'BACKUP_TAKEN') {
    $summary = [ordered]@{ CreatedUtc = (Get-Date).ToUniversalTime().ToString('o'); Project = $Ref; FreezeAt = $freezeAt; WorkerFrozenVersion = $id
      WorkerRestoredVersion = $Original; FreezeSourceCommit = $FreezeCommit; R2Objects = ($inv | ConvertFrom-Json).Count; R2Bytes = (($inv | ConvertFrom-Json) | Measure-Object Size -Sum).Sum; R2ListingStable = $true
      R2DownloadCheck = 'PASS'; WriteFreezeVerified = $false; Evidence = $Log
      FreezeRecords = [ordered]@{
        approval = @{scope='write-freeze'; approvedBy=$approval.approvedBy; approvedAt=$approval.approvedAt}
        worker = @{versionId=$id; writeFreezeVar='true'; probeStatus=$frozenStatus}
        drain = @{waitedSeconds=$waited}; before=$before; after=$after
        released = @{workerVersionId=$Original; roleSettingsCleared=$dbCleared; probeStatus=$w.s}
        listing = @{before=($inv | ConvertFrom-Json).Count; after=($inv2 | ConvertFrom-Json).Count; identical=($inv -ceq $inv2)}
      } }
    [IO.File]::WriteAllText((Join-Path $out 'summary.json'), ($summary | ConvertTo-Json -Depth 8))
    $base = (Resolve-Path $out).Path.TrimEnd('\') + '\'
    Get-ChildItem $out -Recurse -File | Where-Object { $_.Name -notin 'sha256-manifest.json', 'summary.json' } |
      ForEach-Object { [ordered]@{ Path = $_.FullName.Substring($base.Length).Replace('\', '/'); SHA256 = (Get-FileHash $_.FullName -Algorithm SHA256).Hash; Bytes = $_.Length } } |
      ConvertTo-Json -Depth 3 | Set-Content -Encoding utf8 (Join-Path $out 'sha256-manifest.json')
    Say "backup folder: $out"
  }
  Say "result: $result"
}
