#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

case "${1:---build}" in
  --build) check_only=false ;;
  --check) check_only=true ;;
  *) printf 'Usage: %s [--build|--check]\n' "$0" >&2; exit 2 ;;
esac
if (( $# > 1 )); then
  printf 'Usage: %s [--build|--check]\n' "$0" >&2
  exit 2
fi

docker compose version >/dev/null
umask 077

random_setting() {
  local value
  value=$(openssl rand -hex "$2") || return
  printf '%s=%s\n' "$1" "$value"
}

if [[ ! -e .env && ! -L .env ]]; then
  command -v openssl >/dev/null || {
    printf 'OpenSSL is required to initialize deployment secrets.\n' >&2
    exit 1
  }
  temp_env=$(mktemp .env.install.XXXXXX)
  trap 'rm -f -- "$temp_env"' EXIT

  # Record generated values without placing them on another process's command line.
  {
    printf 'UID=%s\n' "$(id -u)"
    printf 'GID=%s\n' "$(id -g)"
    printf 'DOMAIN_CLIENT=%s\n' "http://127.0.0.1:4580"
    printf 'DOMAIN_SERVER=%s\n' "http://127.0.0.1:4580"
    random_setting CREDS_KEY 32
    random_setting CREDS_IV 16
    random_setting JWT_SECRET 32
    random_setting JWT_REFRESH_SECRET 32
    random_setting MEILI_MASTER_KEY 32
    random_setting POSTGRES_PASSWORD 32
    random_setting RAG_INTERNAL_API_KEY 32
  } | awk '
    NR == FNR {
      key = $0
      sub(/=.*/, "", key)
      values[key] = $0
      keys[++total] = key
      next
    }
    /^[A-Z][A-Z0-9_]*=/ {
      key = $0
      sub(/=.*/, "", key)
      if (key in values) {
        print values[key]
        delete values[key]
        next
      }
    }
    { print }
    END {
      for (i = 1; i <= total; i++) {
        key = keys[i]
        if (key in values) print values[key]
      }
    }
  ' - .env.example > "$temp_env"
  ln -- "$temp_env" .env
fi

compose=(docker compose --project-name lorehelm --env-file .env -f docker-compose.yml)
"${compose[@]}" config --quiet
if "$check_only"; then
  printf 'Validated LoreHelm Compose configuration.\n'
  exit 0
fi

# Create the bind mounts as the installing user before Docker can create
# root-owned directories on a fresh checkout.
mkdir -p -- images uploads logs
for directory in images uploads logs; do
  if [[ ! -w "$directory" ]]; then
    printf 'Directory %s must be writable by the LoreHelm runtime user.\n' "$directory" >&2
    exit 1
  fi
done

"${compose[@]}" up --build -d --wait --wait-timeout 180
"${compose[@]}" ps
