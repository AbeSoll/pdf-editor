#!/bin/sh
# Installs PDF editor on a Mac or on Linux, or brings it up to date:
#   curl -fsSL https://raw.githubusercontent.com/AbeSoll/pdf-editor/main/install.sh | sh
# Takes it off again:
#   curl -fsSL https://raw.githubusercontent.com/AbeSoll/pdf-editor/main/install.sh | sh -s -- --remove
#
# It gets two things: the program from this project, and Electron, the window it runs in, from the makers of Electron.
# For trying out changes, PDF_EDITOR_FROM can name a "program" folder on this computer.
set -eu

CODE=https://github.com/AbeSoll/pdf-editor/archive/refs/heads/main.tar.gz

say() { printf '%s\n' "$*"; }
stop() { printf '\n%s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

get() { # address, file
  if have curl; then curl -fL --retry 3 --progress-bar -o "$2" "$1"
  elif have wget; then wget -q --show-progress -O "$2" "$1"
  else stop 'This needs "curl". Install it first, for example with: sudo apt install curl'
  fi || stop "The download did not work. Check your internet connection and run the same line again. Nothing was changed."
}

sum() { if have shasum; then shasum -a 256 "$1"; else sha256sum "$1"; fi | cut -d ' ' -f 1; }

which_system() {
  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) stop "This installer is for a Mac or Linux. The page of this project shows how to do it on Windows." ;;
  esac
  case "$(uname -m)" in
    arm64 | aarch64) chip=arm64 ;;
    x86_64 | amd64) chip=x64 ;;
    *) stop "PDF editor needs a 64-bit computer." ;;
  esac
  if [ "$os" = darwin ]; then
    # A Terminal made for older Macs says "Intel" on every Mac.
    if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then chip=arm64; fi
    version=$(sw_vers -productVersion)
    if [ "${version%%.*}" -lt 13 ]; then stop "PDF editor needs macOS 13 or newer. This Mac has macOS $version. You can update it in System Settings, under General."; fi
    home=/Applications
    if [ ! -w "$home" ]; then home=$HOME/Applications; fi
    if [ -d "$HOME/Applications/PDF editor.app" ] && [ ! -d "/Applications/PDF editor.app" ]; then home=$HOME/Applications; fi
    place="$home/PDF editor.app"
    runs="$place/Contents/MacOS/PDF editor"
  else
    share=${XDG_DATA_HOME:-$HOME/.local/share}
    place=$share/pdf-editor
    runs=$place/pdf-editor
  fi
}

not_while_open() { if pgrep -f "^$runs" >/dev/null 2>&1; then stop "PDF editor is open. Save your work, close it, and run the same line again."; fi; }

take_off() {
  not_while_open
  if [ ! -e "$place" ]; then stop "PDF editor is not installed here."; fi
  rm -rf "$place"
  if [ "$os" = darwin ]; then
    rm -rf "$HOME/Library/Application Support/PDF editor" "$HOME/Library/Caches/PDF editor" "$HOME/Library/Preferences/io.github.abesoll.pdf-editor.plist" "$HOME/Library/Saved Application State/io.github.abesoll.pdf-editor.savedState"
  else
    rm -rf "$share/applications/pdf-editor.desktop" "$share/icons/hicolor/512x512/apps/pdf-editor.png" "${XDG_CONFIG_HOME:-$HOME/.config}/PDF editor"
    if have update-desktop-database; then update-desktop-database -q "$share/applications" 2>/dev/null || true; fi
  fi
  say "PDF editor is gone. Your PDF files are still where they were."
}

# Puts the program into the Mac's own form: one thing in the Applications folder.
make_mac() {
  new="$temp/PDF editor.app"
  mv "$temp/frame/Electron.app" "$new"
  mv "$new/Contents/MacOS/Electron" "$new/Contents/MacOS/PDF editor"
  inside=$new/Contents/Resources
  rm -f "$inside/default_app.asar" "$inside/electron.icns"
  cp "$program/Info.plist" "$new/Contents/Info.plist"
  cp "$program/icon.icns" "$inside/icon.icns"
  cp "$temp/frame/LICENSE" "$temp/frame/LICENSES.chromium.html" "$inside/"
  add_program "$inside/app"
  mkdir -p "$home"
  rm -rf "$place" || stop "The old PDF editor could not be replaced. Drag it from Applications to the Trash and run the same line again."
  mv "$new" "$place"
  # So "Open with" knows about it right away.
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$place" >/dev/null 2>&1 || true
}

