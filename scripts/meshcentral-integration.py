#!/usr/bin/env python3
"""MeshCentral inside the FullPassword stack: validated inputs, generated files, never a running service.

  config   writes the MeshCentral config.json (root-only, atomic). The login key is read from a file, never from argv.
  nginx    adds the MeshCentral virtual host to an ALREADY GENERATED docker/nginx.runtime.conf, idempotently, copying the
           client-IP trust headers that configure-client-ip.py wrote, so every install mode keeps the same trust rules.
  check    validates a host/domain pair and prints nothing.

No user text is ever spliced into Nginx or JSON syntax without the strict patterns below.
"""
import argparse
import json
import os
import re
import tempfile
from pathlib import Path

HOST = re.compile(r'^(?=.{4,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$')
KEY = re.compile(r'^[0-9a-f]{160}$')
MARK_BEGIN = '# FULLPASSWORD MESHCENTRAL BEGIN'
MARK_END = '# FULLPASSWORD MESHCENTRAL END'
UPSTREAM_PORT = 4430
CLIENT_HEADERS = ('X-Real-IP', 'X-Forwarded-For', 'X-FullPassword-Client-IP-Mode', 'X-FullPassword-Cloudflare',
                  'CF-Connecting-IP', 'CF-Ray', 'CF-IPCountry')


def parent_domain(domain):
    return domain.split('.', 1)[1] if domain.count('.') >= 2 else domain


def validate_hosts(domain, host):
    """The MeshCentral host must be its own name under the FullPassword domain's parent (same site, so the session cookie works)."""
    for value in (domain, host):
        if not HOST.fullmatch(value or ''):
            raise ValueError('Hostname inválido: use somente o nome, sem URL, porta ou caminho.')
    if host == domain:
        raise ValueError('O MeshCentral precisa de um hostname próprio, diferente do FullPassword.')
    if not (host.endswith('.' + parent_domain(domain)) or host.endswith('.' + domain)):
        raise ValueError('O MeshCentral deve ficar no mesmo domínio do FullPassword (ex.: acesso.' + parent_domain(domain) + ').')
    return domain, host


def render_config(host, origin_host, key):
    if not KEY.fullmatch(key or ''):
        raise ValueError('Chave de token inválida: 160 caracteres hexadecimais.')
    validate_hosts(origin_host, host)
    return {
        '$schema': 'https://raw.githubusercontent.com/Ylianst/MeshCentral/master/meshcentral-config-schema.json',
        'settings': {
            'cert': host,
            'port': UPSTREAM_PORT,        # plain HTTP inside the Docker network; Nginx terminates TLS
            'aliasPort': 443,
            'redirPort': 0,
            'mpsPort': 0,                 # Intel AMT relay is not used
            'tlsOffload': True,           # only Nginx can reach this container (no published port)
            'selfUpdate': False,          # the image is the unit of update
            'webRTC': False,
            'agentPong': 300,
            'loginCookieEncryptionKey': key,
            'allowedFramingOrigins': ['https://' + origin_host],
            'plugins': {'enabled': False},
        },
        'domains': {
            '': {
                'newAccounts': False,
                'localSessionRecording': False,
                'minify': True,
                'userNameIsEmail': False,
                'title': 'Acesso remoto',
                'title2': 'FullPassword',
            }
        },
    }


def atomic_write(destination, text, mode):
    destination = Path(destination)
    if destination.is_symlink():
        raise ValueError('Destino não pode ser symlink.')
    fd, name = tempfile.mkstemp(prefix='.mesh-', dir=destination.parent)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8', newline='\n') as stream:
            stream.write(text)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(name, mode)
        os.replace(name, destination)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def tls_cert_paths(conf):
    cert = re.search(r'^\s*ssl_certificate\s+(/etc/letsencrypt/live/[A-Za-z0-9.-]+/fullchain\.pem);\s*$', conf, re.M)
    key = re.search(r'^\s*ssl_certificate_key\s+(/etc/letsencrypt/live/[A-Za-z0-9.-]+/privkey\.pem);\s*$', conf, re.M)
    return (cert.group(1), key.group(1)) if cert and key else None


def copied_client_lines(conf):
    """The exact trust headers of the main location, as configure-client-ip.py wrote them for this install mode."""
    lines = []
    for header in CLIENT_HEADERS:
        match = re.search(r'^\s*proxy_set_header ' + re.escape(header) + r' [^;]*;\s*$', conf, re.M | re.I)
        if match:
            lines.append('        ' + match.group(0).strip())
    if not any('X-Real-IP' in line for line in lines):
        raise ValueError('Configuração Nginx sem a cadeia de confiança do IP do cliente; rode o instalador antes.')
    return lines


