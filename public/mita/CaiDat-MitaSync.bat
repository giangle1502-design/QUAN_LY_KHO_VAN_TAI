@echo off
title Cai dat dong bo cham cong MITA Pro
cd /d "%~dp0"
echo Dang cai lich tu dong bo cham cong MITA Pro len App Nhan su...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0MitaSync.ps1" -Install
echo.
echo Xong. Xem ket qua o tren (hoac file MitaSync.log trong thu muc nay).
pause
