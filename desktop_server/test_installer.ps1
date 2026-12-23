# Only InstallerTest.exe has a separate app ID and skips real firewall changes.
$ErrorActionPreference = 'Stop'
$installer = Join-Path $PSScriptRoot 'dist\InstallerTest.exe'
$root = "$env:LOCALAPPDATA\Programs\BojroDevPower-Test"
$roaming = "$env:APPDATA\BojroDevPower-Test"
$local = "$env:LOCALAPPDATA\BojroDevPower-Test"
$start = Join-Path ([Environment]::GetFolderPath('Programs')) 'Bojro Dev Power Test'
$arp = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\BojroDevPower-Test'
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$title = 'Bojro Dev Power Test'
function Invoke-TestSetup([string]$file, [int]$expectedExit = 0) {
    $process = Start-Process -FilePath $file -ArgumentList '/S' -WindowStyle Hidden -PassThru -Wait
    if ($process.ExitCode -ne $expectedExit) { throw "$file exited with $($process.ExitCode), expected $expectedExit" }
}
function Assert-Clean {
    foreach ($p in $root,$roaming,$local,$start,$arp) {
        if (Test-Path -LiteralPath $p) { throw "Unexpected leftover $p" }
    }
    if (Get-ItemProperty -LiteralPath $run -Name $title -ErrorAction SilentlyContinue) { throw "Unexpected startup value" }
}
# Exercise the production filter using in-memory rules, never the machine firewall.
function Test-FirewallMigration {
    $tokens = $null
    $errors = $null
    $ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'setup.ps1'),[ref]$tokens,[ref]$errors)
    if ($errors) { throw $errors[0] }
    $fn = $ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Update-PowerFirewall'}, $true)
    $program = 'C:\Users\Test User\AppData\Local\Programs\BojroDevPower-v6\BojroDevPower.exe'
    $seen = [Collections.Generic.List[string]]::new()
    function Get-NetFirewallApplicationFilter {
        @(
            @{Program='C:\Other\main.exe';Name='unrelated';DisplayName='main';Direction='Inbound';Action='Allow'}
            @{Program='D:\BojroDevPower-v6-win64\main\main.exe';Name='portable';DisplayName='main';Direction='Inbound';Action='Allow'}
            @{Program='D:\BojroPowerV5Portable.exe';Name='old';DisplayName='BojroPowerV5Portable';Direction='Inbound';Action='Allow'}
            @{Program=$program;Name='BojroDevPower-v6-S-1-5-21';Direction='Inbound';Action='Allow'}
            @{Program=$program;Name='custom';DisplayName='Company policy';Direction='Inbound';Action='Allow'}
            @{Program='C:\Legacy\desktop-app\dist\bojroresolver_debug.exe';Name='retired';DisplayName='bojroresolver_debug';Direction='Inbound';Action='Allow'}
            @{Program='C:\Legacy\desktop-app\dist\bojroresolver_debug.exe';Name='blocked';DisplayName='bojroresolver_debug';Direction='Inbound';Action='Block'}
            @{Program=$program;Name='out';DisplayName='BojroDevPower';Direction='Outbound'}
        )
    }
    function Get-NetFirewallRule($PolicyStore,$AssociatedNetFirewallApplicationFilter) { $AssociatedNetFirewallApplicationFilter }
    function Remove-NetFirewallRule($PolicyStore,$Name) { $seen.Add($Name) }
    function New-NetFirewallRule($Program,$Direction,$Protocol,$RemoteAddress,$Profile,$Action) {
        if ($Program -ne $exePath -or "$Direction $Protocol $RemoteAddress $Profile $Action" -ne 'Inbound TCP LocalSubnet Private Allow') { throw 'Unexpected firewall scope' }
        $seen.Add('new')
    }
    $exePath = $program
    & $fn.Body.GetScriptBlock() $program 'S-1-5-21' 'Install'
    if (($seen -join ',') -ne 'portable,old,BojroDevPower-v6-S-1-5-21,retired,new') { throw "Unexpected install rules $seen" }
    $seen.Clear()
    & $fn.Body.GetScriptBlock() $program 'S-1-5-21' 'Remove'
    if (($seen -join ',') -ne 'BojroDevPower-v6-S-1-5-21') { throw "Unexpected uninstall rules $seen" }
    Write-Output 'Firewall scope and migration passed with simulated rules'
}
Test-FirewallMigration
Assert-Clean
# Port 49999 may already be occupied on a Windows runner. Exercise both
# conflict and success paths with a port allocated by the OS for this test.
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
try {
    $listener.ExclusiveAddressUse = $true
    $listener.Start()
    $testPort = $listener.LocalEndpoint.Port
    [void][IO.Directory]::CreateDirectory($roaming)
    $configPath = Join-Path $roaming 'config.json'
    [IO.File]::WriteAllText($configPath, (@{port=$testPort} | ConvertTo-Json))
    Write-Output "Checking silent install with occupied port $testPort"
    Invoke-TestSetup $installer 2
    if ((Test-Path -LiteralPath $root) -or (Test-Path -LiteralPath $arp)) { throw 'Installed despite port conflict' }
} finally {
    $listener.Stop()
}
Write-Output "Installing with released port $testPort"
Invoke-TestSetup $installer
foreach ($p in "$root\BojroDevPower.exe","$root\_internal\app.ico","$root\Uninstall.exe","$start\$title.lnk","$start\Uninstall.lnk",$arp) {
    if (!(Test-Path -LiteralPath $p)) { throw "Missing $p" }
}
Write-Output 'Install and Windows registration passed'
[void][IO.Directory]::CreateDirectory("$local\WebView2")
[IO.File]::WriteAllText($configPath, (@{start_on_boot=$true;port=$testPort} | ConvertTo-Json))
[IO.File]::WriteAllText("$local\WebView2\test-cache",'test')
[IO.File]::WriteAllText("$root\_internal\obsolete-test.txt",'old')
[IO.File]::WriteAllText("$roaming\jobs.id",'test')
Invoke-TestSetup $installer
if ((Get-ItemProperty -LiteralPath $arp).DisplayVersion -ne '7.0.0') { throw 'Incorrect display version' }
if (Test-Path -LiteralPath "$root\_internal\obsolete-test.txt") { throw 'Stale runtime survived upgrade' }
if (!(Test-Path -LiteralPath "$roaming\jobs.id")) { throw 'Job identity lost on upgrade' }
if ((Get-ItemProperty -LiteralPath $run -Name $title).$title -ne ('"' + $root + '\BojroDevPower.exe" --startup')) { throw 'Startup migration failed' }
Write-Output 'Reinstall and startup passed'
Invoke-TestSetup "$root\Uninstall.exe"
Assert-Clean
Write-Output 'Uninstall and cleanup passed'
