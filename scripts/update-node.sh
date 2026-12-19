#!/usr/bin/env bash
#
# RELAY – Node.js unter /opt/node22 sicher aktualisieren (Symlink + SHA-256 + Rollback)
#
# Installiert Node.js versioniert nach /opt/node-v<version>-linux-<arch>,
# prüft die SHA-256-Prüfsumme gegen nodejs.org, schaltet den Symlink /opt/node22
# atomar um und startet optional den systemd-Dienst neu (mit Auto-Rollback bei
# fehlgeschlagenem Health-Check).
#
# Nutzung:
#   scripts/update-node.sh --check                 # nur installierte vs. neueste 22.x anzeigen
#   sudo scripts/update-node.sh --latest           # neueste 22.x installieren & Symlink wechseln
#   sudo scripts/update-node.sh --latest --restart # + relay neu starten & Health-Check prüfen
#   sudo scripts/update-node.sh 22.24.0 --restart  # bestimmte Version installieren
#   sudo scripts/update-node.sh --latest --dry-run # nur Vorschau
#   sudo scripts/update-node.sh --rollback         # auf vorherige /opt/node-v*-Version zurück
#
# Optionen:
#   --latest      Neueste Release-Version der Major-Linie (Default: 22) wählen
#   --major N     Major-Linie für --latest/--check (Default: 22)
#   --check       Nur Versionen prüfen (kein Root nötig, keine Änderungen)
#   --restart     Nach dem Wechsel systemd-Service neu starten + Health-Check
#   --rollback    Symlink auf die vorherige installierte Version zurücksetzen
#   --keep N      Anzahl zu behaltender Node-Versionen (Default: 3, 0 = nicht aufräumen)
#   --dry-run     Nur geplante Schritte ausgeben, nichts ändern
#   -h, --help    Hilfe anzeigen
#
set -euo pipefail

OPT_BASE=/opt
LINK_PATH="$OPT_BASE/node22"
SERVICE=relay
HEALTH_URL="http://127.0.0.1:3000/health"
HEALTH_RETRIES=10
HEALTH_DELAY=2
DIST_BASE="https://nodejs.org/dist"

log()  { printf '\033[1;32m[node]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[node]\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m[node]\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  sed -n '3,26p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

detect_arch() {
  local m
  m="$(uname -m)"
  case "$m" in
    x86_64|amd64) echo "x64" ;;
    aarch64|arm64) echo "arm64" ;;
    *) fail "Nicht unterstützte Architektur: $m (erwartet x86_64 oder aarch64)" ;;
  esac
}

current_node_version() {
  if [ -x "$LINK_PATH/bin/node" ]; then
    "$LINK_PATH/bin/node" -v 2>/dev/null | sed 's/^v//'
  else
    echo ""
  fi
}

current_target() {
  if [ -L "$LINK_PATH" ]; then
    readlink -f "$LINK_PATH" 2>/dev/null || true
  elif [ -d "$LINK_PATH" ]; then
    echo "$LINK_PATH"
  else
    echo ""
  fi
}

list_installed_dirs() {
  local arch="$1" major="$2"
  find "$OPT_BASE" -maxdepth 1 -mindepth 1 -type d -name "node-v${major}.*-linux-${arch}" 2>/dev/null \
    | sort -Vr
}

resolve_latest_version() {
  local major="$1" json
  json="$(curl -fsSL --max-time 15 "$DIST_BASE/index.json")" \
    || fail "Konnte $DIST_BASE/index.json nicht abrufen."

  if command -v node >/dev/null 2>&1; then
    printf '%s' "$json" | node -e "
      const fs = require('fs');
      const major = process.argv[1];
      const data = JSON.parse(fs.readFileSync(0, 'utf8'));
      const found = data.find((r) => typeof r.version === 'string' && r.version.startsWith('v' + major + '.'));
      if (!found) process.exit(1);
      process.stdout.write(found.version.replace(/^v/, ''));
    " "$major"
  elif command -v python3 >/dev/null 2>&1; then
    printf '%s' "$json" | python3 -c "
import json, sys
major = sys.argv[1]
data = json.load(sys.stdin)
for r in data:
    v = r.get('version', '')
    if v.startswith('v' + major + '.'):
        sys.stdout.write(v[1:])
        sys.exit(0)
sys.exit(1)
" "$major"
  else
    fail "Für --latest/--check wird python3 oder node benötigt."
  fi
}

health_ok() {
  curl -fsS --max-time 3 "$HEALTH_URL" >/dev/null 2>&1
}

