#!/usr/bin/env python3
"""Offline tests for scripts/meshcentral-integration.py against the REAL output of configure-client-ip.py in every install mode."""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, ROOT / 'scripts' / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


mesh = load('mesh', 'meshcentral-integration.py')
client_ip = load('client_ip', 'configure-client-ip.py')
DOMAIN, HOST = 'cofre.empresa.com.br', 'acesso.empresa.com.br'
KEY = 'ab' * 80
CSP = "default-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'self';"
RANGES = (ROOT / 'docker/cloudflare-ranges.txt').read_text()

PROXY = '''        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto %s;'''
LOCATIONS = '''
    location / {
        add_header Content-Security-Policy "%s" always;
        proxy_pass http://frontend:80;
%s
    }
    location /api/ {
        proxy_pass http://backend:3000;
%s
    }
}
'''


def template(tls):
    proto = '$scheme' if tls else 'https'
    body = LOCATIONS % (CSP, PROXY % proto, PROXY % proto)
    if not tls:
        return 'server {\n    server_tokens off;\n    listen 80;\n    server_name ' + DOMAIN + ';\n' + body
    return ('server {\n    listen 80;\n    server_name ' + DOMAIN + ';\n    return 301 https://$host$request_uri;\n}\n'
            'server {\n    listen 443 ssl;\n    server_name ' + DOMAIN + ';\n'
            '    ssl_certificate /etc/letsencrypt/live/' + DOMAIN + '/fullchain.pem;\n'
            '    ssl_certificate_key /etc/letsencrypt/live/' + DOMAIN + '/privkey.pem;\n' + body)


def generated(mode, tls):
    kwargs = {'tunnel_peer': '172.18.0.1', 'origin_bind': '127.0.0.1'} if mode == 'cloudflare_tunnel' else {}
    return client_ip.generate(mode, template(tls), RANGES, **kwargs)


def expect(condition, message):
    if not condition:
        raise SystemExit('FALHOU: ' + message)


def expect_error(function, *args):
    try:
        function(*args)
    except ValueError:
        return
    raise SystemExit('FALHOU: entrada insegura aceita: ' + repr(args[:2]))


