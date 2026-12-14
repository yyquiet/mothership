$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

# Exercise the real bootstrap up to runtime installation, without downloading or starting DSH.
$source = Get-Content -LiteralPath "$PSScriptRoot\..\..\bootstrap\bootstrap.ps1" -Raw
$bootstrap = [ScriptBlock]::Create($source.Substring(0, $source.IndexOf('$version = ')))
$previousRoot = $env:MOTHERSHIP_LOCAL_WORKBENCH_ROOT
$root = Join-Path ([IO.Path]::GetTempPath()) ("launcher acl " + [Guid]::NewGuid())
$env:MOTHERSHIP_LOCAL_WORKBENCH_ROOT = $root

# An elevated test runner could otherwise hide a full-descriptor write.
function Set-Acl { throw "The bootstrap must not require SeSecurityPrivilege." }

try {
  $user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $before = $null
  foreach ($action in @("status", "stop", "resume")) {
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