wait_healthy() {
  local i
  for ((i = 1; i <= HEALTH_RETRIES; i++)); do
    if health_ok && [ "$(systemctl is-active "$SERVICE" 2>/dev/null || true)" = "active" ]; then
      return 0
    fi
    sleep "$HEALTH_DELAY"
  done
  return 1
}

switch_symlink_atomic() {
  local target="$1" tmp_link
  tmp_link="$(mktemp -u "${LINK_PATH}.tmp.XXXXXX")"
  ln -s "$target" "$tmp_link"
  mv -Tf "$tmp_link" "$LINK_PATH"
}

prune_old_versions() {
  local arch="$1" major="$2" keep="$3" active="$4" previous="$5"
  [ "$keep" -gt 0 ] || return 0
  local kept=0 dir
  while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    if [ "$dir" = "$active" ] || [ -n "$previous" -a "$dir" = "$previous" ]; then
      kept=$((kept + 1))
      continue
    fi
    if [ "$kept" -lt "$keep" ]; then
      kept=$((kept + 1))
      continue
    fi
    log "Entferne alte Node-Version: $dir"
    rm -rf "$dir"
  done < <(list_installed_dirs "$arch" "$major")
}

# --- Argumente -----------------------------------------------------------------
MAJOR=22
KEEP=3
LATEST=0
CHECK_ONLY=0
DO_RESTART=0
ROLLBACK=0
DRY_RUN=0
VERSION=""

while [ $# -gt 0 ]; do
  case "$1" in
    --latest) LATEST=1 ;;
    --check) CHECK_ONLY=1 ;;
    --restart) DO_RESTART=1 ;;
    --rollback) ROLLBACK=1 ;;
    --dry-run) DRY_RUN=1 ;;
    --major)
      shift
      [ $# -gt 0 ] || fail "--major erwartet eine Zahl (z. B. 22)"
      MAJOR="$1"
      ;;
    --keep)
      shift
      [ $# -gt 0 ] || fail "--keep erwartet eine Zahl (z. B. 3)"
      KEEP="$1"
      ;;
    -h|--help) usage; exit 0 ;;
    -*) fail "Unbekannte Option: $1" ;;
    *)
      [ -z "$VERSION" ] || fail "Zu viele Argumente: $1"
      VERSION="$1"
      ;;
  esac
  shift
done

[[ "$MAJOR" =~ ^[0-9]+$ ]] || fail "Ungültiges --major: $MAJOR"
[[ "$KEEP" =~ ^[0-9]+$ ]] || fail "Ungültiges --keep: $KEEP"

command -v curl >/dev/null 2>&1 || fail "curl nicht gefunden."
ARCH="$(detect_arch)"
CUR_VER="$(current_node_version)"
CUR_TARGET="$(current_target)"

# --- --check -------------------------------------------------------------------
if [ "$CHECK_ONLY" -eq 1 ]; then
  LATEST_VER="$(resolve_latest_version "$MAJOR")" || fail "Keine v${MAJOR}.x-Version gefunden."
  log "Installiert ($LINK_PATH): ${CUR_VER:-nicht vorhanden}"
  log "Neueste v${MAJOR}.x:        $LATEST_VER ($ARCH)"
  if [ -n "$CUR_VER" ] && [ "$CUR_VER" = "$LATEST_VER" ]; then
    log "Bereits aktuell."
  elif [ -n "$CUR_VER" ]; then
    warn "Update verfügbar: $CUR_VER -> $LATEST_VER"
    warn "Befehl: sudo scripts/update-node.sh --latest --restart"
  else
    warn "$LINK_PATH fehlt. Installation: sudo scripts/update-node.sh --latest"
  fi
  exit 0
fi

# --- Root-Prüfung (außer --dry-run) --------------------------------------------
if [ "$DRY_RUN" -eq 0 ] && [ "$(id -u)" -ne 0 ]; then
  fail "Als root ausführen: sudo $0 $*"
fi

