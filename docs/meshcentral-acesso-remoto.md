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
