@echo off
cd /d "%~dp0"
where python >nul 2>nul || where py >nul 2>nul || (echo Python is not installed or not on PATH. Install from python.org and tick "Add to PATH". & pause & exit /b 1)

echo Stopping any older copy of the server on port 8010...
for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":8010" ^| findstr "LISTENING"') do taskkill /f /pid %%a >nul 2>nul

if not exist .venv ( python -m venv .venv || py -m venv .venv )
call .venv\Scripts\activate
echo Installing required packages...
python -m pip install --upgrade pip
python -m pip install fastapi "uvicorn[standard]" python-multipart pymupdf pikepdf pillow
if errorlevel 1 ( echo. & echo REQUIRED PACKAGE INSTALL FAILED - see errors above. & pause & exit /b 1 )
echo Installing optional packages (OCR, PDF to Word) - failures here are OK...
python -m pip install pdf2docx
python -m pip install ocrmypdf
echo.
echo Starting server. Browser opens in 4 seconds. KEEP THIS WINDOW OPEN.
start "" cmd /c "timeout /t 4 >nul & start http://127.0.0.1:8010"
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8010 --reload
echo.
echo SERVER STOPPED - read the error above.
pause