# --- --rollback ----------------------------------------------------------------
if [ "$ROLLBACK" -eq 1 ]; then
  [ -L "$LINK_PATH" ] || fail "$LINK_PATH ist kein Symlink – kein Rollback möglich."
  PREV_DIR="$(list_installed_dirs "$ARCH" "$MAJOR" | awk -v cur="$CUR_TARGET" '$0 != cur { print; exit }')"
  [ -n "$PREV_DIR" ] || fail "Keine frühere Node-Version unter $OPT_BASE gefunden."
  PREV_VER="$("$PREV_DIR/bin/node" -v 2>/dev/null | sed 's/^v//' || basename "$PREV_DIR")"

  if [ "$DRY_RUN" -eq 1 ]; then
    log "DRY-RUN: Rollback $LINK_PATH: $CUR_TARGET -> $PREV_DIR ($PREV_VER)"
    [ "$DO_RESTART" -eq 1 ] && log "DRY-RUN: würde 'systemctl restart $SERVICE' + Health-Check ausführen"
    exit 0
  fi

  log "Rollback: ${CUR_VER:-?} -> $PREV_VER ($PREV_DIR)"
  switch_symlink_atomic "$PREV_DIR"
  if [ "$DO_RESTART" -eq 1 ]; then
    systemctl reset-failed "$SERVICE" 2>/dev/null || true
    systemctl restart "$SERVICE"
    if wait_healthy; then
      log "Rollback erfolgreich, $SERVICE läuft auf Node $PREV_VER."
    else
      fail "Rollback auf $PREV_VER fehlgeschlagen (Health-Check schlug fehl)."
    fi
  else
    log "Symlink zeigt jetzt auf $PREV_DIR (Node $PREV_VER). Dienst bei Bedarf neu starten: systemctl restart $SERVICE"
  fi
  exit 0
fi

# --- Zielversion ermitteln -----------------------------------------------------
if [ "$LATEST" -eq 1 ]; then
  [ -z "$VERSION" ] || fail "Entweder VERSION oder --latest angeben, nicht beides."
  VERSION="$(resolve_latest_version "$MAJOR")" || fail "Keine v${MAJOR}.x-Version gefunden."
fi
[ -n "$VERSION" ] || { usage >&2; exit 1; }
VERSION="${VERSION#v}"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "Ungültige Version: $VERSION (erwartet z. B. 22.24.0)"

TARGET_DIR="$OPT_BASE/node-v${VERSION}-linux-${ARCH}"
TARBALL="node-v${VERSION}-linux-${ARCH}.tar.xz"
TARBALL_URL="$DIST_BASE/v${VERSION}/$TARBALL"
SHASUMS_URL="$DIST_BASE/v${VERSION}/SHASUMS256.txt"

if [ -n "$CUR_VER" ] && [ "$CUR_VER" = "$VERSION" ] && [ -L "$LINK_PATH" ]; then
  log "Node $VERSION ist unter $LINK_PATH bereits aktiv."
  exit 0
fi

if [ "$DRY_RUN" -eq 1 ]; then
  log "DRY-RUN: Node-Update ${CUR_VER:-nicht installiert} -> $VERSION ($ARCH)"
  log "DRY-RUN: Download: $TARBALL_URL (+ SHA-256 via SHASUMS256.txt)"
  log "DRY-RUN: Zielverzeichnis: $TARGET_DIR"
  if [ -d "$LINK_PATH" ] && [ ! -L "$LINK_PATH" ]; then
    log "DRY-RUN: Einmalige Migration: $LINK_PATH -> $OPT_BASE/node-v${CUR_VER:-old}-linux-${ARCH}"
  fi
  log "DRY-RUN: Atomarer Symlink: $LINK_PATH -> $TARGET_DIR"
  [ "$DO_RESTART" -eq 1 ] && log "DRY-RUN: würde 'systemctl restart $SERVICE' + Health-Check ausführen (Auto-Rollback bei Fehler)"
  exit 0
fi

command -v tar >/dev/null 2>&1 || fail "tar nicht gefunden."
command -v xz >/dev/null 2>&1 || fail "xz nicht gefunden (bitte installieren: apt install xz-utils)."
command -v sha256sum >/dev/null 2>&1 || fail "sha256sum nicht gefunden."

# --- Download & SHA-256-Prüfung ------------------------------------------------
WORKDIR="$(mktemp -d "${TMPDIR:-/tmp}/relay-node-update.XXXXXX")"
trap 'rm -rf "$WORKDIR"' EXIT

if [ -x "$TARGET_DIR/bin/node" ]; then
  log "$TARGET_DIR ist bereits vorhanden – überspringe Download."
