#!/bin/bash
# Ativa o MeshCentral (acesso remoto) como um contêiner da própria instalação do FullPassword.
#   sudo bash scripts/setup-meshcentral.sh [--project-dir /opt/fullpassword] [--host acesso.seudominio.com] [--yes]
# Chamado pelo install.sh em instalações novas e utilizável sozinho em instalações existentes. É idempotente: repetir não troca a chave,
# as contas nem o certificado. Nunca imprime a chave de token nem senhas (as senhas de serviço nem ficam guardadas: só o token as usa).
set -eEuo pipefail

# Imagem oficial fixada por digest (MeshCentral 1.3.2, variante slim: banco local embutido). Mudar de versão é decisão deliberada.
MESHCENTRAL_IMAGE_DEFAULT='ghcr.io/ylianst/meshcentral:1.3.2-slim@sha256:c29b53e741caefd40bf045cbdb214510f5037557b8da484349d8878d29a3957f'
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
PROJECT=/opt/fullpassword
MESH_HOST=''
ASSUME_YES=no
MESH_VIEW_USER=fpview
MESH_CONTROL_USER=fpcontrol
MESH_ADMIN_USER=fpadmin

die() { printf 'ERRO: %s\n' "$*" >&2; exit 1; }
say() { printf '%s\n' "$*"; }
compose_in() { (cd "$PROJECT" && docker compose "$@"); }

env_value() { sed -n "s/^$1=//p" "$PROJECT/.env" | tail -n1 | tr -d "\"'"; }

# Replaces or appends KEY=VALUE in the .env, keeping its mode (the file holds secrets, so it stays 0600 root).
env_set() {
  local key="$1" value="$2" tmp
  tmp=$(mktemp "$PROJECT/.env.XXXXXX")
  chmod 600 "$tmp"
  awk -v k="$key" -v v="$value" 'BEGIN{done=0} $0 ~ "^" k "=" {print k "=" v; done=1; next} {print} END{if(!done) print k "=" v}' "$PROJECT/.env" > "$tmp"
  chown root:root "$tmp"
  mv -f "$tmp" "$PROJECT/.env"
}

# COMPOSE_FILE must keep whatever the installation already uses (for instance the web updater mounts) and gain the MeshCentral layer.
compose_file_with_mesh() {
  local current
  current=$(env_value COMPOSE_FILE)
  [ -n "$current" ] || current='docker-compose.yml'
  case ":$current:" in
    *:docker-compose.meshcentral.yml:*) printf '%s' "$current" ;;
    *) printf '%s:docker-compose.meshcentral.yml' "$current" ;;
  esac
}

