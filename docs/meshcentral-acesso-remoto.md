# Acesso remoto com MeshCentral: decisão, laboratório e plano

Este documento reúne a decisão de usar o MeshCentral para o acesso remoto dos dispositivos, o **roteiro de laboratório** que precisa ser cumprido antes de qualquer código, e o plano de implementação que vem depois.

> Tudo o que está aqui sobre o MeshCentral vem da leitura da documentação pública em 07/12/2026. **Nada foi testado.** O laboratório existe para confirmar ou derrubar cada ponto marcado como "validar". Registre os resultados na tabela do fim, **sem colar chaves, tokens ou senhas**.

## Decisão

- O acesso remoto (desktop, terminal e arquivos) é feito pelo **MeshCentral**, em um **servidor separado** do FullPassword.
- O FullPassword **embute** a tela do MeshCentral num iframe, usando o token de login documentado. Quem recebe o token e o registro de quem abriu qual equipamento ficam com o FullPassword.
- O agente do FullPassword **continua só monitorando**, sem executar comandos do servidor. O acesso remoto vem de um segundo agente (o do MeshCentral), com privilégio separado.
- Não vamos: derivar o agente do DWService (o servidor e o protocolo dele não são públicos) nem construir um visualizador próprio do protocolo do MeshCentral (o protocolo em tempo real não é documentado).

Por que o MeshCentral: licença Apache-2.0 no servidor (compatível com o repositório MIT), feito em Node.js, mantido com frequência (versão 1.3.2 de 25/11/2026), com acesso remoto pelo navegador, grupos de dispositivos, permissões por grupo, 2FA e um mecanismo oficial para ser embutido em outra página.

## Arquitetura alvo

```
Técnico (navegador) ──> FullPassword (pw.exemplo.com)
                          │ confere a permissão e gera um token de login curto
                          ▼
             iframe ──> MeshCentral (acesso.exemplo.com, máquina separada)
                          ▲ conexão iniciada pelo agente (porta 443)
Equipamento: agente FullPassword (monitoramento) + agente MeshCentral (acesso remoto)
```

Regras da arquitetura:

- O MeshCentral fica num **subdomínio do mesmo domínio** do FullPassword. Cookies de terceiros dentro de iframes são bloqueados pelos navegadores modernos; no mesmo domínio o login por token tem mais chance de funcionar (**validar**).
- Atrás de proxy reverso com TLS, Node.js **22.21.1 ou mais novo**, `NODE_ENV=production`.
- Interface administrativa do MeshCentral restrita (VPN ou lista de IPs) e **2FA obrigatório**.
- A chave de token (`loginTokenKey`) permite personificar usuários: ela fica **só no servidor do FullPassword, cifrada**, nunca no navegador.

## Regras de segurança do laboratório

- Máquina separada e **sem dados reais**. Um Windows 11 de teste (máquina virtual) para o agente.
- Nunca exponha a interface administrativa à internet sem restrição.
- Não cole em chat, commit ou captura de tela: chave de token, tokens, senhas, códigos de convite, certificados. Mascare antes de compartilhar.
- Mantenha o MeshCentral atualizado: a versão 1.3.1 pediu atualização urgente por exploração ativa.

## Preparação

Fonte: docs.meshcentral.com (instalação rápida, guia do usuário, agentes, tokens, segurança). Valide cada passo na versão que instalar.

1. **Servidor:** Linux com Node.js 22.21.1 ou mais novo, domínio de teste (subdomínio) e certificado TLS.
2. **Instalação:** diretório dedicado, `npm install meshcentral`, primeira execução com `node node_modules/meshcentral` (baixa cerca de 120 MiB de agentes do GitHub), parar, ajustar o `config.json`, depois rodar como serviço (`--install`). O banco padrão (NeDB, arquivo) serve para o laboratório.
3. **Proxy reverso** (exemplo da documentação, validar): MeshCentral escutando sem TLS na porta interna (4430), `AliasPort` 443, `RedirPort` 800, `TlsOffload` com o IP do proxy e o certificado informado em `certUrl`. No nginx: `proxy_pass` para a porta interna, HTTP 1.1, cabeçalhos `Upgrade` e `Connection`, `Host`, `X-Forwarded-*`, e `proxy_read_timeout`/`proxy_send_timeout` de 330 s (as conexões dos agentes são longas). Inicie o nginx **antes** do MeshCentral.
4. **Primeiro administrador** com 2FA. Depois, desligue o cadastro público de contas (opção do domínio, na documentação de configuração).
5. **Grupo de dispositivos** "Lab" e o agente instalado na VM Windows 11 (botão "Add Agent" do grupo).
6. Para embutir, habilite **somente no laboratório** as opções `allowLoginToken` e `allowFraming` e gere a chave de token (`--loginTokenKey`, conforme a documentação de tokens; só pode haver uma chave, e gerar outra revoga a anterior).

