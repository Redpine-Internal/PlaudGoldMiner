#!/usr/bin/env bash
# Execute na raiz do projeto após um build com configuração sintética.
set -euo pipefail
test -r .next/server/app/conversas.html
test -r .next/server/app/login.html
docker build -t pgm-a11y-local - < scripts/qa/a11y-orca.Dockerfile
docker run --pull=never --rm -i --init --network none --shm-size=512m \
  -v "$PWD/.next/static:/site/_next/static:ro" \
  -v "$PWD/.next/server/app/conversas.html:/site/conversas.html:ro" \
  -v "$PWD/.next/server/app/login.html:/site/login.html:ro" \
  pgm-a11y-local timeout 100 xvfb-run -a dbus-run-session -- bash -s <<'LINUX'
set -eu
export GTK_MODULES=gail:atk-bridge MOZ_ENABLE_WAYLAND=0
export XDG_RUNTIME_DIR=$(mktemp -d)
openbox >/dev/null 2>&1 &
orca --debug-file=/tmp/orca.log >/tmp/orca.stdout 2>&1 &
mkdir /tmp/profile
echo 'user_pref("browser.aboutwelcome.enabled", false); user_pref("browser.shell.checkDefaultBrowser", false); user_pref("accessibility.force_disabled", -1); user_pref("browser.startup.firstrunSkipsHomepage", true);' > /tmp/profile/user.js
cd /site
python3 - >/tmp/http.log 2>&1 <<'PYTHON' &
from http.server import SimpleHTTPRequestHandler, HTTPServer
class StaticHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith('/api/'):
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"data":[],"total":0}')
            return
        if self.path in ("/conversas", "/login"):
            self.path += ".html"
        super().do_GET()
HTTPServer(("127.0.0.1", 8000), StaticHandler).serve_forever()
PYTHON
sleep 2
firefox-esr -profile /tmp/profile http://127.0.0.1:8000/conversas >/tmp/firefox.log 2>&1 &
sleep 6
cat > /tmp/find-button.py <<'PYTHON'
import pyatspi, sys
def check(obj):
    return obj.name == 'Nova Conversa' and obj.getState().contains(pyatspi.STATE_FOCUSED)
sys.exit(0 if pyatspi.findDescendant(pyatspi.Registry.getDesktop(0), check) else 1)
PYTHON
for i in {1..25}; do
  xdotool key Tab
  sleep .35
  if python3 /tmp/find-button.py; then
    xdotool key Return
    sleep 1
    xdotool key Tab
    sleep 1
    xdotool key Tab
    sleep 1
    xdotool key Escape
    break
  fi
done
sleep 1
python3 /tmp/find-button.py
firefox-esr -new-tab http://127.0.0.1:8000/login >/tmp/tab.log 2>&1 &
sleep 3
xdotool key Tab
sleep 1
xdotool key Tab
sleep 1
xdotool key Tab
sleep 1
python3 - <<'PYTHON'
import re
from pathlib import Path
speech = [line.split("SPEECH OUTPUT: ")[1] for line in Path('/tmp/orca.log').read_text().splitlines() if 'SPEECH OUTPUT: ' in line]
expected = [
    'Nova Conversa push button', 'dialog', 'Fechar nova conversa push button',
    r'Arraste um arquivo.*[.]txt.*[.]json.*10MB.*push button',
    'Fechar nova conversa push button', 'escape', 'Nova Conversa push button',
    'E-mail corporativo entry.*required', 'Senha password text',
]
lines = iter(speech)
for pattern in expected:
    match = next((line for line in lines if re.search(pattern, line)), None)
    if not match:
        raise SystemExit(f"Orca não anunciou na ordem esperada: {pattern}")
    print("PASS", match.split("{")[0])

PYTHON
LINUX