make_linux() {
  new=$temp/frame
  mv "$new/electron" "$new/pdf-editor"
  rm -f "$new/resources/default_app.asar"
  find "$new/locales" -name '*.pak' ! -name 'en-US.pak' -exec rm -f {} +
  add_program "$new/resources/app"
  # The program keeps itself away from the rest of the computer. Some kinds of Linux only allow that with your permission.
  if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 1 ] || ! unshare --user true 2>/dev/null; then
    say "This Linux asks for your password once, so the program may protect itself."
    { sudo chown root:root "$new/chrome-sandbox" && sudo chmod 4755 "$new/chrome-sandbox"; } || stop "Without that permission it can not be installed. Nothing was changed."
  fi
  mkdir -p "$share/applications" "$share/icons/hicolor/512x512/apps"
  rm -rf "$place"
  mv "$new" "$place"
  cp "$program/icon.png" "$share/icons/hicolor/512x512/apps/pdf-editor.png"
  cat > "$share/applications/pdf-editor.desktop" <<END
[Desktop Entry]
Type=Application
Name=PDF editor
Comment=Change the words, pictures and pages of any PDF
Exec="$place/pdf-editor" %F
Icon=pdf-editor
Terminal=false
Categories=Office;
MimeType=application/pdf;
StartupWMClass=PDF editor
END
  if have update-desktop-database; then update-desktop-database -q "$share/applications" 2>/dev/null || true; fi
}

add_program() { # where to
  mkdir -p "$1"
  cp -R "$program/main.cjs" "$program/preload.cjs" "$program/package.json" "$program/icon.png" "$program/page" "$1/"
}

main() {
  which_system
  if [ "${1:-}" = --remove ]; then take_off; return; fi
  if [ "$(id -u)" = 0 ] && [ "$os" = linux ]; then stop 'Run this line as yourself, without "sudo".'; fi
  not_while_open
  if ! have unzip; then stop 'This needs "unzip". Install it first, for example with: sudo apt install unzip'; fi
  temp=$(mktemp -d "${TMPDIR:-/tmp}/pdf-editor.XXXXXX")
  trap 'rm -rf "$temp"' EXIT
  trap 'exit 1' INT TERM HUP

  program=${PDF_EDITOR_FROM:-}
  if [ -z "$program" ]; then
    say "Getting PDF editor (1 of 2) ..."
    get "$CODE" "$temp/code.tar.gz"
    mkdir "$temp/code"
    tar -xzf "$temp/code.tar.gz" -C "$temp/code"
    program=$(echo "$temp"/code/*/program)
  fi
  if [ ! -f "$program/frames.txt" ]; then stop "The download is not complete. Run the same line again. Nothing was changed."; fi
  line=$(grep "^$os-$chip " "$program/frames.txt") || stop "There is no PDF editor for this kind of computer."
  address=$(echo "$line" | cut -d ' ' -f 2)
  right=$(echo "$line" | cut -d ' ' -f 3)
  say "Getting the window it runs in (2 of 2, about 120 MB) ..."
  get "$address" "$temp/frame.zip"
  if [ "$(sum "$temp/frame.zip")" != "$right" ]; then stop "The download was damaged on its way. Run the same line again. Nothing was changed."; fi

  say "Installing ..."
  mkdir "$temp/frame"
  unzip -q "$temp/frame.zip" -d "$temp/frame"
  if [ "$os" = darwin ]; then make_mac; else make_linux; fi

  say ""
  if [ "$os" = darwin ]; then
    say "Done. PDF editor is in your Applications folder. It opens now."
    open "$place"
  else
    say "Done. PDF editor is in your list of programs."
    if [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then say "It opens now."; nohup "$runs" >/dev/null 2>&1 & fi
  fi
}

main "$@"