## Roteiro de testes

Para cada teste, registre o resultado e a versão do MeshCentral na tabela do fim.

### T1. Acesso direto
Abra o desktop remoto da VM pelo navegador, e depois por URL (`viewmode=11` desktop, `12` terminal, `13` arquivos; `gotonode`/`node` para o dispositivo; `hide` para esconder cabeçalho, abas e rodapé). Confirme desktop, terminal e arquivos. **Validar:** a qualidade e a latência da tela.

### T2. Iframe com token de login (o teste decisivo)
Numa página HTML de teste em **outro** subdomínio do mesmo domínio, embuta `https://acesso.exemplo.com/?login=TOKEN&viewmode=11&hide=15&node=ID`.
- Funciona sem a tela de login?
- Registre os cabeçalhos de resposta do MeshCentral e do proxy (`curl -I`): `X-Frame-Options`, `Content-Security-Policy` (`frame-ancestors`) e `Set-Cookie` (`SameSite`).
- Repita em Chrome, Edge, Firefox e Safari, e com o MeshCentral em **outro domínio** (para medir o efeito do bloqueio de cookies de terceiros).
- O mecanismo da documentação (`allowFraming`) basta, ou o proxy precisa remover algum cabeçalho?

### T3. Token de login
- Como gerar o token **no nosso backend** (Node.js), sem usar a linha de comando do MeshCentral: o formato está na documentação de tokens? Consegue reproduzir?
- Validade (a versão 1.3.2 menciona minutos configuráveis), uso único ou não, revogação, e o que acontece com o token depois de expirar.
- Os eventos mostram que a ação veio de um token (a versão 1.3.1 diz registrar "Token Event").

### T4. Permissões e separação entre clientes
- Crie usuários com perfis diferentes: só ver a tela (`desktopviewonly`), sem terminal (`noterminal`), sem arquivos (`nofiles`), controle total.
- Crie dois grupos (clientes A e B) e confirme que o usuário do A **não vê nem acessa** o B, inclusive por URL direta com o ID do dispositivo do B.
- Avalie o uso de **domínios** do MeshCentral como fronteira entre clientes. A documentação das versões 1.3.x cita correções de limites de domínio e de permissões, então teste de verdade.

### T5. Identificação do dispositivo
- Formato do ID de dispositivo (comprimento, caracteres). O campo de ID da PR 73 aceita até 64 caracteres simples, então provavelmente precisa de ajuste.
- Como listar os dispositivos (`meshctrl listdevices --json`) e como casar com os equipamentos do FullPassword (nome do equipamento, ID gravado à mão).

### T6. Agente
- Licença do repositório do agente (**MeshAgent**, projeto separado, não lido).
- Instalação: o instalador do grupo já vem configurado com servidor e grupo? Convites por link (`generateinvitelink`)? Instalação silenciosa (parâmetros)? O executável é assinado?
- Rede: o agente só abre conexões de saída? Confira com `netstat` na VM.
- O usuário final vê algum aviso ou precisa consentir quando alguém abre a sessão? Existe aviso na tela?
- Consumo de CPU e memória, e desinstalação limpa.

### T7. Segurança
- 2FA obrigatório (`force2factor`), limite de tentativas de login, restrição por IP.
- Advisories conhecidos: confirme que a versão instalada contém a correção do **GHSA-c7hr-448w-65px** (campo `osdesc` do agente exibido sem escape no painel, relevante porque um agente comprometido poderia atacar o administrador) e que valida a origem do WebSocket (**GHSA-cp68-qrhr-g9h8**, CSWSH). Teste a origem se o FullPassword e o MeshCentral ficarem em origens diferentes.
- A política de conteúdo (CSP) da interface do MeshCentral inclui `unsafe-inline`: avalie o impacto de embuti-la.
- Backup das pastas `meshcentral-data` e `meshcentral-files`. Trocar os certificados do servidor derruba os agentes: teste o procedimento.

