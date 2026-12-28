$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

# Exercise the real bootstrap up to runtime installation, without downloading or starting DSH.
$source = Get-Content -LiteralPath "$PSScriptRoot\..\..\bootstrap\bootstrap.ps1" -Encoding UTF8 -Raw
$bootstrap = [ScriptBlock]::Create($source.Substring(0, $source.IndexOf('$version = ')))
# Keep the interactive ScriptBlock path used by the console. No native call is needed for invalid input.
$previousLocale = $env:LC_ALL
try {
  foreach ($language in @("zh-CN", "en-US", "fr-FR")) {
    $env:LC_ALL = $language
    $message = $null
    try {
      & $bootstrap -Action pair -Platform "http://localhost:5173" -Workbench "1d45cc50-4252-4f84-8b89-bdf9c7411ddb" -Code "PRIVATE_SENTINEL"
    } catch { $message = $_.Exception.Message }
    $expected = if ($language -eq "en-US") { "Invalid pairing parameters" } else { [string][char]0x914d + [char]0x5bf9 }
    if (!$message -or !$message.Contains($expected) -or $message.Contains("PRIVATE_SENTINEL")) { throw "Unsafe or untranslated pairing error." }
  }
} finally { $env:LC_ALL = $previousLocale }

# Exercise the interactive failure path with a native program that has already reported its error.
# A second throw would dump the ScriptBlock location and stack into the user's terminal.
$launch = $source.Substring($source.IndexOf('$previousPath = '))
$launch = $launch -replace '(?m)^  \$Code \| & \$runtimePath .*$', '  & $env:ComSpec /d /c "exit 1"'
$interactive = [ScriptBlock]::Create($launch)
& {
  $language = "zh-CN"
  $runtimePath = $env:ComSpec
  $Action = "resume"
  $global:LASTEXITCODE = 0
  & $interactive
  if ($LASTEXITCODE -ne 1) { throw "Interactive launcher lost its nonzero exit code." }
  # GitHub Actions propagates the last native exit code after the test script returns.
  $global:LASTEXITCODE = 0
}

$previousRoot = $env:MOTHERSHIP_LOCAL_WORKBENCH_ROOT
$root = Join-Path ([IO.Path]::GetTempPath()) ("launcher acl " + [Guid]::NewGuid())
$env:MOTHERSHIP_LOCAL_WORKBENCH_ROOT = $root

# An elevated test runner could otherwise hide a full-descriptor write.
function Set-Acl { throw "The bootstrap must not require SeSecurityPrivilege." }

try {
  $user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $before = $null
  foreach ($action in @("status", "stop", "resume", "toggle-autostart")) {
    & $bootstrap -Action $action -Platform "http://localhost:5173" -Workbench "1d45cc50-4252-4f84-8b89-bdf9c7411ddb"
    $acl = Get-Acl -LiteralPath $root
    if (!$acl.AreAccessRulesProtected) { throw "Directory inherits access from its parent." }
    $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    foreach ($sid in @($user, "S-1-5-18")) {
      $matching = @($rules | Where-Object {
        $_.IdentityReference.Value -eq $sid -and !$_.IsInherited -and
        $_.AccessControlType -eq "Allow" -and $_.FileSystemRights -eq "FullControl" -and
        $_.InheritanceFlags -eq [Security.AccessControl.InheritanceFlags]"ContainerInherit,ObjectInherit"
      })
      if ($matching.Count -ne 1) { throw "Missing or duplicate launcher access rule." }
    }
    $after = $acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)
    if ($before -and $before -cne $after) { throw "Repeated bootstrap changed the directory permissions." }
    $before = $after
    Write-Host "PASS $action on PowerShell $($PSVersionTable.PSVersion)"
  }
} finally {
  $env:MOTHERSHIP_LOCAL_WORKBENCH_ROOT = $previousRoot
  if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}

# Run the double-click wrapper without installing Node or touching a live workspace.
$directory = Join-Path ([IO.Path]::GetTempPath()) ("manager " + [Guid]::NewGuid())
try {
  [void][IO.Directory]::CreateDirectory($directory)
  $template = Get-Content -LiteralPath "$PSScriptRoot\..\..\bootstrap\manage.cmd" -Encoding UTF8 -Raw
  $runtime = $source.Substring(0, $source.IndexOf('$version = ')) -replace '(?s)# BEGIN COMMAND ARGUMENTS.*?# END COMMAND ARGUMENTS', ''
  $entry = $template.Substring(0, $template.IndexOf('@RUNTIME@')) + $runtime
  foreach ($language in @("zh-CN", "en-US")) {
    $cmd = $entry.Replace("@WORKBENCH_LANGUAGE@", $language) -replace '\r?\n', "`r`n"
    [IO.File]::WriteAllText((Join-Path $directory "manager.cmd"), $cmd, [Text.UTF8Encoding]::new($false))
    $start = [Diagnostics.ProcessStartInfo]::new($env:ComSpec, '/d /c "manager.cmd <nul 2>error.txt"')
    $start.WorkingDirectory = $directory
    $start.UseShellExecute = $false
    $start.EnvironmentVariables["MOTHERSHIP_LOCAL_WORKBENCH_ROOT"] = "PRIVATE_SENTINEL"
    $child = [Diagnostics.Process]::Start($start)
    if (!$child.WaitForExit(15000)) { $child.Kill(); throw "Manager did not exit." }
    $result = [IO.File]::ReadAllText((Join-Path $directory "error.txt")).Trim()
    $expected = if ($language -eq "en-US") { "The data root must be an absolute path." } else { [string][char]0x6570 + [char]0x636e }
    if ($child.ExitCode -ne 1 -or !$result.StartsWith($expected) -or $result.Contains("PRIVATE_SENTINEL")) {
      throw "Unsafe or untranslated manager error ($language)."
    }
    Write-Host "PASS manager failure ($language)"
  }
} finally {
  if (Test-Path -LiteralPath $directory) { Remove-Item -LiteralPath $directory -Recurse -Force }
}
