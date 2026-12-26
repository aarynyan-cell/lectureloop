@echo off
cd /d "%~dp0"
if not exist .speaker-venv\Scripts\python.exe py -3 -m venv .speaker-venv
.speaker-venv\Scripts\python.exe -c "import sherpa_onnx, numpy, imageio_ffmpeg" >nul 2>nul
if errorlevel 1 .speaker-venv\Scripts\python.exe -m pip install -r local-speakers\requirements.txt
if errorlevel 1 goto failed
.speaker-venv\Scripts\python.exe local-speakers\setup.py
if errorlevel 1 goto failed
.speaker-venv\Scripts\python.exe local-speakers\server.py
:failed
pause
