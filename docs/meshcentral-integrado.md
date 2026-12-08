# MeshCentral integrado ao FullPassword (mesma VM, outro contêiner)

O MeshCentral passa a fazer parte da instalação do FullPassword: roda em **um contêiner próprio na mesma VM**, atrás do **mesmo Nginx**, num **subdomínio do mesmo domínio** (ex.: `acesso.suaempresa.com.br`). O FullPassword abre as sessões remotas dentro do painel (veja `docs/meshcentral-acesso-remoto.md`).

## Como ficou

```
Internet / Cloudflare
        │ HTTPS
        ▼
     Nginx do FullPassword (um só)
        ├─ cofre.suaempresa.com.br  → frontend / backend  (como sempre)
        └─ acesso.suaempresa.com.br → contêiner meshcentral:4430 (HTTP interno)
                                        ▲
        backend ── token de login assinado (chave guardada cifrada) ──┘
```

- **Imagem**: `ghcr.io/ylianst/meshcentral:1.3.2-slim` (oficial), **fixada por digest**. Banco local embutido (suficiente para centenas de equipamentos); dados em volumes Docker.
- **Sem porta publicada**: só o Nginx alcança o MeshCentral, pela rede interna do Compose. O firewall da VM não muda (continua 80/443 e SSH).
- **TLS** termina no Nginx. No modo "IP público" o certificado do FullPassword é **ampliado** para também cobrir o subdomínio (um só certificado, renovado pelo Certbot como sempre). Nos modos Cloudflare, a borda da Cloudflare faz o HTTPS.
- **Mesmo site**: o subdomínio fica no domínio do FullPassword, requisito para o cookie de sessão do MeshCentral funcionar dentro do iframe.
- **Camada opcional**: `docker-compose.meshcentral.yml` é acrescentada ao `COMPOSE_FILE` do `.env`. Quem não instala o MeshCentral não muda em nada.
- **Contêiner endurecido**: `cap_drop: ALL`, `no-new-privileges`, limites de memória e processos, configuração montada somente leitura. (Não está em modo `read_only` porque o MeshCentral grava em vários diretórios próprios; os dados ficam em volumes nomeados.)

## Instalação nova

O `install.sh` pergunta **"Instalar também o MeshCentral? (s/N)"** e o hostname (sugestão `acesso.<seu domínio>`). Para instalar sem perguntas:

```bash
sudo FULLPASSWORD_MESHCENTRAL=1 FULLPASSWORD_MESHCENTRAL_HOST=acesso.suaempresa.com.br ./install.sh
```

Pré-requisito (modo IP público ou Cloudflare Proxy): o registro DNS de `acesso...` já apontando para o servidor. No modo Tunnel a rota no mesmo túnel é criada pelo instalador.

Ao final o instalador executa `scripts/setup-meshcentral.sh`. **Se o MeshCentral falhar, o FullPassword continua instalado e funcionando**; o instalador mostra o comando para repetir.

## Instalação existente

Em uma instalação feita pelo instalador atual (que gerou `docker/nginx.runtime.conf`):

```bash
sudo bash /opt/fullpassword/scripts/setup-meshcentral.sh --host acesso.suaempresa.com.br
```

O que o script faz, nesta ordem, e de forma idempotente (repetir não troca chave, contas nem certificado):

1. Valida o hostname (mesmo domínio, nome próprio) e mostra o plano; pede confirmação (`--yes` pula).
2. Modo IP público: confere o DNS e **amplia o certificado** (o Nginx para por alguns segundos).
3. Acrescenta o bloco do MeshCentral ao Nginx (com cópia de segurança e `nginx -t`; se falhar, restaura) e libera `frame-src` **só para esse hostname** na política do painel.
4. Gera a configuração do MeshCentral com uma **chave de token nova** (`docker/meshcentral.runtime.json`, root, modo 600).
5. Grava `MESHCENTRAL_*` e a camada no `COMPOSE_FILE` do `.env`.
6. Cria, com o servidor parado, as contas `fpview` (só ver), `fpcontrol` (controle) e `fpadmin` (administrador humano). As duas primeiras recebem senhas aleatórias que **ninguém conhece**: o FullPassword entra por token. A senha de `fpadmin` vai só para `/root/fullpassword-install-info.txt` (modo 600).
7. Sobe o contêiner, espera ficar saudável e **configura o FullPassword sozinho** (endereço, chave cifrada, usuários, modo embutido ligado).
8. Modo Tunnel: acrescenta o hostname ao ingress e à rota DNS do mesmo túnel.

Depois, por empresa: crie um grupo de dispositivos no MeshCentral, compartilhe com `fpview` (somente ver a tela) e `fpcontrol` (controle), cole o link de convite em Monitoramento > Empresas > Editar e instale o agente. Roteiro completo em `docs/meshcentral-acesso-remoto.md`.

## Operação

| Tarefa | Como |
|---|---|
| Ver o estado | `docker compose -f /opt/fullpassword/docker-compose.yml ps` (o `.env` já inclui a camada) e `docker logs fullpassword_meshcentral` |
| Atualizar o MeshCentral | Troque `MESHCENTRAL_IMAGE` no `.env` por uma versão nova **com digest**, faça backup antes (abaixo) e rode `docker compose up -d meshcentral`. O WebUpdater do FullPassword **não** atualiza este contêiner. |
| Backup | Os volumes `meshcentral_data` (banco, certificados do servidor, contas) e `meshcentral_files`. Sem os certificados do servidor os agentes instalados deixam de reconhecê-lo. Guarde cifrado e fora da VM. |
| Trocar a chave de token | Gere outra com `openssl rand -hex 80`, edite `docker/meshcentral.runtime.json`, reinicie o contêiner e salve a nova chave em Monitoramento > Empresas > MeshCentral. |
| Desativar | Remova `:docker-compose.meshcentral.yml` do `COMPOSE_FILE`, o bloco `FULLPASSWORD MESHCENTRAL` do Nginx, e `docker compose up -d --remove-orphans`. Os volumes ficam preservados. |

## Segurança, em resumo

- Nenhuma porta nova aberta; o MeshCentral só responde ao Nginx.
- Cadastro público de contas desligado; relé Intel AMT e redirecionamento de porta desligados; autoatualização desligada.
- O Nginx não impõe cabeçalhos de framing ao MeshCentral: ele próprio só aceita ser embutido pela **origem exata** do FullPassword (`allowedFramingOrigins`).
- A chave de token fica na configuração do contêiner (root, 600) e, cifrada, no banco do FullPassword; nunca em log, `argv`, variável de ambiente ou resposta da API.
- O acesso por sessão continua exigindo senha do operador a cada abertura, token de uso único e auditoria sem endereço (veja `docs/meshcentral-acesso-remoto.md`).

## O que foi validado e o que não foi

Validado em CI e/ou laboratório: a configuração gerada contra o MeshCentral **1.3.2 real** (HTTP interno atrás de TLS offload, `health.ashx`, cabeçalho de framing com a origem exata, criação de contas pela linha de comando, login por token e recusa do segundo uso); os blocos do Nginx nos três modos de instalação; a idempotência dos scripts; o `docker compose config` da camada.

**Não validado ainda** (precisa do seu ambiente): a instalação completa em uma VM real, a ampliação do certificado Let's Encrypt, a rota do túnel Cloudflare, o agente Windows e os navegadores.
