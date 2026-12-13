param([switch]$OnlineFixture)

# Runs only on the temporary GitHub-hosted Windows profile.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or !$IsWindows -or !$env:RUNNER_TEMP) {
    throw 'This test requires a disposable GitHub-hosted Windows runner'
}
$testRoot = Join-Path $env:RUNNER_TEMP 'classtime-install-review'
$null = New-Item -ItemType Directory -Path $testRoot -Force
$version = (Get-Content -Raw package.json | ConvertFrom-Json).version
$roles = @(
    @{ id='student'; dist='Student'; folder='Student'; app='ClassTime Student'; data='ClassTime Student'; associations=@{'.classtime'='ClassTime.Lesson'} },
    @{ id='teacher'; dist='Teacher'; folder='Editor'; app='ClassTime Editor'; data='ClassTime Teacher'; associations=@{'.classworkspace'='ClassTime.Workspace';'.classresult'='ClassTime.Result'} }
)
$oldHashes = @{
    Student='ED1188F9A40E0BAFD57CFF2ED107E6E9D0BF135007F9025E8CAF881CD4A012C1'
    Teacher='6D55C615478942521CA554A2F5C840A3C20D8163DFEAAED00E43A210536FFED0'
}
$registry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
$classes = 'HKCU:\Software\Classes'
function InstallerPath($role, $releaseVersion, $root) {
    $suffix = if ($OnlineFixture) { '-Private' } else { '' }
    Join-Path $root "ClassTime-$($role.dist)$suffix-$releaseVersion-x64-Setup.exe"
}
function RunSetup($exe, $label, $options = @()) {
    $log = Join-Path $testRoot "$label.log"
    $args = @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART',"/LOG=""$log""") + $options
    $process = Start-Process -FilePath $exe -ArgumentList $args -WindowStyle Hidden -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "$label exited $($process.ExitCode)" }
}
function AssertInstalled($role, $releaseVersion) {
    $entry = Get-ItemProperty -LiteralPath $role.uninstall
    if ($entry.DisplayVersion -ne $releaseVersion -or !(Test-Path -LiteralPath $role.exe)) {
        throw "Missing $($role.app) $releaseVersion"
    }
    foreach ($ext in $role.associations.Keys) {
        $progId = $role.associations[$ext]
        $actual = (Get-Item -LiteralPath "$classes\$ext").GetValue('')
        if ($actual -ne $progId) { throw "Incorrect $ext association" }
        $command = (Get-Item -LiteralPath "$classes\$progId\shell\open\command").GetValue('')
        if ($command -ne ('"{0}" "%1"' -f $role.exe)) { throw "Incorrect $ext launch command" }
    }
}
function AssertRemoved($role) {
    if ((Test-Path -LiteralPath $role.exe) -or (Test-Path -LiteralPath $role.uninstall)) {
        throw "Uninstaller left $($role.app) registered"
    }
    foreach ($ext in $role.associations.Keys) {
        $item = Get-Item -LiteralPath "$classes\$ext" -ErrorAction SilentlyContinue
        if (($item -and $item.GetValue('') -eq $role.associations[$ext]) -or
            (Test-Path -LiteralPath "$classes\$($role.associations[$ext])")) {
            throw "Uninstaller left $ext registered"
        }
    }
}
function LaunchApp($role, $file = '') {
    $expectedPath = $role.exe
    $target = if ($file) { $file } else { $expectedPath }
    Start-Process -FilePath $target
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $appProcess = $null
    try {
        do {
            Start-Sleep -Milliseconds 350
            $appProcess = Get-Process -Name $role.app -ErrorAction SilentlyContinue |
                Where-Object { $_.Path -eq $expectedPath -and $_.MainWindowHandle -ne 0 } |
                Select-Object -First 1
        } while (!$appProcess -and $watch.Elapsed.TotalSeconds -lt 45)
        if (!$appProcess) { throw "No main window handle from $target" }
        if (!$appProcess.CloseMainWindow() -or !$appProcess.WaitForExit(20000)) {
            throw "Main window did not close for $($role.app)"
        }
        Write-Host "Installed process and window handle verified for $($role.app) (file association launch: $([bool]$file))"
    } finally {
        Get-Process -Name $role.app -ErrorAction SilentlyContinue |
            Where-Object Path -eq $expectedPath | Stop-Process -Force -ErrorAction SilentlyContinue
    }
}
function InstallApp($role, $releaseVersion, $root, $phase) {
    $setup = InstallerPath $role $releaseVersion $root
    RunSetup $setup "$phase-$($role.id)" @('/SP-','/MERGETASKS="!desktopicon,!relaunch"',"/DIR=""$($role.install)""")
    AssertInstalled $role $releaseVersion
}
function RemoveApp($role, $phase) {
    $command = (Get-ItemProperty -LiteralPath $role.uninstall).UninstallString
    if ($command -notmatch '^"([^"]+)"$' -or (Split-Path -Parent $Matches[1]) -ne $role.install) {
        throw 'Unexpected uninstaller path'
    }
    RunSetup $Matches[1] "$phase-$($role.id)"
    AssertRemoved $role
}
foreach ($role in $roles) {
    $role.install = Join-Path $testRoot $role.folder
    $role.exe = Join-Path $role.install "$($role.app).exe"
    $role.uninstall = "$registry\edu.classtime.$($role.id)_is1"
    $role.profile = Join-Path $env:APPDATA $role.data
    if ((Test-Path -LiteralPath $role.uninstall) -or (!$OnlineFixture -and (Test-Path -LiteralPath $role.profile))) {
        throw 'ClassTime already exists in the runner profile'
    }
}

