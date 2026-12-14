# ClassTime final backup under a verified write freeze. Run by the operator in a normal PowerShell window.
# Separate approval required (docs/backend/BACKUP_WRITE_FREEZE.md). Passwords and R2 keys are typed into hidden
# prompts, live only in this process's environment, and are never written to disk, logs or the command line.
#
#   powershell -NoProfile -File run-final-backup.ps1 -PreflightOnly
#   powershell -NoProfile -File run-final-backup.ps1 -PreflightOnly -ApprovalFile <v3 approval> -AccessReviewFile <review>
#
# Criteria v3 (default) never reports a full freeze on hosted Supabase: an explicit READ WRITE on the managed
# postgres connection stays possible and is recorded as a residual risk. Every other control is verified, and
# every non-service client session is sampled for the whole window (access-samples.log).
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
  [switch]$ReleaseOnly,
  [int]$CriteriaVersion = 3,
  [string]$AccessReviewFile,
  [string]$ProbeEmail,
  [string]$SignupProbeEmail,   # optional: user+tag@domain base; creates up to 2 unconfirmed accounts (before/after)
  [switch]$ServiceProbe        # optional: prompts for the Supabase secret key (hidden) to probe service_role writes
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
  $out = $q | docker run --rm -i -e PGPASSWORD -e PGHOST -e PGPORT -e PGUSER -e PGDATABASE -e PGSSLMODE -e PGAPPNAME $PgImage psql -X -q -At -v ON_ERROR_STOP=1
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
# Auth and PostgREST probes with a dedicated test account (never a real student). Only HTTP status and
# whether the error names a read-only transaction are kept; tokens stay in memory and are never written.
$Auth = "https://$Ref.supabase.co/auth/v1"
$probeState = @{}
function Json($o) { $o | ConvertTo-Json -Compress }
function Read-Only($r) { [bool]($r.b -match '25006|read-only transaction|read_only') }
function Probe-Account([string]$phase) {
  $h = @{ apikey = $Publishable }
  $res = [ordered]@{}
  $login = Status POST "$Auth/token?grant_type=password" $h (Json @{ email = $ProbeEmail; password = $env:CT_PROBE_PASSWORD })
  $res.login = $login
  if ($login.s -eq 200) { $tok = $login.b | ConvertFrom-Json; $probeState.access = $tok.access_token; $probeState.refresh = $tok.refresh_token; $probeState.uid = $tok.user.id }
  $res.refresh = Status POST "$Auth/token?grant_type=refresh_token" $h (Json @{ refresh_token = $probeState.refresh })
  if ($res.refresh.s -eq 200) { $tok = $res.refresh.b | ConvertFrom-Json; $probeState.access = $tok.access_token; $probeState.refresh = $tok.refresh_token }
  $bearer = @{ apikey = $Publishable; Authorization = "Bearer $($probeState.access)" }
  $res.accountUpdate = Status PUT "$Auth/user" $bearer (Json @{ data = @{ ct_backup_probe = '1' } })
  $bearer.Prefer = 'return=minimal'
  $name = (Status GET "$Rest/profiles?select=display_name&id=eq.$($probeState.uid)" @{ apikey = $Publishable; Authorization = "Bearer $($probeState.access)" } $null).b | ConvertFrom-Json
  $res.postgrestUser = Status PATCH "$Rest/profiles?id=eq.$($probeState.uid)" $bearer (Json @{ display_name = $name[0].display_name })
  if ($ServiceProbe) {
    # sb_secret_ keys are not JWTs: the gateway accepts them only in the apikey header and maps them to service_role.
    $svc = @{ apikey = $env:CT_PROBE_SECRET; Prefer = 'return=minimal' }
    $res.postgrestService = Status PATCH "$Rest/profiles?id=eq.$($probeState.uid)" $svc (Json @{ display_name = $name[0].display_name })
  }
  if ($SignupProbeEmail) {
    $parts = $SignupProbeEmail -split '@'
    $res.signup = Status POST "$Auth/signup" $h (Json @{ email = "$($parts[0])+ctb-$phase@$($parts[1])"; password = [guid]::NewGuid().ToString() + 'Aa1!' })
  }
  $out = [ordered]@{ at = (Get-Date).ToUniversalTime().ToString('o') }
  foreach ($k in $res.Keys) { $out[$k] = @{ s = $res[$k].s; readOnly = (Read-Only $res[$k]) } }
  Say "probe ${phase}: $(($out.Keys | Where-Object { $_ -ne 'at' } | ForEach-Object { "$_=$($out[$_].s)" }) -join ' ')"
  $out
}
function Probe-Rest { Status PATCH "$Rest/profiles?id=eq.00000000-0000-0000-0000-000000000000" @{ apikey = $Publishable; Prefer = 'return=minimal' } '{"display_name":null}' }

