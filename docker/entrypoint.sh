#!/bin/sh
# Modes:
#   stdio  MCP over stdin/stdout (docker run -i)
#   http   MCP over streamable HTTP / SSE on port 3000 (mcp-proxy)
#   login  visible browser over noVNC on port 6080 for signing in; exits when signed in
set -e
mode="${1:-stdio}"

rm -f /tmp/.X99-lock /tmp/.X11-unix/X99
Xvfb :99 -screen 0 1366x900x24 -nolisten tcp >/dev/null 2>&1 &
i=0; while [ ! -e /tmp/.X11-unix/X99 ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done

case "$mode" in
  stdio) exec node /app/build/index.js ;;
  http)  exec mcp-proxy --port 3000 --host 0.0.0.0 --pass-environment -- node /app/build/index.js ;;
  login)
    fluxbox >/dev/null 2>&1 &
    x11vnc -display :99 -forever -shared -nopw -rfbport 5900 -localhost -quiet >/dev/null 2>&1 &
    websockify --web /usr/share/novnc 6080 localhost:5900 >/dev/null 2>&1 &
    echo "Open http://<this-host>:6080/vnc.html and sign in to Walmart.ca."
    exec node /app/build/login.js ;;
  smoke) shift; exec node /app/build/smoke.js "$@" ;;
  *) exec "$@" ;;
esac
