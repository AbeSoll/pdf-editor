# Takes PDF editor off this computer again. Windows runs this from Settings, Apps. Your PDF files stay where they are.
$ErrorActionPreference = 'Stop'
$place = Join-Path $env:LOCALAPPDATA 'Programs\PDF editor'
$exe = Join-Path $place 'PDF editor.exe'
$old = "$place.old"
# A virus scanner may still be looking at a file for a moment, so this tries more than once.
function Remove-All([string]$folder) {
  for ($i = 1; $i -le 10 -and (Test-Path -LiteralPath $folder); $i++) {
    if ($i -gt 1) { Start-Sleep -Milliseconds 300 }
    Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction SilentlyContinue
  }
}
try {
  while (Get-Process -Name 'PDF editor' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }) {
    Read-Host 'PDF editor is open. Save your work, close it, and press Enter here' | Out-Null
  }
  Set-Location $env:SystemRoot
  # Moving the whole folder works completely or not at all, so nothing is ever half removed.
  Remove-All $old
  if (Test-Path -LiteralPath $place) {
    try { [IO.Directory]::Move($place, $old) } catch { throw "The folder `"$place`" is in use. Close the windows that show it and try again." }
  }
  [Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs') | ForEach-Object { Remove-All (Join-Path $_ 'PDF editor.lnk') }
  'Classes\PDFeditor.Document', 'Classes\Applications\PDF editor.exe', 'PDF editor', 'Microsoft\Windows\CurrentVersion\Uninstall\PDF editor' | ForEach-Object { Remove-All "HKCU:\Software\$_" }
  Remove-ItemProperty -LiteralPath 'HKCU:\Software\Classes\.pdf\OpenWithProgids' -Name 'PDFeditor.Document' -ErrorAction SilentlyContinue
  Remove-ItemProperty -LiteralPath 'HKCU:\Software\RegisteredApplications' -Name 'PDF editor' -ErrorAction SilentlyContinue
  Remove-All $old
  Remove-All (Join-Path $env:APPDATA 'PDF editor')
  Write-Host 'PDF editor is gone. Your PDF files are still where they were.'
  Start-Sleep -Seconds 3
} catch {
  Write-Host "PDF editor could not be removed: $($_.Exception.Message)" -ForegroundColor Red
  Read-Host 'Press Enter to close this window' | Out-Null
}
