@echo off
setlocal
pushd "%~dp0"

set "PORT=%~1"
if "%PORT%"=="" set "PORT=8787"

if exist "%~dp0.toolchain\env.bat" (
    call "%~dp0.toolchain\env.bat"
) else if exist "%LOCALAPPDATA%\tingeai-tools\winlibs\mingw64\bin\x86_64-w64-mingw32-gcc.exe" (
    set "PATH=%LOCALAPPDATA%\tingeai-tools\winlibs\mingw64\bin;%LOCALAPPDATA%\tingeai-tools\perl\perl\bin;%LOCALAPPDATA%\tingeai-tools\cmake\cmake-4.4.5-windows_x86_64\bin;%PATH%"
    set "CC_x86_64_pc_windows_gnu=%LOCALAPPDATA%\tingeai-tools\winlibs\mingw64\bin\x86_64-w64-mingw32-gcc.exe"
    set "X86_64_PC_WINDOWS_GNU_OPENSSL_DIR=%LOCALAPPDATA%\tingeai-tools\openssl-mingw64"
    set "X86_64_PC_WINDOWS_GNU_OPENSSL_NO_VENDOR=1"
    set "X86_64_PC_WINDOWS_GNU_OPENSSL_STATIC=1"
)

if not exist "%~dp0ui\dist\index.html" (
    if exist "%~dp0ui\web\node_modules" (
        echo Building Tiyin Web UI ^(ui\web -^> ui\dist^)...
        pushd "%~dp0ui\web"
        call npm run build
        popd
        if errorlevel 1 exit /b 1
    )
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