### T8. Auditoria e gravação
Quais eventos ficam registrados (quem abriu qual dispositivo, quando), como habilitar e reproduzir a gravação de sessão, e por quanto tempo ficam guardados.

### T9. Carga
Várias sessões abertas ao mesmo tempo, qualidade com relay, e comportamento depois de reiniciar o servidor.

## Critérios para seguir (go / no-go)

Só começamos o código se:
1. T2 funciona (o iframe com token abre a tela direto, em pelo menos Chrome e Edge, com o MeshCentral num subdomínio do mesmo domínio).
2. T3: o nosso backend consegue gerar tokens válidos e curtos sem usar a linha de comando.
3. T4: um usuário de um cliente não acessa dispositivos de outro.
4. T6: a licença do agente é compatível, e o agente se instala sem complicação nos equipamentos.
5. T7: a versão instalada tem as correções dos advisories.

Se o T2 falhar por cookies de terceiros ou cabeçalhos, a alternativa é abrir o MeshCentral em nova aba (já possível com o modelo de URL da PR 73), sem iframe.

## Plano de implementação (depois do laboratório)

Cada fase é uma PR própria, com testes e documentação.

1. **Configuração segura:** endereço do MeshCentral e chave de token cifrada (como as outras credenciais do sistema), com um teste de conexão limitado a uma URL `https` fixa, sem seguir redirecionamentos. Só Super Admin, com auditoria.
2. **Mapeamento de dispositivo:** campo para o ID do MeshCentral no equipamento (ajustando o formato do campo da PR 73) e, depois, a conferência automática pelo nome.
3. **Sessão embutida:** endpoint do Super Admin que gera o token curto e registra o acesso; painel "Acesso remoto" no detalhe do equipamento com o iframe; liberação do domínio do MeshCentral na política de conteúdo do painel (o teste de CSP atual trava isso de propósito) e testes de navegador.
4. **Perfis de acesso:** mapear os papéis do FullPassword para as contas do MeshCentral (só ver a tela versus controle total), com escopo por empresa.
5. **Agentes de acesso remoto:** o botão "Adicionar agente" da empresa passa a orientar a instalação do agente do MeshCentral (grupo por empresa) ao lado do agente de monitoramento; documentação do instalador.
6. **Operação:** atualização do MeshCentral, backup, monitoramento, procedimento de incidente e revisão final de segurança.

Fora do escopo por enquanto: sincronização automática da lista de dispositivos, status "online" do MeshCentral no painel e link compartilhável por empresa.

## Resultados do laboratório local (sandbox)

Um primeiro laboratório rodou no ambiente de desenvolvimento, **sem Windows e sem interface gráfica**, com o MeshCentral **1.3.2** (Apache-2.0) instalado por `npm`, em `localhost`, e um agente Linux real conectado a ele. Ele não substitui o laboratório com Windows e navegadores reais, mas já respondeu os pontos de maior risco. O código de leitura do MeshCentral citado vem do próprio pacote instalado.

| Ponto | Resultado |
|---|---|
| **Formato do token de login** (T3) | O parâmetro `?login=` lê um cookie cifrado com AES-256-GCM, chave de 80 bytes (usa os primeiros 32), `iv(12) + tag(16) + dados`, em base64 com `+` trocado por `@` e `/` por `$`. Conteúdo: `{a:3, u:"user/<domínio>/<usuário em minúsculas>", expire:<minutos>, once:<aleatório>, time:<segundos>}`. O campo `expire` encurta a validade e `once` torna o token de **uso único**. |
| **Token gerado pelo código do FullPassword** | Aceito pelo MeshCentral real (entra logado). Recusados: token reutilizado, expirado, adulterado, de outro domínio e de usuário inexistente. |
| **Chave** | É a `loginCookieEncryptionKey` da configuração (`settings`), 160 caracteres hexadecimais. Foi fixada no `config.json` do laboratório, que é como o FullPassword passa a conhecê-la. |
| **Iframe: cabeçalhos** (T2) | Com `allowedFramingOrigins` (lista de origens, melhor que `allowFraming: true`) o MeshCentral não envia `X-Frame-Options` e envia `Content-Security-Policy: frame-ancestors 'self' <origem do painel>`. |
| **Iframe num navegador real (Chromium)** | **Mesmo site** (`localhost` dentro de `localhost`): o MeshCentral abre logado ("Welcome ..."), sem tela de login. **Outro site** (`127.0.0.1` dentro de `localhost`): falha com "Invalid origin". O cookie de sessão é `SameSite=Lax; Secure; HttpOnly`, então o MeshCentral precisa ficar no **mesmo domínio** do painel (subdomínio). |
| **A política de conteúdo do painel** | Com `default-src 'self'` e sem `frame-src` (como o `docker/nginx.conf` atual) o iframe é **bloqueado** pelo navegador. Liberar o endereço do MeshCentral em `frame-src` resolve. |
| **ID do dispositivo** (T5) | Um agente Linux real conectou e o ID veio como `node//` + 64 caracteres entre letras, números, `@` e `$`. O ID do grupo tem o mesmo formato com `mesh//`. O campo de ID da PR 73 não aceita `@` e `$`, por isso há um campo próprio. |
| **Separação entre clientes** (T4, parcial) | Um usuário que só pertence a um grupo vê **0** dispositivos; depois de ser adicionado ao grupo do dispositivo, vê **1**. Testado com `meshctrl`. A separação por **domínio** e as permissões finas (só ver a tela, sem terminal, sem arquivos) ainda precisam do laboratório real. |

