param(
  [string]$Action,
  [string]$Platform,
  [string]$Workbench,
  [string]$Pairing,
  [string]$Code
)
$ErrorActionPreference = "Stop"
# The installed CLI handles native exit codes and prints one localized diagnostic.
$PSNativeCommandUseErrorActionPreference = $false
# Windows PowerShell 5.1 redraws a verbose transfer panel for each download chunk.
$ProgressPreference = "SilentlyContinue"
Set-StrictMode -Version Latest
$language = @($env:LC_ALL, $env:LC_MESSAGES, $env:LANG, (Get-UICulture).Name) | Where-Object { $_ } | Select-Object -First 1
function Message([string]$Zh, [string]$En) {
  if ($language -match '^en($|[-_.@])') { return $En }
  return $Zh
}
# Never rethrow a provider exception, which may contain paths, a URL or command arguments.
$failure = Message "启动器参数无效。请重新复制完整命令。" "Invalid launcher arguments. Copy the complete command again."
trap {
  if ($PSCommandPath) {
    [Console]::Error.WriteLine($failure)
    exit 1
  }
  throw $failure
}
# BEGIN COMMAND ARGUMENTS
$idPattern = '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\z'
if ($args.Count -or $Action -cnotin @("pair", "resume", "stop", "status", "toggle-autostart")) { throw $failure }
if ($Platform -cnotmatch '^https?://[a-z0-9.-]+(:[0-9]{1,5})?\z') { $failure = Message "平台地址无效。" "Invalid platform origin."; throw $failure }
if ($Workbench -cnotmatch $idPattern) { $failure = Message "工作台 ID 无效。" "Invalid workbench ID."; throw $failure }
if ($Action -eq "pair") {
  if ($Pairing -cnotmatch $idPattern -or $Code -cnotmatch '^[A-Za-z0-9_-]{43}\z') {
    $failure = Message "配对参数无效。请重新复制配对命令。" "Invalid pairing parameters. Copy the pairing command again."; throw $failure
  }
  $failure = Message "项目目录不可用。请选择现有目录。" "Project directory unavailable. Choose an existing directory."
  $current = (Get-Location).ProviderPath
  $project = Read-Host (Message "项目目录 [$current]" "Project directory [$current]")
  if (!$project) { $project = $current }
  $project = (Get-Item -LiteralPath $project).FullName
  if (!(Test-Path -LiteralPath $project -PathType Container)) { throw $failure }
}

# END COMMAND ARGUMENTS
$failure = Message "无法设置工作台目录。请检查本机权限。" "Cannot prepare the workspace directory. Check local permissions."
$root = Join-Path $env:LOCALAPPDATA "Mothership\LocalWorkbenches"
if ($env:MOTHERSHIP_LOCAL_WORKBENCH_ROOT) {
  if (![IO.Path]::IsPathRooted($env:MOTHERSHIP_LOCAL_WORKBENCH_ROOT)) { $failure = Message "数据目录必须使用绝对路径。" "The data root must be an absolute path."; throw $failure }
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
$failure = Message "无法安装 Node.js。请检查目录权限和磁盘空间。" "Cannot install Node.js. Check permissions and disk space."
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
    default { $failure = Message "不支持此 Windows 处理器架构。" "Unsupported Windows CPU architecture."; throw $failure }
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
        if ([DateTime]::UtcNow -ge $deadline) { $failure = Message "已有 Node.js 安装正在进行，请稍后重试。" "Another Node.js installation is running."; throw $failure }
        Start-Sleep -Milliseconds 500
      }
    }
    $stage = $null
    try {
      if (!(Test-Path -LiteralPath $runtimePath -PathType Leaf) -or !(Test-Path -LiteralPath $npmPath -PathType Leaf)) {
        $stage = Join-Path $runtime ([Guid]::NewGuid().ToString("N"))
        New-Item -ItemType Directory $stage | Out-Null
        $archive = Join-Path $stage "node.zip"
        [Console]::Error.WriteLine((Message "正在安装经校验的专用 Node.js 运行环境…" "Installing a verified private Node.js runtime..."))
        $failure = Message "无法下载 Node.js。请检查网络。" "Cannot download Node.js. Check your network."
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $archive -MaximumRedirection 0 -TimeoutSec 180
        if ((Get-Item -LiteralPath $archive).Length -ne $bytes -or (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ine $hash) {
          $failure = Message "Node.js 下载摘要或大小不符。" "Node.js download checksum or size mismatch."; throw $failure
        }
        $failure = Message "无法解压 Node.js。请检查磁盘空间。" "Cannot extract Node.js. Check disk space."
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $extract = Join-Path $stage "package"
        [IO.Compression.ZipFile]::ExtractToDirectory($archive,$extract)
        $candidate = Join-Path $extract "node-v$version-win-$arch"
        $candidateNode = Join-Path $candidate "node.exe"
        if ((& $candidateNode -p 'process.version') -cne "v$version" -or !(Test-Path -LiteralPath (Join-Path $candidate "node_modules\npm\bin\npm-cli.js"))) {
          $failure = Message "Node.js 自检失败。" "The installed Node.js runtime failed its self-test."; throw $failure
        }
        $failure = Message "无法保存专用 Node.js 运行环境。" "Cannot save the private Node.js runtime."
        Move-Item -LiteralPath $candidate -Destination $installed
      }
    } finally {
      if ($stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
      $guard.Dispose()
    }
  }
}
# START COMMAND
$failure = Message "无法运行启动器。请重新执行控制台命令。" "Cannot start the launcher. Retry the console command."
$previousPath = $env:PATH
$previousMessages = $env:LC_MESSAGES
$previousProject = $env:MOTHERSHIP_BOOTSTRAP_PROJECT
try {
  if (!$previousMessages) { $env:LC_MESSAGES = $language }
  $env:PATH = (Split-Path $runtimePath) + ";" + $env:PATH
  if ($Action -eq "pair") { $env:MOTHERSHIP_BOOTSTRAP_PROJECT = $project }
  # Node's native argument parser on Windows PowerShell 5.1 is sensitive to script whitespace and quotes.
  $evaluate = "import('data:text/javascript;base64,@INSTALLER_BASE64@').then(m=>m.bootstrap())"
  $Code | & $runtimePath --input-type=module --eval $evaluate -- $root $npmPath $Platform $Action $Workbench $Pairing
  if ($LASTEXITCODE -ne 0) {
    # An interactive ScriptBlock must never exit the user's PowerShell process.
    if ($PSCommandPath) { exit 1 }
    return
  }
} finally {
  $env:LC_MESSAGES = $previousMessages
  $env:PATH = $previousPath
  $env:MOTHERSHIP_BOOTSTRAP_PROJECT = $previousProject
}