else
  log "Lade $TARBALL und SHASUMS256.txt ..."
  curl -fsSL --max-time 180 -o "$WORKDIR/$TARBALL" "$TARBALL_URL" \
    || fail "Download fehlgeschlagen: $TARBALL_URL"
  curl -fsSL --max-time 30 -o "$WORKDIR/SHASUMS256.txt" "$SHASUMS_URL" \
    || fail "SHASUMS256.txt konnte nicht geladen werden: $SHASUMS_URL"

  EXPECTED_SHA="$(awk -v f="$TARBALL" '$2 == f || $2 == "*" f { print $1; exit }' "$WORKDIR/SHASUMS256.txt")"
  [ -n "$EXPECTED_SHA" ] || fail "Kein SHA-256-Eintrag für $TARBALL in SHASUMS256.txt gefunden."
  ACTUAL_SHA="$(sha256sum "$WORKDIR/$TARBALL" | awk '{ print $1 }')"
  [ "$EXPECTED_SHA" = "$ACTUAL_SHA" ] \
    || fail "SHA-256-Prüfsumme stimmt nicht überein! Erwartet: $EXPECTED_SHA, Erhalten: $ACTUAL_SHA"
  log "SHA-256-Prüfsumme bestätigt."

  log "Entpacke nach $TARGET_DIR ..."
  EXTRACT_TMP="$(mktemp -d "$OPT_BASE/.node-extract.XXXXXX")"
  chmod 0755 "$EXTRACT_TMP"
  tar -xJf "$WORKDIR/$TARBALL" -C "$EXTRACT_TMP" --strip-components=1
  chown -R root:root "$EXTRACT_TMP"
  chmod 0755 "$EXTRACT_TMP"
  mv "$EXTRACT_TMP" "$TARGET_DIR"
fi

# --- Smoke-Test ----------------------------------------------------------------
chmod 0755 "$TARGET_DIR"
TEST_VER="$("$TARGET_DIR/bin/node" -v 2>/dev/null | sed 's/^v//')"
[ "$TEST_VER" = "$VERSION" ] || fail "Smoke-Test fehlgeschlagen: erwartet v$VERSION, erhalten v${TEST_VER:-?}"
log "Smoke-Test OK: Node v$TEST_VER, npm v$(PATH="$TARGET_DIR/bin:$PATH" "$TARGET_DIR/bin/npm" -v 2>/dev/null || echo '?')"

# --- Einmalige Migration eines echten /opt/node22-Verzeichnisses ---------------
PREV_TARGET="$CUR_TARGET"
if [ -d "$LINK_PATH" ] && [ ! -L "$LINK_PATH" ]; then
  OLD_LABEL="${CUR_VER:-old}"
  MIGRATED_DIR="$OPT_BASE/node-v${OLD_LABEL}-linux-${ARCH}"
  if [ -e "$MIGRATED_DIR" ]; then
    MIGRATED_DIR="$OPT_BASE/node-v${OLD_LABEL}-backup-$(date +%Y%m%d%H%M%S)-linux-${ARCH}"
  fi
  log "Migriere Verzeichnis $LINK_PATH -> $MIGRATED_DIR (für Rollback)"
  mv "$LINK_PATH" "$MIGRATED_DIR"
  PREV_TARGET="$MIGRATED_DIR"
fi

# --- Atomarer Symlink-Wechsel --------------------------------------------------
log "Schalte $LINK_PATH -> $TARGET_DIR"
switch_symlink_atomic "$TARGET_DIR"

# --- Optionaler Restart + Health-Check + Auto-Rollback -------------------------
if [ "$DO_RESTART" -eq 1 ]; then
  log "Starte systemd-Dienst '$SERVICE' neu ..."
  systemctl restart "$SERVICE"
  if wait_healthy; then
    log "Update erfolgreich: $SERVICE läuft auf Node v$VERSION."
  else
    warn "Health-Check nach Update auf Node v$VERSION fehlgeschlagen!"
    if [ -n "$PREV_TARGET" ] && [ -d "$PREV_TARGET" ]; then
      warn "Automatischer Rollback auf $PREV_TARGET ..."
      switch_symlink_atomic "$PREV_TARGET"
      systemctl reset-failed "$SERVICE" 2>/dev/null || true
      systemctl restart "$SERVICE"
      if wait_healthy; then
        fail "Update auf v$VERSION zurückgerollt – Dienst läuft wieder auf ${CUR_VER:-alt}."
      else
        fail "Update UND Rollback fehlgeschlagen! Bitte 'journalctl -u $SERVICE -n 50' prüfen."
      fi
    else
      fail "Kein vorheriges Verzeichnis für Rollback vorhanden."
    fi
  fi
else
  log "Node v$VERSION aktiv unter $LINK_PATH. Dienst bei Bedarf neu starten: systemctl restart $SERVICE"
fi

# --- Alte Versionen aufräumen --------------------------------------------------
prune_old_versions "$ARCH" "$MAJOR" "$KEEP" "$TARGET_DIR" "$PREV_TARGET"