**Ainda sem resposta** (precisa do laboratório com Windows e navegadores): o desktop remoto em si (o agente do laboratório não tinha tela), Firefox e Safari, a licença do agente (**MeshAgent**), o instalador pré-configurado por grupo e a instalação silenciosa, o aviso ao usuário final, a gravação de sessão, a carga e a versão exata dos advisories.

## Operação: o que precisa ser configurado

**No MeshCentral** (`config.json`, seção `settings`; os nomes aceitam maiúsculas e minúsculas):
- `loginCookieEncryptionKey`: 160 caracteres hexadecimais gerados por você (por exemplo `openssl rand -hex 80`). É a mesma chave que vai no FullPassword, e **quem a tem personifica qualquer usuário do MeshCentral**.
- `allowedFramingOrigins`: `["https://pw.seudominio.com"]`, a origem do FullPassword.
- No domínio, desligue o cadastro público de contas (`newAccounts: false`).
- Mantenha o servidor **no mesmo domínio** do FullPassword, por exemplo `acesso.seudominio.com`.

**No nginx do FullPassword** (`docker/nginx.conf`), para o embute funcionar: a política de conteúdo precisa de `frame-src 'self' https://acesso.seudominio.com;`. Sem isso o navegador bloqueia o iframe. Essa linha é uma alteração de implantação sua (o arquivo não é atualizado pelo atualizador de imagens). Enquanto não for feita, o painel funciona abrindo o MeshCentral em **nova aba**.

**No FullPassword** (Monitoramento > Empresas > MeshCentral): endereço, chave, os dois usuários do MeshCentral (um só para ver a tela, outro com controle total), o domínio e a validade do token. Alterar isso pede a sua senha de novo. A chave nunca é exibida depois de salva.

**Por dispositivo**: no detalhe do equipamento, o ID do dispositivo no MeshCentral (`node//...`), que aparece na listagem do MeshCentral.

## Registro de resultados

| Teste | Versão do MeshCentral | Resultado (ok, falhou, parcial) | Observações (sem segredos) |
|---|---|---|---|
| T1 | | | |
| T2 | | | |
| T3 | | | |
| T4 | | | |
| T5 | | | |
| T6 | | | |
| T7 | | | |
| T8 | | | |
| T9 | | | |

## Fontes consultadas

- https://github.com/Ylianst/MeshCentral (README, licença, releases, advisories)
- https://docs.meshcentral.com/ (guia do usuário, instalação rápida, agentes, tokens, segurança, MeshCtrl, plugins)

## Abrir a sessão pelo painel

No detalhe de um equipamento aprovado com o ID do MeshCentral preenchido, o painel mostra **Ver a tela**, **Controlar a tela**, **Terminal** e **Arquivos**.

- Cada clique pede a senha do operador de novo (por equipamento) e gera um acesso de uso único, válido por poucos minutos (1 a 30, configurável).
- **Ver a tela** usa o usuário somente de visualização. Controle, terminal e arquivos usam o usuário de controle.
- Equipamento pendente, suspenso ou revogado não abre sessão.
- O endereço de acesso não é guardado; a auditoria registra só quem abriu, o equipamento, o tipo e se foi com controle.
- Com **Abrir nesta página** ligado, a tela aparece dentro do FullPassword. Isso exige `frame-src 'self' https://<endereço do MeshCentral>` no `docker/nginx.conf` e `allowedFramingOrigins` no MeshCentral. Sem isso, deixe desligado e a sessão abre em nova aba.
- Ao encerrar, o painel envia o quadro para `/logout` do MeshCentral, para não deixar uma sessão aberta no navegador. Recomenda-se também um tempo de sessão curto no MeshCentral.

