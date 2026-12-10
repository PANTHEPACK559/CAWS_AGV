@echo off
setlocal
set "PYTHONUTF8=1"
title Thesis Workbench

where py.exe >nul 2>nul
if not errorlevel 1 (
  py -3 -c "import sys; raise SystemExit(sys.version_info < (3,10))" >nul 2>nul
  if not errorlevel 1 goto use_py
)

where python.exe >nul 2>nul
if not errorlevel 1 (
  python.exe -c "import sys; raise SystemExit(sys.version_info < (3,10))" >nul 2>nul
  if not errorlevel 1 goto use_python
)

for /f "delims=" %%P in ('powershell.exe -NoProfile -Command "$version = [version]'0.0.0.0'; $path = $null; $apps = Get-AppxPackage -Name 'OpenAI.CodexPrimaryRuntime.*' -ErrorAction SilentlyContinue; foreach ($app in $apps) { if ($app.Version -gt $version) { $candidate = Join-Path $app.InstallLocation 'dependencies/python/python.exe'; if (Test-Path -LiteralPath $candidate) { $version = $app.Version; $path = $candidate } } }; if ($path) { $path }"') do set "WORKBENCH_PYTHON=%%P"
if defined WORKBENCH_PYTHON goto use_bundled

echo Python 3.10 or later could not be found.
echo Install Python, or open index.html for local browser storage.
pause
exit /b 1

:use_py
py -3 "%~dp0server.py" %*
goto finish

:use_python
python.exe "%~dp0server.py" %*
goto finish

:use_bundled
"%WORKBENCH_PYTHON%" "%~dp0server.py" %*
goto finish

:finish
if errorlevel 1 (
  echo The workbench could not start. Review the message above.
  pause
  exit /b 1
)
exit /b 0
