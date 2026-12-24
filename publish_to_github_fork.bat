@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

echo === Відправка всіх змінених файлів у форк https://github.com/Bunnyx1x456/voice-over-translation ===

where git >nul 2>nul
if %errorlevel% neq 0 (
    echo [Помилка] Git не знайдено. Встановіть Git з https://git-scm.com/
    pause
    exit /b 1
)

if not exist ".git" (
    git init
    git branch -M master
)

git remote remove origin >nul 2>nul
git remote add origin https://github.com/Bunnyx1x456/voice-over-translation.git

git add -A
git commit -m "feat: 3-stage Lip-Sync fallback, auto gender multi-voice (3+ speakers), and 24h+ hourly segmented translation"
git push -u origin master --force

echo.
echo === Готово! Усі файли успішно завантажено на https://github.com/Bunnyx1x456/voice-over-translation ===
pause