## Instalar o acesso remoto em cada empresa

1. No MeshCentral, crie um **grupo de dispositivos** por empresa (tipo agente). Os dispositivos de uma empresa ficam só no grupo dela.
2. No grupo, gere o **convite de agente** (Adicionar agente > Link de convite) e copie o endereço (`https://acesso.seudominio.com/agentinvite?c=…`).
3. No FullPassword (Monitoramento > Empresas > Editar), cole o endereço em **Link de instalação do acesso remoto**. Ele só aceita https com nome de host. Na lista de empresas aparece **Instalar acesso remoto**: é o link que o técnico abre no computador do cliente.
4. Depois de instalado, copie o ID do dispositivo (`node//…`) do MeshCentral para o detalhe do equipamento no FullPassword. As sessões passam a funcionar.

O agente do MeshCentral é separado do agente de monitoramento do FullPassword. O de monitoramento só mede e reporta; quem executa acesso remoto é o do MeshCentral.

## Operação do servidor MeshCentral (VM separada)

- **Instalação**: Node.js LTS, `npm install meshcentral` em um diretório próprio, executando como serviço com um usuário sem privilégios. Banco: o padrão (NeDB) serve para poucos dispositivos; para mais, MongoDB ou PostgreSQL.
- **HTTPS**: coloque o MeshCentral atrás de um proxy reverso (nginx) com certificado válido no subdomínio, `TLSOffload` configurado e `trustedProxy` com o IP do proxy. Não exponha a porta interna.
- **Contas**: `newAccounts: false`, senha forte e segundo fator no administrador, e os dois usuários que o FullPassword usa (visualização e controle) **sem senha utilizável por pessoas**, porque o acesso deles vem só pelo token.
- **Sessões**: configure um tempo de sessão curto (`sessionTime`) e mantenha a validade do token no FullPassword em poucos minutos.
- **Backup**: a pasta `meshcentral-data` (inclui `config.json`, certificados do servidor e banco). Sem os certificados os agentes instalados deixam de reconhecer o servidor. Guarde o backup cifrado e fora da VM.
- **Atualização**: `npm update meshcentral` com backup antes; leia as notas da versão. Os agentes se atualizam sozinhos pelo servidor.
- **Rotação da chave**: gere uma nova `loginCookieEncryptionKey`, atualize no MeshCentral, reinicie e salve a nova no FullPassword (pede a sua senha). Faça isso também se houver suspeita de vazamento.
- **Rede**: libere para a internet só a porta HTTPS do proxy; o FullPassword precisa alcançar `https://acesso…/health.ashx` (botão **Testar conexão**).

## Roteiro de teste para quem opera (resultado a enviar, sem senhas, chaves ou links com código)

1. Suba o MeshCentral conforme acima e confirme que `https://acesso…/health.ashx` responde `ok`.
2. Configure o FullPassword (Monitoramento > Empresas > MeshCentral), clique em **Testar conexão** e confirme "O MeshCentral respondeu".
3. Crie o grupo e o convite de uma empresa de teste; cole o link na empresa e instale o agente em **um** Windows de teste.
4. Informe o ID do dispositivo (`node//…`) no equipamento (aprovado) e abra **Ver a tela**: deve pedir a sua senha, e mostrar a tela sem pedir login no MeshCentral.
5. Abra **Controlar a tela**, **Terminal** e **Arquivos**: devem funcionar só com o usuário de controle.
6. Feche a sessão e confirme que o MeshCentral não ficou logado (abra `https://acesso…` em outra aba: deve pedir login).
7. Copie o endereço de uma sessão já usada e abra de novo em janela anônima: **não** deve entrar (uso único).
8. Com o modo embutido desligado, confirme que abre em nova aba; com ele ligado (e `frame-src` no nginx), que abre dentro do painel.
9. Suspenda o equipamento no FullPassword: **Ver a tela** deve ser recusado.
10. Em Auditoria, confira que cada abertura aparece com quem abriu, o equipamento e o tipo, e **sem** endereço ou token.
