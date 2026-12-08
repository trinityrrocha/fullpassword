#!/bin/bash
# Testes isolados do MeshCentral integrado: sem root, Docker, rede ou alteração do sistema. Docker, certbot e cloudflared são simulados.
set -euo pipefail
cd "$(dirname "$0")/../.."
REPO=$PWD
T=$(mktemp -d /tmp/fullpassword-mesh-test-XXXXXX)
trap 'rm -rf -- "$T"' EXIT
LOG="$T/commands"; : > "$LOG"
assert_has() { grep -Fq -- "$1" "$2" || { echo "Ausente: $1" >&2; exit 1; }; }
assert_lacks() { if grep -Eq -- "$1" "$2"; then echo "Conteúdo proibido: $1" >&2; exit 1; fi; }

# ---- install.sh: a pergunta opcional ----
source <(sed -e 's/^set -eE$//' scripts/install.sh)
INSTALL_MODE=public_ip
DOMAIN=cofre.empresa.com.br
( FULLPASSWORD_MESHCENTRAL=0; collect_meshcentral_choice; [ "$MESH_ENABLED" = 0 ] ) || { echo 'deveria ficar desligado'; exit 1; }
( unset FULLPASSWORD_MESHCENTRAL; collect_meshcentral_choice < <(printf 'n\n') >/dev/null; [ "$MESH_ENABLED" = 0 ] ) || { echo 'o padrão deve ser não instalar'; exit 1; }
( FULLPASSWORD_MESHCENTRAL=1; collect_meshcentral_choice < <(printf '\n') >/dev/null; [ "$MESH_ENABLED" = 1 ] && [ "$MESH_HOST" = acesso.empresa.com.br ] ) || { echo 'sugestão acesso.<domínio> ausente'; exit 1; }
( FULLPASSWORD_MESHCENTRAL=1 FULLPASSWORD_MESHCENTRAL_HOST=ACESSO.Cofre.Empresa.com.br; collect_meshcentral_choice >/dev/null; [ "$MESH_HOST" = acesso.cofre.empresa.com.br ] ) || { echo 'hostname deve ser normalizado'; exit 1; }
for bad in cofre.empresa.com.br outro.exemplo.org acesso 'https://acesso.empresa.com.br' 'acesso.empresa.com.br:8443' 'a b.empresa.com.br'; do
    if (FULLPASSWORD_MESHCENTRAL=1 FULLPASSWORD_MESHCENTRAL_HOST="$bad"; collect_meshcentral_choice) >/dev/null 2>&1; then echo "hostname inseguro aceito: $bad"; exit 1; fi
done
assert_has 'AVISO: o MeshCentral não foi ativado' scripts/install.sh

# ---- setup-meshcentral.sh: funções puras e arquivos gerados ----
unset -f fail
source scripts/setup-meshcentral.sh
chown() { :; }   # o teste roda sem root
PROJECT="$T/app"; mkdir -p "$PROJECT/docker"
printf 'APP_ORIGIN=https://cofre.empresa.com.br\nDB_PASSWORD=NAO_MUDAR\nCOMPOSE_FILE=docker-compose.yml:docker-compose.webupdate-mounts.yml\n' > "$PROJECT/.env"
chmod 600 "$PROJECT/.env"

[ "$(compose_file_with_mesh)" = 'docker-compose.yml:docker-compose.webupdate-mounts.yml:docker-compose.meshcentral.yml' ] || { echo 'COMPOSE_FILE deve preservar as camadas existentes'; exit 1; }
env_set COMPOSE_FILE "$(compose_file_with_mesh)"
[ "$(compose_file_with_mesh)" = 'docker-compose.yml:docker-compose.webupdate-mounts.yml:docker-compose.meshcentral.yml' ] || { echo 'não é idempotente'; exit 1; }
env_set MESHCENTRAL_HOST acesso.empresa.com.br
env_set MESHCENTRAL_HOST acesso.empresa.com.br
[ "$(grep -c '^MESHCENTRAL_HOST=' "$PROJECT/.env")" = 1 ] || { echo 'chave duplicada no .env'; exit 1; }
assert_has 'DB_PASSWORD=NAO_MUDAR' "$PROJECT/.env"
[ "$(stat -c %a "$PROJECT/.env")" = 600 ] || { echo '.env deve continuar 0600'; exit 1; }
rm "$PROJECT/.env"; printf 'APP_ORIGIN=https://cofre.empresa.com.br\n' > "$PROJECT/.env"
[ "$(compose_file_with_mesh)" = 'docker-compose.yml:docker-compose.meshcentral.yml' ] || { echo 'sem COMPOSE_FILE: base + MeshCentral'; exit 1; }

# Instalações antigas: caminho absoluto no .env e sem INSTALL_MODE.
[ "$(resolve_conf_path /opt/fullpassword/docker/nginx.runtime.conf)" = /opt/fullpassword/docker/nginx.runtime.conf ] || { echo 'caminho absoluto deve ser preservado'; exit 1; }
[ "$(resolve_conf_path ./docker/nginx.runtime.conf)" = "$PROJECT/docker/nginx.runtime.conf" ] || { echo 'caminho relativo deve ser resolvido no projeto'; exit 1; }
NGINX_CONF="$T/none.conf"
CLIENT_IP_MODE=cloudflare_tunnel; [ "$(detect_install_mode)" = cloudflare_tunnel ] || { echo 'tunnel deve ser inferido do CLIENT_IP_MODE'; exit 1; }
CLIENT_IP_MODE=direct; printf '    listen 443 ssl;\n' > "$NGINX_CONF"; [ "$(detect_install_mode)" = public_ip ] || { echo 'TLS no Nginx indica IP público'; exit 1; }
printf 'INSTALL_MODE=cloudflare_proxy\n' >> "$PROJECT/.env"; [ "$(detect_install_mode)" = cloudflare_proxy ] || { echo 'INSTALL_MODE explícito deve prevalecer'; exit 1; }
sed -i '/^INSTALL_MODE=/d' "$PROJECT/.env"

