@echo off
cd /d "%~dp0"
if not exist node_modules (
  call npm ci
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
echo.
echo Quincena - Ser Humano
echo Abrir http://127.0.0.1:3001 en el navegador.
echo Mantener esta ventana abierta durante el uso.
echo.
call npm run dev
pause