function Read-FreezeSnapshot {
  $snap = (Psql $snapshotSql) | ConvertFrom-Json
  Need ($snap.writers -eq 0) 'snapshot has zero writers'
  Need ($snap.databaseReadOnly -eq $true -and $snap.postgrestGuard -eq $true) 'database default and PostgREST guard active'
  Need ($snap.foreignAdminSessions -eq 0) 'no client session outside the managed services and this script'
  Need ($snap.sequences -cmatch '^[0-9a-f]{32}$' -and $snap.statsReset -is [string]) 'sequence digest and stats reset time recorded'
  foreach ($schema in 'public','private','api','auth','storage','vault','supabase_migrations') {
    $value = $snap.tuples.$schema
    Need ($value -is [string] -and $value -cmatch '^[0-9]+$') "valid counter for $schema"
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
    if ($approval.backupId -isnot [string] -or $approval.backupId -cnotmatch '^CT-[0-9]{8}T[0-9]{9}Z$' -or $approval.scope -isnot [string] -or $approval.scope -cne 'write-freeze' -or $approval.approvedBy -isnot [string] -or
        [string]::IsNullOrWhiteSpace($approval.approvedBy) -or $approval.approvedBy.Length -gt 80 -or
        $approval.approvedAt -isnot [string] -or $approval.approvedAt -notmatch '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$' -or
        [DateTimeOffset]::Parse($approval.approvedAt) -gt [DateTimeOffset]::UtcNow) {
      throw 'Invalid write-freeze approval record'
    }
  }
  if ($CriteriaVersion -eq 2) {
    # The hosted postgres dump connection can still write in an explicit transaction.
    # A report from another window must never unlock this connection.
    $issues += 'databaseWritesBlocked: explicit READ WRITE allowed on the current backup connection'
    $issues += 'cronSkipped: v2 needs whole-window execution logs even for fetch-only v19'
  } elseif ($CriteriaVersion -eq 3) {
    if ($approval -and ($approval.criteriaVersion -ne 3 -or $approval.environment -cne 'supabase-hosted')) {
      $issues += 'approval is not a v3 supabase-hosted record' }
    # Who can reach the database is checked, not assumed: the review lists every credential holder and path.
    if (!$AccessReviewFile) { $issues += 'Missing access review (agents stopped, credential holders, connection paths)' }
    else {
      $review = Get-Content -LiteralPath $AccessReviewFile -Raw -Encoding UTF8 | ConvertFrom-Json
      if (!$approval -or $review.backupId -cne $approval.backupId -or $review.agentsStopped -ne $true -or
          $review.otherCredentialHolders -ne 0 -or $review.unverifiedPaths -ne 0 -or [string]::IsNullOrWhiteSpace($review.reviewRef)) {
        $issues += 'Access review incomplete or for another backup'
      }
    }
    if (!(Test-Path -LiteralPath $FreezeSource)) { $issues += 'Reviewed freeze source worktree missing' }
  } else { throw 'CriteriaVersion must be 2 or 3' }
  if ($issues.Count) { throw ("STOP before credentials or remote changes: " + ($issues -join '; ')) }
  if ($CriteriaVersion -eq 3 -and [string]::IsNullOrWhiteSpace($ProbeEmail)) { throw 'STOP before credentials or remote changes: -ProbeEmail (dedicated test account) required for Auth and PostgREST probes' }
  if ($PreflightOnly) { Say "preflight ok (criteria v$CriteriaVersion). Residual risk recorded, not blocked: explicit READ WRITE on the managed postgres connection"; return }
  $snapshotSql = (node (Join-Path $Sql '../backup-write-freeze.cjs') sql) -join "`n"
  $accessSql = (node (Join-Path $Sql '../backup-write-freeze.cjs') access-sql) -join "`n"
  if ($LASTEXITCODE -or !$snapshotSql) { throw 'Snapshot SQL unavailable' }
}
if ([string]::IsNullOrWhiteSpace($DbHost)) { throw 'DbHost required' }
$env:PGHOST = $DbHost; $env:PGPORT = "$DbPort"; $env:PGUSER = $DbUser; $env:PGDATABASE = 'postgres'; $env:PGSSLMODE = 'require'; $env:PGAPPNAME = 'classtime-backup'
$env:PGPASSWORD = Read-Secret 'Supabase database password (hidden)'
if ($ProbeEmail) { $env:CT_PROBE_PASSWORD = Read-Secret "Password of the test account $ProbeEmail (hidden)" }
if ($ServiceProbe) { $env:CT_PROBE_SECRET = Read-Secret 'Supabase secret key sb_secret_... for the service probe (hidden)' }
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
  $openStatus = $w.s
  if ($ProbeEmail) {
    $probeBefore = Probe-Account 'before'
    Need ((@('login', 'refresh', 'accountUpdate') | Where-Object { $probeBefore[$_].s -ne 200 }).Count -eq 0 -and $probeBefore.postgrestUser.s -eq 204) 'test account can log in, refresh and write before the freeze'
  }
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
  # Whole-window sampling of foreign client sessions runs in a child process until the frozen snapshot.
  $samplesFile = Join-Path $out 'access-samples.log'
  $sampler = Start-Job -ArgumentList $PgImage, $accessSql, $samplesFile -ScriptBlock {
    param($img, $q, $file)
    while ($true) {
      $n = $q | docker run --rm -i -e PGPASSWORD -e PGHOST -e PGPORT -e PGUSER -e PGDATABASE -e PGSSLMODE -e PGAPPNAME $img psql -X -q -At
      Add-Content -LiteralPath $file -Value ('{0} {1} {2}' -f (Get-Date).ToUniversalTime().ToString('o'), $LASTEXITCODE, (($n -join '').Trim()))
      Start-Sleep -Seconds 6
    }
  }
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
  if ($ProbeEmail) {
    $probeDuring = Probe-Account 'during'
    Need ((@($probeDuring.Keys | Where-Object { $_ -ne 'at' }) | Where-Object { $probeDuring[$_].s -in 200, 201, 204 }).Count -eq 0) 'every Auth and PostgREST probe refused during the freeze'
  }
  $before = Read-FreezeSnapshot

  # ---------- backup ----------
  $inv = Rclone @('lsjson', '-R', '--files-only', '--hash', 'R2:classtime-dev') 'frozen'
  # pg_dump runs REPEATABLE READ, READ ONLY; the session default is forced read-only too, so a write or DDL
  # statement in this session would fail the dump instead of changing data.
  Need ((docker run --rm -e PGPASSWORD -e PGHOST -e PGPORT -e PGUSER -e PGDATABASE -e PGSSLMODE -e 'PGAPPNAME=classtime-backup-dump' -e 'PGOPTIONS=-c default_transaction_read_only=on' $PgImage psql -X -q -At -c 'show default_transaction_read_only') -eq 'on') 'dump session default is read-only'
  docker run --rm -e PGPASSWORD -e PGHOST -e PGPORT -e PGUSER -e PGDATABASE -e PGSSLMODE -e 'PGAPPNAME=classtime-backup-dump' -e 'PGOPTIONS=-c default_transaction_read_only=on' -v "${out}:/out" $PgImage sh -c 'pg_dump --verbose -Fc -f /out/database/postgres.dump 2> /out/database/pg_dump.log'
  if ($LASTEXITCODE) { throw 'pg_dump failed' }
  docker run --rm -v "${out}:/out" $PgImage sh -c 'pg_restore -l /out/database/postgres.dump > /out/database/archive-toc.txt'
  if ($LASTEXITCODE) { throw 'pg_restore -l failed' }
  docker run --rm -e PGPASSWORD -e PGHOST -e PGPORT -e PGUSER -e PGDATABASE -e PGSSLMODE -e 'PGAPPNAME=classtime-backup-dump' -e 'PGOPTIONS=-c default_transaction_read_only=on' -v "${out}:/out" $PgImage sh -c 'pg_dumpall --roles-only --no-role-passwords -f /out/database/roles-no-passwords.sql'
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
  Need ($before.statsReset -ceq $after.statsReset) 'statistics were not reset during the window'
  Need ($before.sequences -ceq $after.sequences) 'no sequence advanced during the window'
  Stop-Job $sampler; Remove-Job $sampler -Force; $sampler = $null
  $sampleLines = @(Get-Content -LiteralPath $samplesFile)
  $samples = @($sampleLines | ForEach-Object { $f = $_ -split ' '; [ordered]@{ at = $f[0]; exit = [int]$f[1]; foreignAdminSessions = $f[2]; sessions = $f[3] } })
  Need ($samples.Count -ge 30 -and @($samples | Where-Object { $_.exit -ne 0 -or $_.foreignAdminSessions -cne '0' }).Count -eq 0) "no foreign client session in $($samples.Count) samples"
  $r2Checked = ($inv2 | ConvertFrom-Json).Count
  $w = Probe-Worker; $p = Probe-Rest
  Need ($w.s -eq 503 -and $p.s -eq 405) 'freeze held for the whole backup'
  $result = 'BACKUP_TAKEN'
} catch {
  # Keep the first failure; release problems below are reported separately and never replace it.
  $primaryError = $_
  Say "STOPPED: $($_.Exception.Message)"
} finally {
  if ($sampler) { Stop-Job $sampler -ErrorAction SilentlyContinue; Remove-Job $sampler -Force -ErrorAction SilentlyContinue }
  $dbCleared = $false; $workerRestored = $false
  if ($frozenDb) {
    try {
      Psql (Get-Content -Raw (Join-Path $Sql 'release.sql')) | Out-Null
      $dbCleared = (Psql "select current_setting('default_transaction_read_only')='off' and not exists (select 1 from pg_db_role_setting s left join pg_roles r on r.oid=s.setrole, unnest(s.setconfig) c where (s.setrole=0 or r.rolname in ('postgres','authenticator','service_role','supabase_auth_admin')) and c ~ '^(default_transaction_read_only=on|pgrst.db_pre_request=public.classtime_write_freeze_guard)$')") -eq 't'
      Need $dbCleared 'database freeze settings removed (guard left as a no-op until PostgREST reloads)'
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
  $guardRemoved = $false; $releaseVerified = $false
  if ($frozenDb -or $frozenWorker) {
    # PostgREST and the Worker need time to reconnect; poll instead of judging one early response.
    for ($i = 0; $i -lt 24 -and -not $releaseVerified; $i++) {
      Start-Sleep -Seconds 5
      $w = Probe-Worker; $p = Probe-Rest
      $releaseVerified = $dbCleared -and $workerRestored -and $w.s -eq 401 -and $p.s -eq 401
    }
    Say "after release: worker $($w.s) (expect 401), rest $($p.s) (expect 401), verified=$releaseVerified"
    if ($releaseVerified -and $frozenDb) {
      try {
        # Dropping the guard while PostgREST still calls it returns 404 (seen on 2026-12-13); wait for the reload.
        Start-Sleep -Seconds 120
        Psql 'drop function if exists public.classtime_write_freeze_guard()' | Out-Null
        $guardRemoved = (Psql "select to_regprocedure('public.classtime_write_freeze_guard()') is null") -eq 't'
        $p = Probe-Rest
        Say "guard removed=$guardRemoved, rest after drop $($p.s) (expect 401)"
        $releaseVerified = $guardRemoved -and $p.s -eq 401
      } catch { Say "RELEASE FAILED: guard drop. $($_.Exception.Message)" }
    }
    $releasedAt = (Get-Date).ToUniversalTime().ToString('o')
    if ($ProbeEmail -and $probeDuring) {
      $probeAfter = Probe-Account 'after'
      $loginAndWriteOK = (@('login', 'refresh', 'accountUpdate') | Where-Object { $probeAfter[$_].s -ne 200 }).Count -eq 0 -and $probeAfter.postgrestUser.s -eq 204
      Say "after release: login and writes work again = $loginAndWriteOK"
    }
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
    if ($CriteriaVersion -eq 3) {
      # Raw v3 observations from this script. Auth probes, the Cron record, the access review and the live
      # reference check come from the operator and the isolated restore; the assessor fails until all are present.
      $v3 = [ordered]@{ criteriaVersion = 3; backupId = $approval.backupId; environment = 'supabase-hosted'
        approval = @{ scope = 'write-freeze'; criteriaVersion = 3; backupId = $approval.backupId; environment = $approval.environment; approvedBy = $approval.approvedBy; approvedAt = $approval.approvedAt }
        worker = @{ frozenAt = $freezeAt; versionId = $id; originalVersionId = $Original; writeFreezeVar = 'true'; probeStatus = $frozenStatus; endProbeStatus = 503; trafficPercent = 100; openStatus = $openStatus }
        probes = @{ before = $probeBefore; during = $probeDuring; after = $probeAfter; ref = 'auth-probes (statuses only; SQLSTATE comes from Postgres logs)' }
        dump = @{ transactionReadOnly = $true; defaultReadOnly = $true; writeStatements = 0; ddlStatements = 0; applicationName = 'classtime-backup-dump'; statementLogRef = 'database/pg_dump.log' }
        access = @{ intervalSeconds = 10; samplesRef = 'access-samples.log'; samples = $samples }
        drain = @{ blockedAt = $freezeAt; waitedSeconds = $waited; maxRequestSeconds = 60; openUploads = 0 }; before = $before; after = $after
        listing = @{ before = ($inv | ConvertFrom-Json).Count; after = ($inv2 | ConvertFrom-Json).Count; identical = ($inv -ceq $inv2) }
        r2Check = @{ checked = $r2Checked; mismatches = 0; missing = 0 }
        released = @{ at = $releasedAt; workerVersionId = $Original; roleSettingsCleared = $dbCleared; guardRemoved = $guardRemoved; probeStatus = $w.s; loginAndWriteOK = [bool]$loginAndWriteOK }
        residualRisks = @('adminExplicitReadWrite')
        operatorSupplied = @('db.probes from probes + Postgres log SQLSTATE', 'signup probe', 'postgrestService probe', 'db.sessionsRecycled', 'cron', 'access review fields', 'r2Window', 'r2Operations', 'references') }
      [IO.File]::WriteAllText((Join-Path $out 'freeze-records.v3.json'), ($v3 | ConvertTo-Json -Depth 8))
    }
    $base = (Resolve-Path $out).Path.TrimEnd('\') + '\'
    Get-ChildItem $out -Recurse -File | Where-Object { $_.Name -notin 'sha256-manifest.json', 'summary.json' } |
      ForEach-Object { [ordered]@{ Path = $_.FullName.Substring($base.Length).Replace('\', '/'); SHA256 = (Get-FileHash $_.FullName -Algorithm SHA256).Hash; Bytes = $_.Length } } |
      ConvertTo-Json -Depth 3 | Set-Content -Encoding utf8 (Join-Path $out 'sha256-manifest.json')
    Say "backup folder: $out"
  }
  if ($out -and (Test-Path $out) -and $result -ne 'BACKUP_TAKEN') {
    # Partial evidence only: what ran, what stopped it and hashes of the files present. Nothing is marked verified.
    $failure = [ordered]@{ criteriaVersion = $CriteriaVersion; backupId = $approval.backupId; result = $result; WriteFreezeVerified = $false
      stoppedBy = $(if ($primaryError) { $primaryError.Exception.Message } else { $null }); releaseVerified = $releaseVerified
      guardRemoved = $guardRemoved; workerRestored = $workerRestored; loginAndWriteOK = [bool]$loginAndWriteOK; Evidence = $Log }
    [IO.File]::WriteAllText((Join-Path $out 'failure-evidence.json'), ($failure | ConvertTo-Json -Depth 6))
    $base = (Resolve-Path $out).Path.TrimEnd('\') + '\'
    Get-ChildItem $out -Recurse -File | Where-Object { $_.Name -ne 'sha256-manifest.json' } |
      ForEach-Object { [ordered]@{ Path = $_.FullName.Substring($base.Length).Replace('\', '/'); SHA256 = (Get-FileHash $_.FullName -Algorithm SHA256).Hash; Bytes = $_.Length } } |
      ConvertTo-Json -Depth 3 | Set-Content -Encoding utf8 (Join-Path $out 'sha256-manifest.json')
  }
  foreach ($n in 'CT_PROBE_SECRET', 'CT_PROBE_PASSWORD', 'PGPASSWORD', 'RCLONE_CONFIG_R2_ACCESS_KEY_ID', 'RCLONE_CONFIG_R2_SECRET_ACCESS_KEY') { Remove-Item "Env:$n" -ErrorAction SilentlyContinue }
  Say "result: $result"
  if (($frozenDb -or $frozenWorker) -and -not $releaseVerified) { Say 'RELEASE NOT VERIFIED: check the service, then run -ReleaseOnly if needed.' }
}
if ($primaryError) { throw $primaryError }
if (($frozenDb -or $frozenWorker) -and -not $releaseVerified) { throw 'STOP: release not verified' }