def render_server(conf, host):
    tls = tls_cert_paths(conf)
    guard = '    if ($fp_cloudflare = 0) { return 403; }\n' if '$fp_cloudflare = 0' in conf else ''
    forwarded_proto = '$scheme' if tls else 'https'
    out = [MARK_BEGIN, 'server {', guard.rstrip('\n')] if guard else [MARK_BEGIN, 'server {']
    out += ['    server_tokens off;', '    resolver 127.0.0.11 valid=10s ipv6=off;']
    if tls:
        out += ['    listen 443 ssl;', '    listen [::]:443 ssl;', '    server_name ' + host + ';',
                '    ssl_certificate ' + tls[0] + ';', '    ssl_certificate_key ' + tls[1] + ';',
                '    ssl_protocols TLSv1.2 TLSv1.3;', '    ssl_ciphers HIGH:!aNULL:!MD5;', '    ssl_prefer_server_ciphers on;']
    else:
        out += ['    listen 80;', '    listen [::]:80;', '    server_name ' + host + ';']
    out += [
        '    # MeshCentral manages its own framing policy (allowedFramingOrigins); Nginx adds no framing headers here.',
        '    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;',
        '    add_header X-Content-Type-Options "nosniff" always;',
        '    add_header Referrer-Policy "strict-origin-when-cross-origin" always;',
        '    client_max_body_size 100m;',
        '    location / {',
        '        set $mesh_upstream meshcentral:%d;' % UPSTREAM_PORT,
        '        proxy_pass http://$mesh_upstream;',
        '        proxy_http_version 1.1;',
        '        proxy_set_header Upgrade $http_upgrade;',
        '        proxy_set_header Connection "upgrade";',
        '        proxy_set_header Host $host;',
        *copied_client_lines(conf),
        '        proxy_set_header X-Forwarded-Proto ' + forwarded_proto + ';',
        '        proxy_read_timeout 330s;',
        '        proxy_send_timeout 330s;',
        '    }',
        '}',
        MARK_END,
        '',
    ]
    return '\n'.join(out)


def add_nginx(conf, domain, host):
    validate_hosts(domain, host)
    if '# FULLPASSWORD TRUSTED CLIENT IP' not in conf:
        raise ValueError('Gere a configuração Nginx do instalador antes de acrescentar o MeshCentral.')
    if MARK_BEGIN in conf:
        return conf  # idempotent
    result = conf.rstrip('\n') + '\n\n' + render_server(conf, host)
    # The panel may frame the MeshCentral screen: allow exactly this origin, nothing broader.
    frame = "frame-src 'self' https://" + host + '; '
    if 'frame-src' not in result:
        if "frame-ancestors 'none'" not in result:
            raise ValueError('Política de conteúdo do painel não encontrada.')
        result = result.replace("frame-ancestors 'none'", frame + "frame-ancestors 'none'", 1)
    # Public TLS installs redirect HTTP to HTTPS for the first server_name; cover the new host too.
    if tls_cert_paths(conf):
        result = re.sub(r'^(\s*server_name )' + re.escape(domain) + r';', lambda m: m.group(1) + domain + ' ' + host + ';', result, count=1, flags=re.M)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='command', required=True)
    cfg = sub.add_parser('config')
    cfg.add_argument('--host', required=True)
    cfg.add_argument('--domain', required=True)
    cfg.add_argument('--key-file', type=Path, required=True)
    cfg.add_argument('--out', type=Path, required=True)
    ngx = sub.add_parser('nginx')
    ngx.add_argument('--conf', type=Path, required=True)
    ngx.add_argument('--host', required=True)
    ngx.add_argument('--domain', required=True)
    chk = sub.add_parser('check')
    chk.add_argument('--host', required=True)
    chk.add_argument('--domain', required=True)
    args = parser.parse_args()
    if args.command == 'check':
        validate_hosts(args.domain, args.host)
    elif args.command == 'config':
        key = args.key_file.read_text(encoding='ascii').strip()
        atomic_write(args.out, json.dumps(render_config(args.host, args.domain, key), indent=2) + '\n', 0o600)
    else:
        atomic_write(args.conf, add_nginx(args.conf.read_text(encoding='utf-8'), args.domain, args.host), 0o644)


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError) as error:
        raise SystemExit('MeshCentral recusado: ' + str(error))
