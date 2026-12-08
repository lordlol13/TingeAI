@echo off
setlocal
pushd "%~dp0"

set "PORT=%~1"
if "%PORT%"=="" set "PORT=8787"

if exist "%~dp0.toolchain\env.bat" (
    call "%~dp0.toolchain\env.bat"
)

echo Building TingeAI / Argon Wallet Server (no-default-features)...
cargo build -p argon-core --no-default-features --bin argon_wallet_server
if errorlevel 1 (
    echo Build failed. Please verify Rust toolchain in .toolchain\env.bat or PATH.
    popd
    exit /b 1
)

echo Starting TingeAI Wallet Server (ArgonCore Rust Engine) on http://127.0.0.1:%PORT% ...
start "" /b powershell -NoProfile -Command "Start-Sleep -Milliseconds 700; Start-Process 'http://127.0.0.1:%PORT%'"
cargo run -p argon-core --no-default-features --bin argon_wallet_server -- --port %PORT%

popd
endlocal