if ($OnlineFixture) {
    # Only the exact synthetic, non-routable profile is accepted. No remote
    # configuration is read and no real credentials or data are used.
    $config = Join-Path $env:RUNNER_TEMP 'online-fixture.json'
    $fixture = Get-Content -LiteralPath $config -Raw | ConvertFrom-Json
    if ($fixture.profile -cne 'private-multi-teacher-v1' -or
        $fixture.endpoints.apiBaseUrl -cne 'https://api.classtime.invalid' -or
        $fixture.endpoints.supabaseUrl -cne 'https://auth.classtime.invalid' -or
        $fixture.endpoints.webAccountUrl -cne 'https://account.classtime.invalid' -or
        $fixture.endpoints.publishableKey -cne 'sb_publishable_classtime_fixture_only') {
        throw 'Only the exact non-routable online fixture may be installed'
    }
    node scripts/verify-package-security.cjs all --private-config $config
    if ($LASTEXITCODE) { throw 'Online fixture package security failed' }
    $privateCandidates = (Resolve-Path release/private-windows).Path
    foreach ($role in $roles) {
        # The offline phase already left a synthetic profile canary after
        # uninstall. Verify the online installer preserves this profile.
        $role.canary = Join-Path $role.profile 'install-review-canary.txt'
        if (!(Test-Path -LiteralPath $role.canary) -or
            (Get-Content -LiteralPath $role.canary -Raw).Trim() -cne "synthetic-$($role.id)") {
            throw 'Expected the preceding offline fixture profile'
        }
        $role.canaryHash = (Get-FileHash -LiteralPath $role.canary).Hash
        $expectedAsar = (Resolve-Path "release/private/$($role.id)/win-unpacked/resources/app.asar").Path
        InstallApp $role $version $privateCandidates 'online-install'
        $actualAsar = Join-Path $role.install 'resources/app.asar'
        if ((Get-FileHash -LiteralPath $actualAsar).Hash -ne (Get-FileHash -LiteralPath $expectedAsar).Hash) {
            throw 'Installed online ASAR differs from the verified fixture package'
        }
        LaunchApp $role
        LaunchApp $role
        if ((Get-FileHash -LiteralPath $role.canary).Hash -ne $role.canaryHash) {
            throw 'Online installation changed offline profile canary'
        }
    }
    RemoveApp $roles[0] 'online-remove'
    AssertInstalled $roles[1] $version
    LaunchApp $roles[1]
    RemoveApp $roles[1] 'online-remove'
    foreach ($role in $roles) {
        if ((Get-FileHash -LiteralPath $role.canary).Hash -ne $role.canaryHash) {
            throw 'Online uninstall changed profile canary'
        }
    }
    Write-Host 'Online fixture install, exact installed ASAR, restart, profile preservation and uninstall assertions passed.'
    Write-Host 'Non-routable fixture only; no live login or renderer interaction was verified.'
    return
}

$candidates = (Resolve-Path release/windows).Path
foreach ($role in $roles) {
    InstallApp $role $version $candidates 'fresh'
    LaunchApp $role
    LaunchApp $role
    $java = Join-Path $role.install 'resources/jdk/bin/java.exe'
    & $java --version
    if ($LASTEXITCODE) { throw 'Bundled Java failed to start' }
}
RemoveApp $roles[0] 'remove-fresh'
AssertInstalled $roles[1] $version
RemoveApp $roles[1] 'remove-fresh'

gh release download v2.0.0 --repo $env:GITHUB_REPOSITORY --pattern 'ClassTime-*-2.0.0-x64-Setup.exe' --dir $testRoot
if ($LASTEXITCODE) { throw 'Could not obtain published 2.0.0 fixtures' }
foreach ($role in $roles) {
    $old = InstallerPath $role '2.0.0' $testRoot
    if ((Get-FileHash -LiteralPath $old).Hash -ne $oldHashes[$role.dist]) { throw '2.0.0 fixture checksum mismatch' }
    InstallApp $role '2.0.0' $testRoot 'baseline'
    LaunchApp $role
    if (!(Test-Path -LiteralPath $role.profile)) { throw 'Expected application profile after launch' }
    $role.canary = Join-Path $role.profile 'install-review-canary.txt'
    Set-Content -LiteralPath $role.canary -Value "synthetic-$($role.id)"
    $role.canaryHash = (Get-FileHash -LiteralPath $role.canary).Hash
}
foreach ($role in $roles) {
    InstallApp $role $version $candidates 'upgrade'
    if ((Get-FileHash -LiteralPath $role.canary).Hash -ne $role.canaryHash) { throw 'Upgrade changed profile canary' }
    LaunchApp $role
}
$lesson = Join-Path $testRoot 'legacy.classtime'
git archive v2.0.0 --output="$testRoot/legacy.zip" samples/ClassTime_5_languages.classtime
if ($LASTEXITCODE) { throw 'Could not archive v2.0.0 fixture' }
Expand-Archive -LiteralPath "$testRoot/legacy.zip" -DestinationPath $testRoot
Copy-Item -LiteralPath "$testRoot/samples/ClassTime_5_languages.classtime" -Destination $lesson
$lessonHash = (Get-FileHash -LiteralPath $lesson).Hash
LaunchApp $roles[0] $lesson
if ((Get-FileHash -LiteralPath $lesson).Hash -ne $lessonHash) { throw 'Association launch altered the original fixture' }
RemoveApp $roles[0] 'remove-upgraded'
AssertInstalled $roles[1] $version
if ((Get-FileHash -LiteralPath $roles[1].canary).Hash -ne $roles[1].canaryHash) { throw 'Student uninstall changed Editor profile' }
LaunchApp $roles[1]
RemoveApp $roles[1] 'remove-upgraded'
Write-Host 'Install, upgrade, restart, association launch and uninstall assertions passed.'
Write-Host 'Window handles and process liveness were checked separately from visual or renderer interaction.'
