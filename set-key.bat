@echo off
rem Saves your Anthropic API key into the .env file in this folder, so you never have to open .env yourself.
rem The key stays on this computer: it is only written to .env, which is never uploaded.
cd /d "%~dp0"
echo.
echo   badgerbox: set your Anthropic API key
echo.
echo   1. copy the key from the API keys page of the Claude Console
echo   2. right-click in this window to paste it, then press Enter
echo.
set "KEY="
set /p "KEY=  key: "
if "%KEY%"=="" (
  echo.
  echo   nothing was pasted, so nothing changed.
  pause
  exit /b
)
if exist .env (
  findstr /v /b /c:"ANTHROPIC_API_KEY=" .env > .env.new
) else (
  type nul > .env.new
)
>> .env.new echo ANTHROPIC_API_KEY=%KEY%
move /y .env.new .env > nul
echo.
echo   saved. now close the badgerbox server window if it is open, and start badgerbox again.
echo   the server window will say "key check: OK" when the key works.
echo.
pause
