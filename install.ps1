# Installs PDF editor on Windows 10 or 11, or brings it up to date:
#   irm https://raw.githubusercontent.com/AbeSoll/pdf-editor/main/install.ps1 | iex
#
# It gets two things: the program from this project, and Electron, the window it runs in, from the makers of Electron.
# Everything goes into your own user folder, so no administrator is needed.
# For trying out changes, the variable PDF_EDITOR_FROM can name a "program" folder on this computer.
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $code = 'https://github.com/AbeSoll/pdf-editor/archive/refs/heads/main.zip'
  $place = Join-Path $env:LOCALAPPDATA 'Programs\PDF editor'
  $new = "$place.new"
  $old = "$place.old"
  $exe = Join-Path $place 'PDF editor.exe'
  $temp = Join-Path ([IO.Path]::GetTempPath()) ('pdf-editor-' + [Guid]::NewGuid().ToString('N'))

  function Get-File([string]$address, [string]$file) {
    # Windows brings curl along. It shows how far the download is, on a channel that some windows take for errors.
    $ErrorActionPreference = 'Continue'
    $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
    if (Test-Path $curl) {
      & $curl -fL --retry 3 --progress-bar -o $file $address
      if ($LASTEXITCODE -eq 0) { return }
    }
    try { Invoke-WebRequest -Uri $address -OutFile $file -UseBasicParsing -ErrorAction Stop }
    catch { throw "The download did not work. Check your internet connection. ($($_.Exception.Message))" }
  }
  function Open-Zip([string]$file, [string]$folder) { [IO.Compression.ZipFile]::ExtractToDirectory($file, $folder) }
  # A virus scanner may still be looking at new files for a moment.
  function Move-Folder([string]$from, [string]$to) {
    for ($i = 1; ; $i++) {
      try { [IO.Directory]::Move($from, $to); return }
      catch { if ($i -ge 20) { throw "The folder `"$to`" is in use. Close PDF editor and the windows that show this folder." } }
      Start-Sleep -Milliseconds 500
    }
  }
  # The empty name is the main value of a key.
  function Set-Key([string]$key, [hashtable]$values) {
    foreach ($n in $values.Keys) { [Microsoft.Win32.Registry]::SetValue("HKEY_CURRENT_USER\Software\$key", $n, $values[$n]) }
  }

  try {
    if ([Environment]::OSVersion.Version.Major -lt 10) { throw 'PDF editor needs Windows 10 or 11.' }
    if (-not [Environment]::Is64BitOperatingSystem) { throw 'PDF editor needs a 64-bit Windows.' }
    $chip = if (($env:PROCESSOR_ARCHITEW6432, $env:PROCESSOR_ARCHITECTURE) -contains 'ARM64') { 'arm64' } else { 'x64' }
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    Add-Type -AssemblyName System.IO.Compression.FileSystem

    while (Get-Process -Name 'PDF editor' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }) {
      Read-Host 'PDF editor is open. Save your work, close it, and press Enter here' | Out-Null
    }
    New-Item -ItemType Directory -Path $temp -Force | Out-Null

    $program = $env:PDF_EDITOR_FROM
    if (-not $program) {
      Write-Host 'Getting PDF editor (1 of 2) ...'
      Get-File $code "$temp\code.zip"
      Open-Zip "$temp\code.zip" "$temp\code"
      $program = Join-Path (Get-ChildItem "$temp\code" -Directory | Select-Object -First 1).FullName 'program'
    }
    $frame = @(Get-Content (Join-Path $program 'frames.txt') | Where-Object { $_.StartsWith("win32-$chip ") })[0].Split(' ')
    Write-Host 'Getting the window it runs in (2 of 2, about 160 MB) ...'
    Get-File $frame[1] "$temp\frame.zip"
    if ((Get-FileHash "$temp\frame.zip" -Algorithm SHA256).Hash -ne $frame[2]) { throw 'The download was damaged on its way.' }

    Write-Host 'Installing ...'
    foreach ($f in $new, $old) { if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Recurse -Force } }
    New-Item -ItemType Directory -Path (Split-Path $place) -Force | Out-Null
    Open-Zip "$temp\frame.zip" $new
    Rename-Item -LiteralPath "$new\electron.exe" 'PDF editor.exe'
    Remove-Item -LiteralPath "$new\resources\default_app.asar" -Force
    Get-ChildItem "$new\locales" -Filter *.pak | Where-Object { $_.Name -ne 'en-US.pak' } | Remove-Item -Force
    New-Item -ItemType Directory -Path "$new\resources\app" -Force | Out-Null
    foreach ($f in 'main.cjs', 'preload.cjs', 'package.json', 'icon.ico', 'page') { Copy-Item (Join-Path $program $f) "$new\resources\app" -Recurse -Force }
    Copy-Item (Join-Path $program 'remove.ps1') $new -Force
    $first = -not (Test-Path -LiteralPath $exe)
    # The old one is only taken away when the new one is in its place.
    if (Test-Path -LiteralPath $place) { Move-Folder $place $old }
    try { Move-Folder $new $place } catch { if (Test-Path -LiteralPath $old) { Move-Folder $old $place }; throw }
    if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue }

    # "Open with" for PDF files. The program that opens them with a double click stays the one you have now.
    $icon = "$place\resources\app\icon.ico"
    $open = "`"$exe`" `"%1`""
    $about = 'Change the words, pictures and pages of any PDF'
    Set-Key 'Classes\PDFeditor.Document' @{ '' = 'PDF'; FriendlyTypeName = 'PDF' }
    Set-Key 'Classes\PDFeditor.Document\DefaultIcon' @{ '' = $icon }
    Set-Key 'Classes\PDFeditor.Document\Application' @{ ApplicationName = 'PDF editor'; ApplicationIcon = $icon; ApplicationDescription = $about }
    Set-Key 'Classes\PDFeditor.Document\shell\open\command' @{ '' = $open }
    Set-Key 'Classes\.pdf\OpenWithProgids' @{ 'PDFeditor.Document' = '' }
    Set-Key 'Classes\Applications\PDF editor.exe' @{ FriendlyAppName = 'PDF editor' }
    Set-Key 'Classes\Applications\PDF editor.exe\DefaultIcon' @{ '' = $icon }
    Set-Key 'Classes\Applications\PDF editor.exe\SupportedTypes' @{ '.pdf' = '' }
    Set-Key 'Classes\Applications\PDF editor.exe\shell\open\command' @{ '' = $open }
    Set-Key 'PDF editor\Capabilities' @{ ApplicationName = 'PDF editor'; ApplicationIcon = $icon; ApplicationDescription = $about }
    Set-Key 'PDF editor\Capabilities\FileAssociations' @{ '.pdf' = 'PDFeditor.Document' }
    Set-Key 'RegisteredApplications' @{ 'PDF editor' = 'Software\PDF editor\Capabilities' }
    # The entry under Settings, Apps, where it can be removed again.
    Set-Key 'Microsoft\Windows\CurrentVersion\Uninstall\PDF editor' @{
      DisplayName = 'PDF editor'; DisplayIcon = $icon; InstallLocation = $place; URLInfoAbout = 'https://github.com/AbeSoll/pdf-editor'
      DisplayVersion = (Get-Content "$place\resources\app\package.json" -Raw | ConvertFrom-Json).version
      UninstallString = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$place\remove.ps1`""
      EstimatedSize = [int]((Get-ChildItem -LiteralPath $place -Recurse -File | Measure-Object Length -Sum).Sum / 1KB); NoModify = 1; NoRepair = 1
    }

    Write-Host ''
    if ($first) {
      # The program itself puts its icon on the desktop and in the start menu.
      Start-Process -FilePath $exe -ArgumentList '--make-links'
      Write-Host 'Done. PDF editor is on your desktop and in your start menu. It opens now.' -ForegroundColor Green
    } else {
      Start-Process -FilePath $exe
      Write-Host 'Done. PDF editor is up to date. It opens now.' -ForegroundColor Green
    }
  } catch {
    Write-Host ''
    Write-Host "PDF editor could not be installed: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host 'Your files are not touched. You can run the same line again.'
  } finally {
    foreach ($f in $temp, $new) { if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Recurse -Force -ErrorAction SilentlyContinue } }
  }
}