# NGINX_CONF_PATH may be relative to the project (./docker/...) or absolute, depending on which installer wrote the .env.
resolve_conf_path() {
  case "$1" in
    /*) printf '%s' "$1" ;;
    *) printf '%s/%s' "$PROJECT" "${1#./}" ;;
  esac
}

# Older installers did not write INSTALL_MODE. The Client-IP mode (or the Nginx file itself) says which kind of install this is.
detect_install_mode() {
  local mode
  mode=$(env_value INSTALL_MODE)
  if [ -n "$mode" ]; then printf '%s' "$mode"; return; fi
  if [ "${CLIENT_IP_MODE:-}" = cloudflare_tunnel ]; then printf 'cloudflare_tunnel'; return; fi
  if grep -Eq '^[[:space:]]*listen 443 ssl' "$NGINX_CONF" 2>/dev/null; then printf 'public_ip'; return; fi
  [ -f /etc/cloudflared/config.yml ] && { printf 'cloudflare_tunnel'; return; }
  printf 'public_ip'
}

parse_args() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --project-dir) PROJECT="${2:?--project-dir exige um caminho}"; shift 2 ;;
      --host) MESH_HOST="${2:?--host exige um hostname}"; shift 2 ;;
      --yes) ASSUME_YES=yes; shift ;;
      *) die "Opção desconhecida: $1" ;;
    esac
  done
  case "$PROJECT" in /*) ;; *) die '--project-dir precisa ser um caminho absoluto.' ;; esac
}

load_installation() {
  [ "$EUID" -eq 0 ] || die 'Execute como root: sudo bash scripts/setup-meshcentral.sh'
  for tool in docker python3 openssl; do command -v "$tool" >/dev/null 2>&1 || die "Ferramenta ausente: $tool"; done
  [ -f "$PROJECT/.env" ] && [ -f "$PROJECT/docker-compose.yml" ] || die "Instalação do FullPassword não encontrada em $PROJECT."
  local origin
  origin=$(env_value APP_ORIGIN)
  [[ "$origin" =~ ^https://([a-z0-9.-]+)$ ]] || die 'APP_ORIGIN no .env precisa ser https://dominio.'
  DOMAIN="${BASH_REMATCH[1]}"
  CLIENT_IP_MODE=$(env_value CLIENT_IP_MODE)
  local conf
  conf=$(env_value NGINX_CONF_PATH)
  [ -n "$conf" ] || conf=./docker/nginx.conf
  NGINX_CONF=$(resolve_conf_path "$conf")
  INSTALL_MODE=$(detect_install_mode)
  [ -f "$NGINX_CONF" ] && grep -Fq '# FULLPASSWORD TRUSTED CLIENT IP' "$NGINX_CONF" \
    || die 'Configuração Nginx do instalador não encontrada (docker/nginx.runtime.conf). Esta instalação não foi feita pelo instalador atual.'
  [ -n "$MESH_HOST" ] || MESH_HOST="acesso.${DOMAIN#*.}"
  MESH_HOST=$(printf '%s' "$MESH_HOST" | tr '[:upper:]' '[:lower:]')
  python3 "$HERE/scripts/meshcentral-integration.py" check --domain "$DOMAIN" --host "$MESH_HOST" || die 'Hostname do MeshCentral recusado.'
}

confirm_plan() {
  say "MeshCentral será instalado em https://$MESH_HOST (mesmo domínio do FullPassword, em um contêiner da mesma VM)."
  say 'O que será feito: novo bloco no Nginx, contêiner meshcentral (sem porta publicada), contas de serviço e a configuração do painel.'
  if [ "$INSTALL_MODE" = public_ip ]; then
    say "Pré-requisito: o DNS de $MESH_HOST precisa apontar para este servidor. O certificado será ampliado e o Nginx reiniciado por alguns segundos."
  else
    say "Pré-requisito: o hostname $MESH_HOST precisa ser roteado pelo mesmo túnel Cloudflare (será configurado aqui)."
  fi
  [ "$ASSUME_YES" = yes ] && return 0
  local answer
  read -r -p 'Continuar? (s/N) ' answer
  [[ "$answer" =~ ^[Ss]$ ]] || die 'Cancelado sem alterar nada.'
}

certificate_names() {
  local cert="$1"
  openssl x509 -in "$cert" -noout -ext subjectAltName 2>/dev/null | tr ',' '\n' | sed -n 's/^ *DNS://p'
}

ensure_certificate() {
  [ "$INSTALL_MODE" = public_ip ] || return 0
  local cert name names
  cert=$(sed -n 's/^ *ssl_certificate \(\/etc\/letsencrypt\/live\/[A-Za-z0-9.-]*\/fullchain.pem\);$/\1/p' "$NGINX_CONF" | head -n1)
  [ -n "$cert" ] && [ -f "$cert" ] || die 'Certificado Let'"'"'s Encrypt do FullPassword não encontrado.'
  name=$(basename "$(dirname "$cert")")
  names=$(certificate_names "$cert")
  if printf '%s\n' "$names" | grep -Fxq "$MESH_HOST"; then say "Certificado já cobre $MESH_HOST."; return 0; fi
  getent hosts "$MESH_HOST" >/dev/null 2>&1 || die "O DNS de $MESH_HOST ainda não resolve. Crie o registro e tente de novo."
  command -v certbot >/dev/null 2>&1 || die 'certbot não está instalado.'
  local args=() n
  while IFS= read -r n; do [ -n "$n" ] && args+=(-d "$n"); done <<< "$names"
  args+=(-d "$MESH_HOST")
  say "Ampliando o certificado '$name' para incluir $MESH_HOST (o Nginx para por alguns segundos)..."
  compose_in stop nginx >/dev/null 2>&1 || true
  if ! certbot certonly --standalone --cert-name "$name" --expand --non-interactive "${args[@]}"; then
    compose_in start nginx >/dev/null 2>&1 || true
    die 'Falha ao ampliar o certificado. O Nginx foi religado sem alterações.'
  fi
  compose_in start nginx >/dev/null 2>&1 || true
}

configure_nginx() {
  local backup
  backup="$NGINX_CONF.bak-meshcentral-$(date +%Y%m%d%H%M%S)"
  cp -p "$NGINX_CONF" "$backup"
  if ! python3 "$HERE/scripts/meshcentral-integration.py" nginx --conf "$NGINX_CONF" --domain "$DOMAIN" --host "$MESH_HOST"; then
    cp -p "$backup" "$NGINX_CONF"; die 'Não foi possível acrescentar o MeshCentral ao Nginx; nada foi alterado.'
  fi
  if ! compose_in run --rm --no-deps nginx nginx -t; then
    cp -p "$backup" "$NGINX_CONF"; die 'Configuração Nginx inválida; restaurada a anterior.'
  fi
}

configure_meshcentral_files() {
  local config="$PROJECT/docker/meshcentral.runtime.json" keyfile
  if [ -s "$config" ]; then say 'Configuração do MeshCentral já existe; a chave de token foi preservada.'; return 0; fi
  keyfile=$(mktemp); chmod 600 "$keyfile"
  openssl rand -hex 80 > "$keyfile"
  python3 "$HERE/scripts/meshcentral-integration.py" config --domain "$DOMAIN" --host "$MESH_HOST" --key-file "$keyfile" --out "$config" \
    || { shred -u "$keyfile" 2>/dev/null || rm -f "$keyfile"; die 'Não foi possível gerar a configuração do MeshCentral.'; }
  shred -u "$keyfile" 2>/dev/null || rm -f "$keyfile"
  chown root:root "$config"; chmod 600 "$config"
}

write_env() {
  env_set MESHCENTRAL_ENABLED 1
  env_set MESHCENTRAL_HOST "$MESH_HOST"
  [ -n "$(env_value MESHCENTRAL_IMAGE)" ] || env_set MESHCENTRAL_IMAGE "$MESHCENTRAL_IMAGE_DEFAULT"
  env_set MESHCENTRAL_CONFIG_PATH ./docker/meshcentral.runtime.json
  env_set COMPOSE_FILE "$(compose_file_with_mesh)"
}

random_password() { openssl rand -base64 48 | tr -dc 'a-zA-Z0-9' | head -c 32; }

# Offline account creation (the server is not running yet, so its local database is not opened twice). The two service accounts get
# passwords nobody ever learns: they are only entered by the signed login token. The administrator's password is shown once.
create_accounts() {
  [ -f "$PROJECT/.meshcentral-accounts-created" ] && { say 'Contas do MeshCentral já criadas.'; return 0; }
  local run=(compose_in run --rm --no-deps -T --entrypoint node meshcentral meshcentral)
  local user pass
  ADMIN_PASSWORD=$(random_password)
  for user in "$MESH_VIEW_USER" "$MESH_CONTROL_USER"; do
    pass=$(random_password)
    "${run[@]}" --createaccount "$user" --pass "$pass" >/dev/null || die "Falha ao criar a conta $user no MeshCentral."
  done
  "${run[@]}" --createaccount "$MESH_ADMIN_USER" --pass "$ADMIN_PASSWORD" >/dev/null || die 'Falha ao criar a conta de administração do MeshCentral.'
  "${run[@]}" --adminaccount "$MESH_ADMIN_USER" >/dev/null || die 'Falha ao tornar a conta de administração administradora.'
  (umask 077; : > "$PROJECT/.meshcentral-accounts-created")
  NEW_ADMIN_PASSWORD=yes
}

wait_healthy() {
  local elapsed=0 status
  while [ "$elapsed" -lt 240 ]; do
    status=$(docker inspect fullpassword_meshcentral --format '{{.State.Health.Status}}' 2>/dev/null || true)
    [ "$status" = healthy ] && return 0
    sleep 5; elapsed=$((elapsed + 5))
  done
  docker logs --tail 40 fullpassword_meshcentral >&2 || true
  die 'O contêiner do MeshCentral não ficou saudável.'
}

# The Nginx config is a single-file bind mount and the helper replaces that file atomically (new inode): a running container, even
# after a reload, keeps reading the OLD file. Recreating the container makes it bind the new one; then prove it serves the new block.
recreate_nginx() {
  compose_in up -d --force-recreate --no-deps nginx
  local waited=0
  until docker exec fullpassword_nginx grep -Fq 'FULLPASSWORD MESHCENTRAL BEGIN' /etc/nginx/conf.d/default.conf 2>/dev/null; do
    [ "$waited" -lt 30 ] || die 'O Nginx em execução não carregou o bloco do MeshCentral. Recrie-o: docker compose up -d --force-recreate --no-deps nginx'
    sleep 2; waited=$((waited + 2))
  done
}

configure_fullpassword() {
  # The key goes from the root-only config file straight into the pipe: never argv, environment or log.
  python3 - "$PROJECT/docker/meshcentral.runtime.json" "$MESH_HOST" "$MESH_VIEW_USER" "$MESH_CONTROL_USER" <<'PY' \
    | compose_in exec -T backend node scripts/configure-meshcentral.js || die 'Não foi possível gravar a configuração no FullPassword.'
import json, sys
config, host, view, control = sys.argv[1:5]
key = json.load(open(config, encoding='utf-8'))['settings']['loginCookieEncryptionKey']
print(json.dumps({'base_url': 'https://' + host, 'login_key': key, 'user_view': view, 'user_control': control,
                  'domain': '', 'token_minutes': 5, 'embed': True}))
PY
}

# Cloudflare Tunnel installs: route the new hostname through the same tunnel and keep the catch-all rule last.
configure_tunnel() {
  [ "$INSTALL_MODE" = cloudflare_tunnel ] || return 0
  local config=/etc/cloudflared/config.yml uuid
  [ -f "$config" ] || die "Instalação com Cloudflare Tunnel sem $config."
  if grep -Fq "hostname: $MESH_HOST" "$config"; then return 0; fi
  uuid=$(sed -n 's/^tunnel: //p' "$config" | head -n1)
  [ -n "$uuid" ] || die 'UUID do túnel não encontrado.'
  cp -p "$config" "$config.bak-meshcentral"
  python3 - "$config" "$MESH_HOST" <<'PY'
import re, sys
path, host = sys.argv[1], sys.argv[2]
text = open(path, encoding='utf-8').read()
rule = '  - hostname: ' + host + '\n    service: http://localhost:80\n'
if '  - service: http_status:404' not in text:
    raise SystemExit('Regra final do ingress não encontrada.')
text = text.replace('  - service: http_status:404', rule + '  - service: http_status:404', 1)
open(path, 'w', encoding='utf-8').write(text)
PY
  cloudflared tunnel --config "$config" ingress validate || { cp -p "$config.bak-meshcentral" "$config"; die 'Ingress inválido; restaurado.'; }
  if ! cloudflared tunnel route dns "$uuid" "$MESH_HOST"; then
    say "AVISO: crie manualmente no painel da Cloudflare um CNAME de $MESH_HOST para $uuid.cfargotunnel.com (proxy ligado)."
  fi
  systemctl restart cloudflared || say 'AVISO: reinicie o cloudflared manualmente.'
}

write_summary() {
  local info=/root/fullpassword-install-info.txt
  (umask 077; {
    printf '\nMeshCentral (acesso remoto): https://%s\n' "$MESH_HOST"
    printf 'Contas de serviço do FullPassword: %s (ver) e %s (controle), sem senha utilizável por pessoas.\n' "$MESH_VIEW_USER" "$MESH_CONTROL_USER"
    if [ "${NEW_ADMIN_PASSWORD:-no}" = yes ]; then
      printf 'Administrador do MeshCentral: %s\nSenha: %s\n' "$MESH_ADMIN_USER" "$ADMIN_PASSWORD"
    fi
  } >> "$info")
  chmod 600 "$info"
  say ''
  say "MeshCentral pronto: https://$MESH_HOST"
  if [ "${NEW_ADMIN_PASSWORD:-no}" = yes ]; then
    say "Administrador do MeshCentral: $MESH_ADMIN_USER (a senha foi gravada somente em $info, modo 600)."
  fi
  say 'Próximos passos: crie um grupo de dispositivos por empresa no MeshCentral, compartilhe-o com fpview (somente ver a tela) e fpcontrol (controle),'
  say 'cole o link de convite do grupo em Monitoramento > Empresas > Editar e instale o agente nos computadores. Veja docs/meshcentral-integrado.md.'
}

main() {
  parse_args "$@"
  load_installation
  confirm_plan
  ensure_certificate
  configure_nginx
  configure_meshcentral_files
  write_env
  create_accounts
  compose_in up -d meshcentral
  wait_healthy
  recreate_nginx
  configure_fullpassword
  configure_tunnel
  write_summary
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
