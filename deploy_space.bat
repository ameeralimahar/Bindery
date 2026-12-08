@echo off
rem Deploys the Bindery website to a free Hugging Face STATIC Space (no server needed).
if not "%~1"=="inner" ( cmd /k ""%~f0" inner" & exit /b )
cd /d "%~dp0"
title Deploy Bindery to Hugging Face

echo === Step 0: checking tools ===
python --version || ( echo [FAILED] Python not found. & goto :end )
python -m pip install -q -U huggingface_hub || ( echo [FAILED] Could not install huggingface_hub. & goto :end )
call hf --version || ( echo [FAILED] The hf command is not available. Close this window, open a new one, run again. & goto :end )
echo [OK] tools ready
echo.

echo === Step 1: log in with an access token ===
echo A browser page opens. Sign in, name the token anything, tick "Write" under Repositories,
echo click Create token and copy it. Then return here.
start "" "https://huggingface.co/settings/tokens/new?tokenType=write"
echo.
set /p HFTOKEN=Paste the token here and press Enter:
call hf auth login --token %HFTOKEN% || ( echo [FAILED] Login failed - check the token. & goto :end )
echo [OK] logged in
echo.

set HFUSER=
for /f "tokens=*" %%u in ('hf auth whoami --format quiet 2^>nul') do set HFUSER=%%u
if "%HFUSER%"=="" set /p HFUSER=Type your Hugging Face username:
set SPACE=%HFUSER%/bindery
echo Using Space: %SPACE%
echo.

echo === Step 2: create the Space (static, free) ===
call hf repos create %SPACE% --type space --sdk static --public
echo (If it says the repo already exists, that is fine.)
echo.

echo === Step 3: upload the website ===
call hf upload %SPACE% .\frontend . --repo-type space --exclude "404.html" --commit-message "Deploy Bindery" || ( echo [FAILED] Upload failed - read the error above. & goto :end )
echo [OK] uploaded
echo.
echo ================= SUCCESS =================
echo Space page: https://huggingface.co/spaces/%SPACE%
echo Live site:  https://%HFUSER%-bindery.static.hf.space
echo A static Space is live within a minute or two.

:end
echo.
echo This window stays open. Close it when you are done reading.
