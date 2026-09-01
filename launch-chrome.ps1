#requires -Version 5.1
<#
.SYNOPSIS
  Запуск Chrome через mitmproxy БЕЗ установки CA-сертификата в систему
  (аналог launch-chrome.sh для Windows, PowerShell 5.1+).

.DESCRIPTION
  Скрипт повторяет логику ./launch-chrome.sh:
  1. Достаёт актуальный CA-сертификат из работающего контейнера (или из
     ./mitmproxy-ca-cert.pem рядом со скриптом).
  2. Вычисляет отпечаток публичного ключа (SPKI, SHA-256, base64) — через
     openssl (обычно доступен вместе с Git for Windows) либо средствами
     .NET в PowerShell 7.
  3. Запускает Chrome с флагом
       --ignore-certificate-errors-spki-list=<отпечаток>
     так что браузер доверяет ТОЛЬКО нашему mitmproxy-CA. Ставить сертификат
     в «Доверенные корневые центры» (certlm) не нужно.

  Профиль браузера постоянный и переживает перезагрузку.

  Использование:
    .\launch-chrome.ps1                       # пустое окно через прокси
    .\launch-chrome.ps1 https://example.com   # сразу открыть сайт

  Если система не разрешает запуск скриптов:
    powershell -ExecutionPolicy Bypass -File .\launch-chrome.ps1 https://example.com

  Переменные окружения (необязательно):
    PROXY_PORT           порт прокси на хосте (по умолчанию 8887)
    MITM_CONTAINER       имя контейнера mitmproxy (по умолчанию wsi-mitmproxy)
    WSI_CHROME_PROFILE   каталог профиля Chrome (по умолчанию %USERPROFILE%\.wsi-chrome)
    CHROME               путь к бинарнику Chrome (если автоопределение не сработало)
    OPENSSL              путь к openssl.exe (если его нет в PATH)
#>

param(
    [Parameter(Position = 0)]
    [string]$StartUrl = ""
)

$ErrorActionPreference = "Stop"

$ProxyHost = "127.0.0.1"
$ProxyPort = if ($env:PROXY_PORT) { $env:PROXY_PORT } else { "8887" }
$Container = if ($env:MITM_CONTAINER) { $env:MITM_CONTAINER } else { "wsi-mitmproxy" }
$ProfileDir = if ($env:WSI_CHROME_PROFILE) { $env:WSI_CHROME_PROFILE } else { Join-Path $HOME ".wsi-chrome" }