def main():
    # Host rules: a name of its own, under the FullPassword domain's parent (same site, so the session cookie is sent).
    mesh.validate_hosts(DOMAIN, HOST)
    mesh.validate_hosts(DOMAIN, 'acesso.' + DOMAIN)
    for bad in (DOMAIN, 'outro.exemplo.com', 'acesso', 'https://acesso.empresa.com.br', 'acesso.empresa.com.br:8443', 'a b.empresa.com.br',
                'acesso.empresa.com.br;x', '10.0.0.1', 'ACESSO..empresa.com.br', ''):
        expect_error(mesh.validate_hosts, DOMAIN, bad)

    # config.json: strict key, exact framing origin, no AMT relay, no public sign-up, TLS left to Nginx.
    config = mesh.render_config(HOST, DOMAIN, KEY)
    settings = config['settings']
    expect(settings['allowedFramingOrigins'] == ['https://' + DOMAIN], 'framing deve liberar somente o painel')
    expect(settings['tlsOffload'] is True and settings['port'] == 4430 and settings['aliasPort'] == 443, 'TLS fica no Nginx')
    expect(settings['redirPort'] == 0 and settings['mpsPort'] == 0 and settings['selfUpdate'] is False, 'sem portas extras nem autoatualização')
    expect(config['domains']['']['newAccounts'] is False, 'cadastro público desligado')
    for bad_key in ('', 'zz' * 80, 'ab' * 79, 'ab' * 81, KEY.upper()):
        expect_error(mesh.render_config, HOST, DOMAIN, bad_key)

    # nginx: every install mode keeps ITS trust headers; no framing header from Nginx; the panel's CSP allows exactly this host.
    for mode, tls in (('direct', True), ('cloudflare_proxy', True), ('cloudflare_tunnel', False)):
        base = generated(mode, tls)
        result = mesh.add_nginx(base, DOMAIN, HOST)
        block = result[result.index(mesh.MARK_BEGIN):result.index(mesh.MARK_END)]
        expect(mesh.add_nginx(result, DOMAIN, HOST) == result, mode + ': não é idempotente')
        expect("frame-src 'self' https://" + HOST + '; frame-ancestors' in result, mode + ': frame-src ausente')
        expect(result.count('frame-src') == 1, mode + ': frame-src duplicado')
        expect('X-Frame-Options' not in block and 'Content-Security-Policy' not in block, mode + ': o Nginx não pode impor framing ao MeshCentral')
        expect('proxy_set_header Upgrade $http_upgrade;' in block and 'proxy_pass http://$mesh_upstream;' in block, mode + ': WebSocket/upstream')
        expect('server_name ' + HOST + ';' in block, mode + ': server_name')
        for header in ('X-Real-IP', 'X-Forwarded-For', 'X-FullPassword-Client-IP-Mode'):
            expect(('proxy_set_header ' + header + ' ') in block, mode + ': ' + header + ' ausente')
        expect('$proxy_add_x_forwarded_for' not in result, mode + ': cadeia XFF pública')
        if mode == 'direct':
            expect('listen 443 ssl;' in block and '/etc/letsencrypt/live/' + DOMAIN + '/fullchain.pem' in block, 'direct: TLS')
            expect('server_name ' + DOMAIN + ' ' + HOST + ';' in result, 'direct: o redirecionamento 80→443 cobre o novo host')
            expect('X-FullPassword-Cloudflare ""' in block or 'X-FullPassword-Cloudflare $fp_cloudflare' in block, 'direct: cabeçalho de modo')
        else:
            expect('if ($fp_cloudflare = 0) { return 403; }' in block, mode + ': origem direta deve ser recusada também no MeshCentral')
        if mode == 'cloudflare_tunnel':
            expect('listen 80;' in block and 'ssl_certificate' not in block, 'tunnel: sem TLS local')
            expect('X-Forwarded-Proto https;' in block, 'tunnel: o HTTPS da borda é informado')
    # A real installation (Cloudflare Tunnel, generated by an earlier installer): the block fits it as it is.
    real = (ROOT / 'scripts/tests/fixtures/nginx.tunnel.runtime.conf').read_text()
    real_result = mesh.add_nginx(real, 'pw.sti1.com.br', 'acesso.sti1.com.br')
    expect("frame-src 'self' https://acesso.sti1.com.br; frame-ancestors" in real_result, 'real: frame-src')
    expect('server_name acesso.sti1.com.br;' in real_result and 'if ($fp_cloudflare = 0) { return 403; }' in real_result.split(mesh.MARK_BEGIN)[1], 'real: bloco do MeshCentral')
    expect(real_result.count('X-FullPassword-Client-IP-Mode cloudflare_tunnel;') == 3, 'real: mesma cadeia de confiança do túnel')
    expect(mesh.add_nginx(real_result, 'pw.sti1.com.br', 'acesso.sti1.com.br') == real_result, 'real: idempotente')
    expect_error(mesh.add_nginx, template(True), DOMAIN, HOST)  # raw template: the trust chain does not exist yet
    expect_error(mesh.add_nginx, generated('direct', True), DOMAIN, 'acesso.exemplo.org')

    # CLI: key never in argv, files root-only, atomic, symlink refused.
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        key_file, out = tmp / 'key', tmp / 'config.json'
        key_file.write_text(KEY + '\n')
        subprocess.run([sys.executable, str(ROOT / 'scripts/meshcentral-integration.py'), 'config', '--host', HOST, '--domain', DOMAIN,
                        '--key-file', str(key_file), '--out', str(out)], check=True)
        expect(oct(out.stat().st_mode & 0o777) == '0o600', 'config.json precisa ser 0600')
        expect(json.loads(out.read_text())['settings']['loginCookieEncryptionKey'] == KEY, 'chave gravada')
        link = tmp / 'link.json'
        os.symlink(out, link)
        refused = subprocess.run([sys.executable, str(ROOT / 'scripts/meshcentral-integration.py'), 'config', '--host', HOST, '--domain', DOMAIN,
                                  '--key-file', str(key_file), '--out', str(link)], capture_output=True, text=True)
        expect(refused.returncode != 0 and KEY not in refused.stderr + refused.stdout, 'symlink recusado sem vazar a chave')
        conf = tmp / 'nginx.runtime.conf'
        conf.write_text(generated('direct', True))
        subprocess.run([sys.executable, str(ROOT / 'scripts/meshcentral-integration.py'), 'nginx', '--conf', str(conf), '--domain', DOMAIN, '--host', HOST], check=True)
        expect(mesh.MARK_BEGIN in conf.read_text(), 'CLI nginx')
    print('PASS meshcentral integration: hosts, config.json, nginx in direct/cloudflare_proxy/cloudflare_tunnel, idempotence, CLI.')


if __name__ == '__main__':
    main()
