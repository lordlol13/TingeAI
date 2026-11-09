@echo off
setlocal
call "%~dp0.toolchain\env.bat"
echo Starting TingeAI Figma Wallet Server (ArgonCore Rust Engine) on http://127.0.0.1:8787 ...
start "" "http://127.0.0.1:8787"
cargo run --bin argon_wallet_server -- --port 8787
