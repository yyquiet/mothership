@echo off
setlocal DisableDelayedExpansion
set "MS_MANAGER_FILE=%~f0"
set "MS_MANAGER_LANGUAGE=@WORKBENCH_LANGUAGE@"
if "%MS_MANAGER_LANGUAGE%"=="zh-CN" set "LC_ALL=zh-CN"
if "%MS_MANAGER_LANGUAGE%"=="en-US" set "LC_ALL=en-US"
rem Dot-source so the handler can print the bootstrap's localized $failure without exposing exceptions.
rem Keep the cmd prefix ASCII on every code page, including the UTF-8 fallback for a damaged file.
powershell.exe -NoProfile -Command "$failure='Unable to open the workbench manager.'; if ($env:MS_MANAGER_LANGUAGE -eq 'zh-CN') {$failure=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('5peg5rOV5omT5byA5bel5L2c5Y+w566h55CG6ISa5pys44CC'))}; try { Set-StrictMode -Version Latest; $text=[IO.File]::ReadAllText($env:MS_MANAGER_FILE,[Text.Encoding]::UTF8); . ([ScriptBlock]::Create(($text -split '(?m)^# BEGIN POWERSHELL\r?\n',2)[1])) } catch { if ([Console]::IsErrorRedirected) {[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)}; [Console]::Error.WriteLine($failure); exit 1 }"
if errorlevel 1 (
  pause
  exit /b 1
)
exit /b 0
# BEGIN POWERSHELL
@RUNTIME@
# MS_INPUT=@WORKBENCH_PAYLOAD@
# MS_INSTALLER=@INSTALLER_BASE64@
$env:LC_MESSAGES = $language
$env:PATH = (Split-Path $runtimePath) + ";" + $env:PATH
$evaluate = "import('data:text/javascript;base64,@LOADER_BASE64@').then(m=>m.start())"
& $runtimePath --input-type=module --eval $evaluate -- $root $npmPath $env:MS_MANAGER_FILE
exit $LASTEXITCODE
