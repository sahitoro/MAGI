@echo off
rem Publishes the running MAGI to your tailnet only (HTTPS) and shows a pairing QR code.
rem Port 443 is used by another service on this PC, so MAGI uses 8443. Funnel is not used.
rem To stop publishing:  tailscale serve --https=8443 off
call "%~dp0magi-cli.cmd" pair --tailscale --tailscale-serve-port 8443 --label phone
pause
