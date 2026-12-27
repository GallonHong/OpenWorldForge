# Only the WebView2 integration test window belongs on this private Windows desktop.
# The user's input desktop is never switched. Failure to create a private one is fatal.
param([switch]$Probe, [uint32]$CloseHosted)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -Path (Join-Path $PSScriptRoot 'TestWindow.cs')
if ($Probe) {
    [TestWindow]::Probe()
    exit 0
}
if ($CloseHosted) {
    [TestWindow]::CloseHostedEditor($CloseHosted)
    exit 0
}
if (-not $env:WEBVIEW2_USER_DATA_FOLDER -or $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS -notmatch '--remote-debugging-port=[0-9]+') {
    throw 'Missing isolated WebView2 profile or test port'
}
$root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $root 'target' }
$exe = (Resolve-Path -LiteralPath (Join-Path $target 'release/openworldforge.exe')).Path
exit [TestWindow]::Run($exe, $root)
