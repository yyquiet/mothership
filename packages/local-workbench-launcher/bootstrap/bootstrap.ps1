param(
  [Parameter(Mandatory=$true)][ValidateSet("pair","resume","stop","status")][string]$Action,
  [Parameter(Mandatory=$true)][ValidatePattern('^https?://[a-z0-9.-]+(:[0-9]{1,5})?$')][string]$Platform,
  [Parameter(Mandatory=$true)][ValidatePattern('^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')][string]$Workbench,
  [string]$Pairing,
  [string]$Code
)
$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
if ($Action -eq "pair") {
  if ($Pairing -cnotmatch '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' -or $Code -cnotmatch '^[A-Za-z0-9_-]{43}$') {
    throw "Invalid pairing parameters."
  }
  $current = (Get-Location).ProviderPath
  $project = Read-Host "Project directory [$current]"
  if (!$project) { $project = $current }
  $project = (Get-Item -LiteralPath $project).FullName
  if (!(Test-Path -LiteralPath $project -PathType Container)) { throw "The project directory does not exist." }
}

$root = Join-Path $env:LOCALAPPDATA "Mothership\LocalWorkbenches"
if ($env:MOTHERSHIP_LOCAL_WORKBENCH_ROOT) {
  if (![IO.Path]::IsPathRooted($env:MOTHERSHIP_LOCAL_WORKBENCH_ROOT)) { throw "The data root must be an absolute path." }
  $root = $env:MOTHERSHIP_LOCAL_WORKBENCH_ROOT
}
$directory = [IO.Directory]::CreateDirectory($root)
# Set-Acl can also write audit settings and require SeSecurityPrivilege on later runs.
$access = [Security.AccessControl.AccessControlSections]::Access
$directorySecurity = [Security.AccessControl.DirectorySecurity]::new($directory.FullName, $access)
$previousAccess = $directorySecurity.GetSecurityDescriptorSddlForm($access)
$directorySecurity.SetAccessRuleProtection($true, $false)
foreach ($identity in @([Security.Principal.WindowsIdentity]::GetCurrent().User, (New-Object Security.Principal.SecurityIdentifier "S-1-5-18"))) {
  $rule = New-Object Security.AccessControl.FileSystemAccessRule($identity, "FullControl", "ContainerInherit,ObjectInherit", "None", "Allow")
  $directorySecurity.SetAccessRule($rule)
}
if ($directorySecurity.GetSecurityDescriptorSddlForm($access) -cne $previousAccess) {
  if ($PSVersionTable.PSEdition -eq "Desktop") {
    $directory.SetAccessControl($directorySecurity)
  } else {
    [IO.FileSystemAclExtensions]::SetAccessControl($directory, $directorySecurity)
  }
}

$version = '@NODE_VERSION@'
$runtimePath = $null
$npmPath = $null
$system = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($null -ne $system -and (& $system.Source -p 'process.version') -ceq "v$version") {
  $candidate = Join-Path (Split-Path $system.Source) "node_modules\npm\bin\npm-cli.js"
  if (Test-Path -LiteralPath $candidate -PathType Leaf) {
    $runtimePath = $system.Source
    $npmPath = $candidate
  }
}
if ($null -eq $runtimePath) {
  $cpu = $env:PROCESSOR_ARCHITECTURE
  if ($env:PROCESSOR_ARCHITEW6432) { $cpu = $env:PROCESSOR_ARCHITEW6432 }
  switch ($cpu) {
@NODE_TARGETS@
    default { throw "Unsupported Windows CPU architecture." }
  }
  $runtime = Join-Path $root "runtime\windows-$arch"
  $installed = Join-Path $runtime $version
  $runtimePath = Join-Path $installed "node.exe"
  $npmPath = Join-Path $installed "node_modules\npm\bin\npm-cli.js"
  New-Item -Force -ItemType Directory $runtime | Out-Null
  if (!(Test-Path -LiteralPath $runtimePath -PathType Leaf) -or !(Test-Path -LiteralPath $npmPath -PathType Leaf)) {
    $lock = Join-Path $runtime "$version.lock"
    $guard = $null
    $deadline = [DateTime]::UtcNow.AddMinutes(3)
    while ($null -eq $guard) {
      try { $guard = [IO.File]::Open($lock, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) }
      catch [IO.IOException] {
        if ([DateTime]::UtcNow -ge $deadline) { throw "Another Node.js installation is running." }
        Start-Sleep -Milliseconds 500
      }
    }
    $stage = $null
    try {
      if (!(Test-Path -LiteralPath $runtimePath -PathType Leaf) -or !(Test-Path -LiteralPath $npmPath -PathType Leaf)) {
        $stage = Join-Path $runtime ([Guid]::NewGuid().ToString("N"))
        New-Item -ItemType Directory $stage | Out-Null
        $archive = Join-Path $stage "node.zip"
        Write-Host "Installing a verified private Node.js runtime..."
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $archive -MaximumRedirection 0 -TimeoutSec 180
        if ((Get-Item -LiteralPath $archive).Length -ne $bytes -or (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ine $hash) {
          throw "Node.js download checksum or size mismatch."
        }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $extract = Join-Path $stage "package"
        [IO.Compression.ZipFile]::ExtractToDirectory($archive,$extract)
        $candidate = Join-Path $extract "node-v$version-win-$arch"
        $candidateNode = Join-Path $candidate "node.exe"
        if ((& $candidateNode -p 'process.version') -cne "v$version" -or !(Test-Path -LiteralPath (Join-Path $candidate "node_modules\npm\bin\npm-cli.js"))) {
          throw "The installed Node.js runtime failed its self-test."
        }
        Move-Item -LiteralPath $candidate -Destination $installed
      }
    } finally {
      if ($stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
      $guard.Dispose()
    }
  }
}
$previousPath = $env:PATH
$previousProject = $env:MOTHERSHIP_BOOTSTRAP_PROJECT
try {
  $env:PATH = (Split-Path $runtimePath) + ";" + $env:PATH
  if ($Action -eq "pair") { $env:MOTHERSHIP_BOOTSTRAP_PROJECT = $project }
  # Node's native argument parser on Windows PowerShell 5.1 is sensitive to script whitespace and quotes.
  $evaluate = "import('data:text/javascript;base64,@INSTALLER_BASE64@')"
  $Code | & $runtimePath --input-type=module --eval $evaluate -- $root $npmPath $Platform $Action $Workbench $Pairing
  if ($LASTEXITCODE -ne 0) { throw "Local workbench setup or launch did not complete." }
} finally {
  $env:PATH = $previousPath
  $env:MOTHERSHIP_BOOTSTRAP_PROJECT = $previousProject
}
