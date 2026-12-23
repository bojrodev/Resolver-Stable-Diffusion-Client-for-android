# Runs as the installing user. Only the fixed firewall operation requests elevation.
param(
    [ValidateSet('Audit','Prepare','Install','Remove')][string]$Mode = 'Audit',
    [switch]$Quiet, [switch]$Sandbox
)
$ErrorActionPreference = 'Stop'
$id = if ($Sandbox) { 'BojroDevPower-Test' } else { 'BojroDevPower-v6' }
$title = if ($Sandbox) { 'Bojro Dev Power Test' } else { 'Bojro Dev Power v7' }
$exe = Join-Path $env:LOCALAPPDATA "Programs\$id\BojroDevPower.exe"
$settings = Join-Path $env:APPDATA "$id\config.json"
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$legacy = '(?i)\\(?:BojroPower(?:v?[2-5])?(?:portable)?|BojroDevPower)\.exe$|\\BojroDevPower-v6-win64\\main\\main\.exe$'
function Show-SetupMessage($message, $buttons = 'OK') {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show($message, $title, $buttons, 'Information')
}
function Test-PowerPort([int]$number) {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Any, $number)
    try {
        $listener.ExclusiveAddressUse = $true
        $listener.Start()
        return $true
    } catch [Net.Sockets.SocketException] { return $false }
    finally { $listener.Stop() }
}
function Get-PreviousServers {
    if ($Sandbox) { return }
    $session = (Get-Process -Id $PID).SessionId
    Get-Process -Name main,BojroPower*,BojroDevPower -ErrorAction SilentlyContinue |
        Where-Object {
            $_.SessionId -eq $session -and $_.Path -and (
                $_.Path -eq $exe -or $_.Path -match $legacy -or
                ($_.Name -eq 'main' -and (Test-Path -LiteralPath (Join-Path (Split-Path $_.Path) '_internal\app.ico')) -and
                (Get-FileHash -LiteralPath (Join-Path (Split-Path $_.Path) '_internal\app.ico')).Hash -eq
                    '7EDCB04D1F6CD0207200774315A3DAA2DE78804D3276BDC7287DDA8C58DAC276'))
        }
}
function Update-PowerFirewall {
    param([string]$program, [string]$sid, [string]$action)
    $ErrorActionPreference = 'Stop'
    if ($program -notmatch '^[A-Za-z]:\\.+\\Programs\\BojroDevPower-v6\\BojroDevPower\.exe$' -or
        $sid -notmatch '^S-1-[0-9-]+$') { throw 'Unexpected firewall target' }
    $ruleName = "BojroDevPower-v6-$sid"
    $old = '\\(?:BojroPower(?:v?[2-5])?(?:portable)?\.exe|BojroDevPower-v6-win64\\main\\main\.exe|BojroDevPower\\BojroDevPower\.exe)$'
    # Only clean obsolete Resolver allow rules for missing files in known legacy locations.
    $retired = '\\(?:Bojro Dev Resolver|desktop-app\\dist)\\bojroresolver_(?:final|finalfix|fix|fixed|native|debug|v2|v3)\.exe$'
    if ($action -eq 'Audit') {
        return @((New-Object -ComObject HNetCfg.FwPolicy2).Rules | Where-Object {
            $_.Direction -eq 1 -and ($_.ApplicationName -eq $program -or $_.ApplicationName -match $old)
        }).Count
    }
    # Work with individual local rule IDs. Windows often gives unrelated programs the same display name.
    $rules = @(Get-NetFirewallApplicationFilter -PolicyStore PersistentStore |
        Where-Object {
            $_.Program -eq $program -or ($action -eq 'Install' -and
                ($_.Program -match $old -or ($_.Program -match $retired -and
                 $_.Program -match '^[A-Za-z]:\\' -and !(Test-Path -LiteralPath $_.Program))))
        } | ForEach-Object {
            $file = $_.Program
            Get-NetFirewallRule -PolicyStore PersistentStore -AssociatedNetFirewallApplicationFilter $_ |
                Where-Object {
                    $_.Direction -eq 'Inbound' -and $_.Action -eq 'Allow' -and (
                        ($file -eq $program -and $_.Name -eq $ruleName) -or
                        (!$_.Group -and ($_.DisplayName -eq [IO.Path]::GetFileName($file) -or
                                        $_.DisplayName -eq [IO.Path]::GetFileNameWithoutExtension($file))))
                }
        })
    foreach ($rule in $rules) {
        Remove-NetFirewallRule -PolicyStore PersistentStore -Name ([WildcardPattern]::Escape($rule.Name))
    }
    if ($action -eq 'Install') {
        New-NetFirewallRule -Name $ruleName -DisplayName 'Bojro Dev Power (private LAN)' -PolicyStore PersistentStore -Program $program -Direction Inbound -Action Allow -Protocol TCP -RemoteAddress LocalSubnet -Profile Private -EdgeTraversalPolicy Block | Out-Null
    }
}
function Invoke-PowerFirewall {
    if ($Sandbox) { return }
    $user = [Security.Principal.WindowsIdentity]::GetCurrent()
    $sid = $user.User.Value
    if ($Mode -eq 'Remove') {
        $installedRules = @((New-Object -ComObject HNetCfg.FwPolicy2).Rules | Where-Object {
            $_.Direction -eq 1 -and $_.ApplicationName -eq $exe
        })
        if (!$installedRules.Count) { return }
    }
    if ([Security.Principal.WindowsPrincipal]::new($user).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        Update-PowerFirewall $exe $sid $Mode
        return
    }
    # Never run an elevated script file from a user-writable installation directory.
    $path64 = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($exe))
    $command = "function Update-PowerFirewall { " + ${function:Update-PowerFirewall}.ToString() +
        " }; try { Update-PowerFirewall ([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('$path64'))) '$sid' '$Mode' } catch { exit 1 }"
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
    $job = Start-Process -FilePath "$PSHOME\powershell.exe" -WindowStyle Hidden -Verb RunAs -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand',$encoded -Wait -PassThru
    if ($job.ExitCode -ne 0) { throw 'Windows Firewall could not be updated.' }
}