# --- Вспомогательные пути ---------------------------------------------------
$TmpDir = Join-Path $env:TEMP ("wsi-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TmpDir -Force | Out-Null
$CaPem = Join-Path $TmpDir "mitmproxy-ca-cert.pem"
$PubPem = Join-Path $TmpDir "ca-pub.pem"
$PubDer = Join-Path $TmpDir "ca-pub.der"

function Fail([string]$Message) {
    Write-Host ("✗ " + $Message) -ForegroundColor Red
    exit 1
}

# --- 1. Получаем актуальный CA-сертификат ----------------------------------
$GotCa = $false
try {
    docker cp "${Container}:/home/mitmproxy/.mitmproxy/mitmproxy-ca-cert.pem" $CaPem 2>$null
    if ($LASTEXITCODE -eq 0 -and (Test-Path $CaPem)) {
        $GotCa = $true  # взяли CA прямо из контейнера — самый надёжный источник
    }
}
catch {
    $GotCa = $false
}

if (-not $GotCa) {
    $ScriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
    $LocalCa = Join-Path $ScriptDir "mitmproxy-ca-cert.pem"
    if (Test-Path $LocalCa) {
        Copy-Item $LocalCa $CaPem
        $GotCa = $true
    }
}

if (-not $GotCa) {
    Fail ("Не удалось получить CA: контейнер '$Container' не запущен и нет ./mitmproxy-ca-cert.pem. Запустите прокси:  docker compose up -d")
}

# --- 2. Вычисляем SPKI SHA-256 (base64) — то, что понимает Chrome ----------
$Spki = $null

# Вариант А: через openssl (есть у большинства вместе с Git for Windows).
$OpenSslExe = $null
if ($env:OPENSSL -and (Test-Path $env:OPENSSL)) {
    $OpenSslExe = $env:OPENSSL
}
else {
    $cmd = Get-Command openssl -ErrorAction SilentlyContinue
    if ($cmd) {
        $OpenSslExe = $cmd.Source
    }
    else {
        foreach ($Candidate in @(
                "$env:ProgramFiles\Git\usr\bin\openssl.exe",
                "${env:ProgramFiles(x86)}\Git\usr\bin\openssl.exe",
                "$env:LocalAppData\Programs\Git\usr\bin\openssl.exe"
            )) {
            if (Test-Path $Candidate) { $OpenSslExe = $Candidate; break }
        }
    }
}

if ($OpenSslExe) {
    try {
        & $OpenSslExe x509 -in $CaPem -pubkey -noout -out $PubPem 2>$null
        & $OpenSslExe pkey -pubin -in $PubPem -outform DER -out $PubDer 2>$null
        if ((Test-Path $PubDer) -and (Get-Item $PubDer).Length -gt 0) {
            $Sha = [System.Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($PubDer))
            $Spki = [Convert]::ToBase64String($Sha)
        }
    }
    catch {
        $Spki = $null
    }
}

# Вариант Б: средствами .NET (работает в PowerShell 7 / pwsh).
if (-not $Spki) {
    try {
        $Cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($CaPem)
        $Rsa = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPublicKey($Cert)
        $SpkiBytes = $Rsa.ExportSubjectPublicKeyInfo()
        $Spki = [Convert]::ToBase64String([System.Security.Cryptography.SHA256]::Create().ComputeHash($SpkiBytes))
    }
    catch {
        $Spki = $null  # .NET Framework (Windows PowerShell 5.1) не имеет ExportSubjectPublicKeyInfo
    }
}

if (-not $Spki) {
    Fail ("Не удалось вычислить отпечаток публичного ключа CA. Установите один из вариантов: 1) Git for Windows (принесёт openssl.exe), 2) PowerShell 7 (pwsh), либо укажите путь вручную: `$env:OPENSSL='C:\path\openssl.exe'")
}

# --- 3. Находим Chrome ------------------------------------------------------
$ChromeExe = $null
if ($env:CHROME -and (Test-Path $env:CHROME)) {
    $ChromeExe = $env:CHROME
}
else {
    foreach ($Candidate in @(
            "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
            "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
            "$env:LocalAppData\Google\Chrome\Application\chrome.exe"
        )) {
        if (Test-Path $Candidate) { $ChromeExe = $Candidate; break }
    }
}

if (-not $ChromeExe) {
    Fail "Google Chrome не найден. Укажите путь: `$env:CHROME='C:\path\to\chrome.exe'; .\launch-chrome.ps1"
}

New-Item -ItemType Directory -Path $ProfileDir -Force | Out-Null

Write-Host ("Прокси:   http://" + $ProxyHost + ":" + $ProxyPort)
Write-Host ("Профиль:  " + $ProfileDir + "  (постоянный, переживает перезагрузку)")
Write-Host ("CA SPKI:  " + $Spki)
Write-Host ""
Write-Host "Запускаю Chrome через прокси..."
Write-Host "(предупреждение Chrome о флаге вверху окна — норма, игнорируйте)"

$ChromeArgs = @(
    "--proxy-server=http://${ProxyHost}:${ProxyPort}",
    "--ignore-certificate-errors-spki-list=$Spki",
    "--user-data-dir=$ProfileDir",
    "--no-first-run",
    "--no-default-browser-check"
)
if ($StartUrl) { $ChromeArgs += $StartUrl }

$Process = Start-Process -FilePath $ChromeExe -ArgumentList $ChromeArgs -PassThru
Write-Host ("Chrome запущен (PID: " + $Process.Id + "). Это окно можно закрыть.")

# --- 4. Прогреваем соединение (если указан URL) -----------------------------
# Cloudflare/WAF может отклонить первый запрос от нового клиента; один тихий
# запрос через прокси решает проблему. Используем штатный curl.exe Windows.
if ($StartUrl) {
    $CurlExe = $null
    $cmd = Get-Command curl.exe -ErrorAction SilentlyContinue
    if ($cmd) { $CurlExe = $cmd.Source }

    if ($CurlExe -and ($StartUrl -match '^https?://([^/]+)')) {
        $Domain = $Matches[1]
        try {
            & $CurlExe -s --proxy ("http://" + $ProxyHost + ":" + $ProxyPort) `
                --cacert $CaPem -o NUL: ("https://" + $Domain + "/") 2>$null
        }
        catch {
            # прогрев не критичен — молча пропускаем
        }
    }
}

# --- Убираем временные файлы ------------------------------------------------
try {
    Remove-Item -Path $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
catch {
    # временные файлы в %TEMP% — не критично
}
