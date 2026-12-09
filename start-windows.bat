@echo off
cd /d "%~dp0"
rem The Windows download includes Node.js in the "node" folder; otherwise use the installed one.
set "NODE=node"
if exist "%~dp0node\node.exe" set "NODE=%~dp0node\node.exe"
if not "%NODE%"=="node" goto havenode
where node >nul 2>nul || (echo Node.js is not installed. Get the LTS version from https://nodejs.org and run this again, or download the Windows version of the app that includes it. & pause & exit /b 1)
:havenode
rem Open Strategy Lab in their own app window (no tabs or address bar). Chrome and Edge remember the
rem size and position of that window for next time. Set APPWINDOW=0 to open a normal browser tab instead.
set APPWINDOW=1
rem Chrome remembers that position by host and path but not by port, so http://localhost:8790 would share
rem Desktop Charts' window (http://localhost:8787). The /index.html path gives Strategy Lab a window of its own.
set URL=http://localhost:8790/index.html
set BROWSER=
rem If you installed Strategy Lab as an app (browser menu -> Install), open that instead, 2 seconds after the server starts.
set "LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Chrome Apps\Strategy Lab.lnk"
if not exist "%LNK%" set "LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Strategy Lab.lnk"
if exist "%LNK%" goto installed
if not "%APPWINDOW%"=="1" goto open
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "BROWSER=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "BROWSER=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "BROWSER=%LocalAppData%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "BROWSER=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not defined BROWSER if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "BROWSER=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
:open
if defined BROWSER (start "" "%BROWSER%" --app=%URL%) else start "" %URL%
goto server
:installed
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process -FilePath $env:LNK"
:server
"%NODE%" server.js
pause