try {
    if ($Mode -eq 'Remove') {
        if ((Get-ItemProperty -LiteralPath $runKey -Name $title -ErrorAction SilentlyContinue).$title -eq ('"' + $exe + '" --startup')) {
            Remove-ItemProperty -LiteralPath $runKey -Name $title
        }
        Invoke-PowerFirewall
        exit 0
    }
    $port = if ($Sandbox) { 49999 } else { 5000 }
    $config = $null
    $source = $settings
    if (Test-Path -LiteralPath $source) {
        $config = Get-Content -LiteralPath $source -Encoding UTF8 -Raw | ConvertFrom-Json
        if ($config.port -ge 1 -and $config.port -le 65535) { $port = [int]$config.port }
    }
    if ($Mode -eq 'Audit') {
        $conflicts = @(Get-PreviousServers)
        $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        [pscustomobject]@{ Previous = $conflicts.Count; Port = $port; PortFree = Test-PowerPort $port
            Startup = [bool](Get-ItemProperty -LiteralPath $runKey -Name $title -ErrorAction SilentlyContinue)
            FirewallMatches = Update-PowerFirewall $exe $sid 'Audit' }
        exit 0
    }
    if ($Mode -eq 'Prepare') {
        foreach ($process in Get-PreviousServers) {
            if ($Quiet -or (Show-SetupMessage "Close this running copy to continue?$([Environment]::NewLine)$($process.Path)$([Environment]::NewLine)Save any changes first. Your AI servers will stay open." 'YesNo') -ne 'Yes') { exit 2 }
            if (!$process.HasExited) { $process.Kill(); [void]$process.WaitForExit(5000) }
        }
        if (!(Test-PowerPort $port)) {
            $owner = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
            $name = if ($owner) { (Get-Process -Id $owner.OwningProcess -ErrorAction SilentlyContinue).Name } else { 'Windows' }
            $newPort = 5001..5099 | Where-Object { Test-PowerPort $_ } | Select-Object -First 1
            if (!$newPort -or $Quiet -or (Show-SetupMessage "Port $port is unavailable ($name). Switch to $newPort and set Wake on your phone to $newPort? Choose No to cancel." 'YesNo') -ne 'Yes') { exit 2 }
            Set-Content -LiteralPath "$PSScriptRoot\port.txt" -Value $newPort -Encoding ASCII
        }
        exit 0
    }

    if (!(Test-Path -LiteralPath $exe)) { throw 'The installed application is missing.' }
    if (Test-Path -LiteralPath "$PSScriptRoot\port.txt") {
        if (!$config) { $config = [pscustomobject]@{} }
        $config | Add-Member -Force -NotePropertyName port -NotePropertyValue ([int](Get-Content -LiteralPath "$PSScriptRoot\port.txt"))
        [void][IO.Directory]::CreateDirectory((Split-Path $settings))
        [IO.File]::WriteAllText($settings, ($config | ConvertTo-Json -Depth 20))
    }
    if (!$Sandbox) {
        $previous = (Get-ItemProperty -LiteralPath $runKey -ErrorAction SilentlyContinue)
        foreach ($key in 'Bojro Dev Power v5','Bojro Dev Power v6','Bojro Dev Power v7') {
            $path = ([string]$previous.$key -replace '\s+--startup\s*$','').Trim('"')
            if ($path -match $legacy) { Remove-ItemProperty -LiteralPath $runKey -Name $key }
        }
    }
    if ($config.start_on_boot) {
        if (!(Test-Path -LiteralPath $runKey)) { [void](New-Item -Path $runKey -Force) }
        Set-ItemProperty -LiteralPath $runKey -Name $title -Value ('"' + $exe + '" --startup')
    }
    Invoke-PowerFirewall
    if (!$Quiet -and !$Sandbox -and !((New-Object -ComObject HNetCfg.FwPolicy2).CurrentProfileTypes -band 2)) {
        [void](Show-SetupMessage 'No private network is active. Use a trusted Private network for phone access. Public networks remain blocked.')
    }
} catch {
    if (!$Quiet) { [void](Show-SetupMessage $_.Exception.Message) }
    Write-Output $_.Exception.Message
    exit 1
}
