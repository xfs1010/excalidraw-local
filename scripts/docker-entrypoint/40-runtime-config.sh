#!/bin/sh
set -eu

config_file="/usr/share/nginx/html/runtime-config.js"

js_escape() {
  printf '%s' "$1" | awk '
    BEGIN {
      first_line = 1;
    }
    {
      gsub(/\\/, "\\\\");
      gsub(/"/, "\\\"");
      gsub(/\r/, "\\r");
      gsub(/\t/, "\\t");
      if (!first_line) {
        printf "\\n";
      }
      printf "%s", $0;
      first_line = 0;
    }
  '
}

local_storage_backend_url="${EXCALIDRAW_LOCAL_STORAGE_BACKEND_URL:-}"
ws_server_url="${EXCALIDRAW_WS_SERVER_URL:-}"
public_origin="${EXCALIDRAW_PUBLIC_ORIGIN:-}"

if [ -n "$public_origin" ]; then
  if [ -z "$local_storage_backend_url" ]; then
    local_storage_backend_url="$public_origin"
  fi
  if [ -z "$ws_server_url" ]; then
    ws_server_url="$public_origin"
  fi
fi

if [ -n "$local_storage_backend_url" ] || [ -n "$ws_server_url" ]; then
  cat > "$config_file" <<EOF
window.EXCALIDRAW_LOCAL_CONFIG = {
  localStorageBackendUrl: "$(js_escape "$local_storage_backend_url")",
  wsServerUrl: "$(js_escape "$ws_server_url")"
};
EOF
else
  cat > "$config_file" <<'EOF'
window.EXCALIDRAW_LOCAL_CONFIG = {
  localStorageBackendUrl: window.location.origin,
  wsServerUrl: window.location.origin
};
EOF
fi