# A configuração é gerada uma única vez: repetir não troca a chave de token.
HERE="$REPO"; DOMAIN=cofre.empresa.com.br; MESH_HOST=acesso.empresa.com.br
configure_meshcentral_files > /dev/null
FIRST=$(jq -r .settings.loginCookieEncryptionKey "$PROJECT/docker/meshcentral.runtime.json")
[[ "$FIRST" =~ ^[0-9a-f]{160}$ ]] || { echo 'chave de token inválida'; exit 1; }
configure_meshcentral_files > /dev/null
[ "$(jq -r .settings.loginCookieEncryptionKey "$PROJECT/docker/meshcentral.runtime.json")" = "$FIRST" ] || { echo 'a chave foi trocada'; exit 1; }
[ "$(stat -c %a "$PROJECT/docker/meshcentral.runtime.json")" = 600 ] || { echo 'config deve ser 0600'; exit 1; }

# Nginx: backup, validação com restauração se falhar.
python3 - "$PROJECT/docker/nginx.runtime.conf" <<'PY'
import importlib.util, sys
from pathlib import Path
root = Path('.').resolve()
def load(name, file):
    spec = importlib.util.spec_from_file_location(name, root / 'scripts' / file); module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module); return module
ci = load('ci', 'configure-client-ip.py')
template = "server {\n    listen 80;\n    server_name cofre.empresa.com.br;\n    location / {\n        add_header Content-Security-Policy \"default-src 'self'; frame-ancestors 'none';\" always;\n        proxy_pass http://frontend:80;\n        proxy_set_header Host $host;\n    }\n    location /api/ {\n        proxy_pass http://backend:3000;\n        proxy_set_header Host $host;\n    }\n}\n"
Path(sys.argv[1]).write_text(ci.generate('direct', template, (root / 'docker/cloudflare-ranges.txt').read_text()))
PY
NGINX_CONF="$PROJECT/docker/nginx.runtime.conf"
compose_in() { printf 'compose %s\n' "$*" >> "$LOG"; [ "${NGINX_TEST_FAIL:-no}" != yes ] || [ "$1" != run ] || return 1; }
configure_nginx > /dev/null
assert_has 'FULLPASSWORD MESHCENTRAL BEGIN' "$NGINX_CONF"
assert_has 'run --rm --no-deps nginx nginx -t' "$LOG"
ls "$PROJECT"/docker/nginx.runtime.conf.bak-meshcentral-* >/dev/null
BEFORE=$(sha256sum "$NGINX_CONF" | cut -d' ' -f1)
cp -p "$NGINX_CONF" "$T/with-mesh"
rm -f "$PROJECT"/docker/nginx.runtime.conf.bak-meshcentral-*
sed -i '/FULLPASSWORD MESHCENTRAL BEGIN/,/FULLPASSWORD MESHCENTRAL END/d' "$NGINX_CONF"
NGINX_TEST_FAIL=yes
if (configure_nginx) >/dev/null 2>&1; then echo 'nginx -t falhou e foi ignorado'; exit 1; fi
assert_lacks 'FULLPASSWORD MESHCENTRAL BEGIN' "$NGINX_CONF"   # restaurado, sem o bloco

# A configuração do painel segue pelo pipe (a chave nunca vai em argumentos) e não depende de jq.
KEY_NOW=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['settings']['loginCookieEncryptionKey'])" "$PROJECT/docker/meshcentral.runtime.json")
compose_in() { printf '%s\n' "$*" >> "$LOG"; [ "$1" != exec ] || cat > "$T/payload"; }
configure_fullpassword
python3 - "$T/payload" "$KEY_NOW" <<'PY'
import json, sys
payload = json.load(open(sys.argv[1]))
assert payload['login_key'] == sys.argv[2] and payload['base_url'] == 'https://acesso.empresa.com.br', payload.keys()
assert payload['user_view'] == 'fpview' and payload['user_control'] == 'fpcontrol' and payload['embed'] is True
PY
assert_lacks "$KEY_NOW" "$LOG"   # a chave não aparece em nenhum comando registrado

# Segurança do script e do compose.
assert_lacks 'ports:' docker-compose.meshcentral.yml
assert_has 'cap_drop: [ALL]' docker-compose.meshcentral.yml
assert_has 'no-new-privileges:true' docker-compose.meshcentral.yml
assert_has '@sha256:' scripts/setup-meshcentral.sh
assert_has 'up -d --force-recreate --no-deps nginx' scripts/setup-meshcentral.sh   # o bind mount de arquivo único não enxerga o arquivo trocado
assert_lacks 'nginx -s reload' scripts/setup-meshcentral.sh
assert_lacks '(^|[^a-z])jq ' scripts/setup-meshcentral.sh                          # servidores antigos não têm jq
assert_lacks 'echo .*(KEY|key).*>>|printf .*loginCookieEncryptionKey' scripts/setup-meshcentral.sh
assert_lacks 'MESHCENTRAL_IMAGE:-ghcr.io/ylianst/meshcentral:latest|:latest' docker-compose.meshcentral.yml
echo 'OK: MeshCentral integrado: pergunta do instalador, COMPOSE_FILE, .env, chave única, Nginx com restauração e contêiner sem porta publicada'
