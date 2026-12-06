@echo off
setlocal EnableExtensions

if "%~1"=="" (
  echo Usage: convert_demo_to_mp4.cmd "demo-recordings\gesture-demo-YYYYMMDD-HHMMSS.webm"
  echo Converts one user-recorded WebM to an H.264 MP4, then verifies it with ffprobe.
  exit /b 2
)
where ffmpeg >nul 2>nul
if errorlevel 1 (
  echo ERROR: ffmpeg was not found on PATH. Install FFmpeg for Windows, then retry.
  exit /b 3
)
where ffprobe >nul 2>nul
if errorlevel 1 (
  echo ERROR: ffprobe was not found on PATH. Install FFmpeg for Windows, then retry.
  exit /b 3
)
if not exist "%~f1" (
  echo ERROR: input file does not exist: "%~f1"
  exit /b 4
)

set "INPUT=%~f1"
set "OUTPUT=%~dpn1.mp4"
if exist "%OUTPUT%" (
  echo ERROR: output already exists; it will not be overwritten: "%OUTPUT%"
  exit /b 5
)

echo Converting to "%OUTPUT%" ...
ffmpeg -hide_banner -loglevel warning -i "%INPUT%" -map 0:v:0 -an -c:v libx264 -preset medium -crf 20 -pix_fmt yuv420p -movflags +faststart "%OUTPUT%"
if errorlevel 1 (
  echo ERROR: conversion failed. The original WebM was kept unchanged.
  exit /b 6
)

python "%~dp0qa\verify_demo_video.py" "%OUTPUT%"
if errorlevel 1 (
  echo ERROR: MP4 was created but did not pass the mechanical ffprobe checks.
  exit /b 7
)
echo OK: keep the original WebM together with the verified MP4 and the filled real-demo trial record.
