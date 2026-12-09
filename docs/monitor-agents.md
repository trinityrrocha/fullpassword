# Monitoramento: agentes (FullPassword Monitor Agent)

Módulo **Monitoramento** (`monitor`, desligado por padrão; ativado em Configurações > Módulos). Esta é a base do servidor: registro, aprovação, identidade, heartbeat, perfis e configuração central. O painel (Monitoramento > Agentes) e o agente para Windows (`agent/`, em Go) já existem; a telemetria (servidor, agente e painel) já existe; o instalador MSI e a atualização automática do agente vêm em PRs seguintes; o agente para Linux fica para depois.

## Princípios

- O agente **sempre inicia** a comunicação (HTTPS). Nenhuma porta é aberta no cliente.
- Identidade = UUID + par de chaves **Ed25519** gerado no equipamento. Nome, hostname, IP, empresa e unidade são atributos que mudam sem alterar a identidade.
- O servidor só entrega **valores declarativos** de parâmetros conhecidos. Nunca comando, script, executável, caminho de arquivo ou SQL (`monitorProfiles.js` recusa qualquer chave desconhecida).
- Antes da aprovação o agente só envia presença e identificação, e só recebe `{state, server_time}`.
- Todas as ações administrativas exigem Super Admin e são auditadas (`monitor_*`), sem token, chave, assinatura ou valores da configuração.

## Registro e aprovação

1. O Super Admin cria um **link de instalação** (convite: `POST /api/monitor/invites`; validade de 5 min a 30 dias, de 1 a 100 usos, revogável; vinculado a uma empresa, com unidade e perfil opcionais e **aprovação automática opcional, desligada por padrão**; o token `fpmi_…` só aparece na criação e fica guardado como hash SHA-256) ou abre uma **janela de inscrição** (`POST /api/monitor/window`: até 120 min e 50 inscrições, fecha sozinha).
2. O agente chama `GET /api/monitor/agent/instance` (versão da API, id e **chave pública da instalação**, que ele fixa) e depois `POST /api/monitor/agent/enroll` com `{invite?, public_key, hostname, os, os_version, agent_version}`. `public_key` é o Base64 dos 32 bytes da chave Ed25519.
3. O equipamento nasce `pending`; se o link tiver empresa, unidade e perfil, ele já chega **vinculado** (e entra `approved` só se o link tiver aprovação automática). Uma inscrição que falha devolve o uso ao link. Sem link, nasce sem empresa. A mesma chave enviada de novo devolve o mesmo agente. Há limite de 200 pendentes e de 10 tentativas por 15 min por endereço.
4. O Super Admin **aprova** (`POST /agents/:id/approve`: nome, empresa, unidade, perfil; o que veio do link é herdado quando omitido) ou **recusa**. Só então o agente recebe configuração (`config_revision = 1`).

Estados: `pending`, `approved`, `suspended`, `revoked` (final), `rejected`.

**Aviso no sino:** quando uma máquina **nova** se registra e fica aguardando aprovação, o sino de notificações dos Super Admins mostra "Novo equipamento aguardando aprovação" (nome do equipamento e, se o link tinha empresa, a empresa), e o clique abre o Monitoramento. É um evento de auditoria `monitor_agent_pending`, sem token nem chave, com o texto vindo da máquina limitado e sem caracteres de controle. Não toca de novo num reenvio da mesma chave e não toca para equipamentos aprovados automaticamente pelo link. O servidor guarda os dados do aviso só para si: a resposta ao agente continua igual. O aviso por e-mail ainda não existe.


### Código de instalação (uso único)

Em *Monitoramento > Agentes > Adicionar agente* o Super Admin escolhe a **empresa**, dá um **nome** ao agente e uma **validade** (1 hora a 30 dias; padrão 7 dias). O servidor gera um código `XXXX-XXXX-XXXX` (12 símbolos do alfabeto de Crockford, sem I, L, O e U, 60 bits), mostrado **uma única vez**. É um convite de **um uso**, ligado àquela empresa: o equipamento que se instalar com ele entra **aprovado**, na empresa, com o nome dado e a unidade informada, porque um administrador pediu exatamente aquele equipamento. Para outro equipamento, gera-se outro código.

- O servidor guarda só o **hash** do código (com um prefixo próprio, diferente do dos links longos `fpmi_…`). A lista de convites nunca o mostra; a auditoria (`monitor_install_code_created`) registra quem criou e para qual empresa, sem o código.
- A leitura é tolerante: minúsculas, sem hífens, com espaços, `O` por `0` e `I`/`L` por `1` valem o mesmo código; qualquer outra coisa é recusada como um convite inválido, expirado ou usado (mesma resposta, sem dizer qual).
- O instalador **MSI** pede o código em uma janela (ou `msiexec /i … /qn INSTALLCODE=servidor/XXXX-XXXX-XXXX`). O código inclui o endereço do servidor (`servidor/XXXX-XXXX-XXXX`), por isso o mesmo MSI assinado serve a qualquer instalação. O agente confere o código no servidor **antes** de deixar algo instalado: se ele for recusado (inválido, expirado ou já usado), a instalação falha e o computador fica como estava. Numa instalação bem-sucedida o código não aparece no log do instalador. **Limite conhecido:** se a instalação FALHAR, o erro 1722 do próprio Windows Installer registra a linha de comando da ação que falhou, e nela vai o código digitado; um código recusado já não vale, mas numa falha por outro motivo (disco, permissão) ele continua válido, então não compartilhe esse log sem apagar o código. Por linha de comando (suporte): `fpagent.exe install -code servidor/XXXX-XXXX-XXXX`; o parâmetro antigo `-server … -invite XXXX-XXXX-XXXX` continua aceito.
- **Enviar instalador (Super Admin):** em *Monitoramento > Agentes > Instalador (enviar)* o Super Admin pode enviar o MSI pelo painel (até 40 MB, versão `1.2.3`). O envio pede a confirmação da senha (reautenticação própria, `monitor_installer_upload`) e é auditado (`monitor_installer_uploaded`/`monitor_installer_removed`, só versão, SHA-256 e tamanho). O arquivo fica no banco (migration 56, tabela `monitor_installers`, só as 5 versões mais novas, uma linha por versão) e é entregue por `GET /api/monitor/installer/files/:id` como anexo (`application/octet-stream`, `nosniff`, sem cache), só para o Super Admin. O servidor confere que é um pacote MSI e guarda o SHA-256, mas **não verifica a assinatura digital**: informa apenas se o arquivo traz uma assinatura e diz que a validade deve ser conferida no Windows. O botão *Baixar instalador* oferece a maior versão entre a release do GitHub e os arquivos enviados; em empate vale o enviado à mão.
- **MSI de teste sem assinatura:** o workflow `Agent test installer` (execução manual, só commits da `main`) gera `FullPassword-Agent-0.1.N-TESTE-SEM-ASSINATURA.msi` como artefato da execução (14 dias), sem tag nem release. Serve para testar a instalação; nunca pode ser publicado pelo fluxo de release.
- **Baixar instalador:** a aba *Agentes* e o diálogo *Adicionar agente* mostram o botão de download do MSI mais novo. O painel não guarda nem serve o arquivo: `GET /api/monitor/installer` (Super Admin) consulta as releases publicadas do projeto (tags `agent-vX.Y.Z`, nunca rascunhos), escolhe a maior versão que tenha o arquivo `FullPassword-Agent-X.Y.Z.msi`, monta o endereço do download a partir da tag (não confia em URL vinda na resposta) e mostra o SHA-256 calculado pelo GitHub. Resposta em cache por 10 minutos (2 minutos em caso de falha). Sem release publicada, o painel diz isso e o botão não aparece. Releases com certificado de homologação são pré-releases: o painel avisa que o Windows mostrará *Editor desconhecido*.
- Código expirado, revogado (em *Inscrição e links*) ou já usado é recusado. A entrada de cadastro continua limitada por taxa.

## Requisições assinadas do agente

Cabeçalhos: `X-FP-Agent` (UUID), `X-FP-Timestamp` (segundos Unix, tolerância de 120 s), `X-FP-Nonce` (Base64url, 16 a 64 caracteres, único por requisição), `X-FP-Signature` (Base64 da assinatura Ed25519 de 64 bytes).

Texto assinado (linhas separadas por `\n`):

```
v1
<MÉTODO em maiúsculas>
<caminho com query, ex.: /api/monitor/agent/heartbeat>
<timestamp>
<nonce>
<sha256 hex do corpo bruto>
```

O servidor valida formato, relógio, agente e assinatura, e **só depois** registra o nonce (reuso = recusado, proteção contra replay; nonces antigos são apagados). Corpo máximo de 64 KB. Respostas de falha de autenticação são iguais para agente desconhecido e assinatura inválida (`401 MONITOR_AGENT_UNAUTHORIZED`). Agente revogado recebe `403 MONITOR_AGENT_REVOKED` com `state`.

## Heartbeat

`POST /api/monitor/agent/heartbeat` com `{seq, boot_id, hostname, os, os_version, agent_version, local_ips?, applied_revision?, apply_state?, apply_error?}`.

- `seq` cresce sempre. Uma assinatura válida com `seq` que **voltou** indica a mesma identidade em duas máquinas (VM clonada) ou restauração: o agente é suspenso (`duplicate_flag`) até uma pessoa decidir (Retomar reinicia a sequência).
- Resposta de agente aprovado: `{state, server_time, desired_revision, config?}`. `config` vem quando `applied_revision` difere de `desired_revision`: `{revision, settings, signature}`.
- `signature` é a assinatura Ed25519 do **servidor** (chave da instalação, guardada cifrada) sobre `fpcfg1\n<agent_id>\n<revision>\n<JSON canônico das settings>`. O agente confere com a chave fixada no registro; a assinatura não vale para outro agente nem outra revisão.
- `apply_state`: `applying`, `applied`, `rejected` (configuração recusada pelo agente) ou `failed`. Uma configuração inválida mantém a última válida.
- Mudanças de hostname, IP, reinício e versão ficam no histórico do agente sem criar equipamento duplicado.

## Telemetria

`POST /api/monitor/agent/telemetry`, assinada como as demais requisições, com `{samples: [...]}` (1 a 200 amostras, corpo até 64 KiB). Ela **nunca lê nem altera o `seq` do heartbeat**: o reenvio de um lote pela fila offline não pode parecer uma máquina clonada. Só agentes **aprovados** enviam (`403 MONITOR_AGENT_NOT_APPROVED` para os demais). Limite de 120 requisições por 15 min **por agente** (não por endereço, para não prejudicar vários agentes atrás do mesmo NAT).

O agente envia **agregados** por janela (`telemetry_interval`), nunca sondagens cruas. Cada amostra: `t` (UTC, `...Z`; no máximo 48 h no passado e 5 min no futuro), `kind`, `n` (sondagens na janela, 1 a 1000) e os campos do tipo:

| `kind` | `target` | campos |
|---|---|---|
| `ping` | host ou IP | `loss_pct` 0–100, `latency_ms` e `jitter_ms` (0–60000, nulos se tudo se perdeu) |
| `cpu` | — | `used_pct`, `max_pct` |
| `memory` | — | `used_pct`, `max_pct`, `total_bytes`, `free_bytes` |
| `disk` | unidade (`C:`) ou ponto de montagem absoluto | `used_pct`, `total_bytes`, `free_bytes` |

Amostra inválida é **contada e descartada** (`rejected`), nunca derruba o lote: uma fila nunca fica presa por causa de uma amostra ruim. A chave (agente, tipo, destino, janela) torna o reenvio inofensivo (`duplicate`). Resposta: `{accepted, duplicate, rejected, server_time}`. A empresa vigente é gravada **na hora** do recebimento: depois de uma transferência, o histórico antigo continua com a empresa antiga. A tabela `monitor_samples` fica **fora do backup** (alto volume e regenerável) e tem retenção de 30 dias, aplicada de hora em hora.

Leitura, só Super Admin: `GET /api/monitor/agents/:id/telemetry?range=1h|6h|24h|7d` devolve séries agrupadas no servidor (buckets de 1 min, 5 min, 15 min e 1 h; latência e perda ponderadas pelo número de sondagens), e `GET /api/monitor/companies/:id/overview` devolve os agentes da empresa com presença e os últimos valores (amostras com mais de 10 min não aparecem como atuais). A leitura é por id da empresa para que um link somente leitura possa reaproveitá-la no futuro.

## Configuração

Parâmetros (inteiros com limites validados no servidor e de novo no agente): intervalos de ping, DNS, HTTPS, CPU, memória, disco, interfaces, serviços, heartbeat, telemetria e IP público; contagem e timeout de ping; falhas para alerta e sucessos para recuperação; limites de perda, latência, jitter, CPU, memória e disco; chaves `enable_*` por coleta; listas (`ping_targets`, `gateways`, `dns_targets`, `https_targets`, `services`, `interfaces`, no máximo 10, 30 ou 20 itens, sem repetição) e `maintenance_windows`/`working_hours`. Destinos HTTPS: só `https`, porta 443, sem usuário e senha. Sem faixas de rede (CIDR) nos destinos.

Configuração efetiva = padrões, depois perfil, depois ajustes do agente. Perfis iniciais (Econômico, Padrão, Crítico) são somente leitura; duplique para personalizar. Editar um perfil, trocar o perfil ou ajustar um agente gera nova revisão. Troca em massa (`POST /agents/bulk-profile`) mostra o impacto antes e só aplica com `confirm: true`.

## Empresas e histórico

O módulo tem **cadastro próprio de empresas** (`monitor_companies`: nome único sem diferenciar maiúsculas e responsável), sem relação com os clientes do cofre nem com usuários (`GET/POST /companies`, `PUT/DELETE /companies/:id`). Remover uma empresa apaga os links dela, mas é recusado (409 `MONITOR_COMPANY_IN_USE`) enquanto houver equipamentos vinculados. A coluna `monitor_agents.client_id` da migration 49 ficou sem uso.

`monitor_agent_events` guarda cada evento com a empresa vigente **na hora**. Uma transferência (`PUT /agents/:id/link`) registra origem e destino, e o histórico anterior continua com a empresa antiga.

## Link de instalação (sem login)

O link `https://<servidor>/instalar-agente#<token>` pode ser compartilhado com quem vai instalar, sem conta e sem senha. O token fica no **fragmento** da URL, que o navegador não envia ao servidor (não aparece em logs de acesso). A página chama o endpoint público `POST /api/monitor/agent/install-info` com o token no corpo (limite de 60 por 15 min por endereço) e recebe **somente** empresa, unidade, validade e usos restantes; qualquer token desconhecido, expirado, revogado ou esgotado responde o mesmo 404. O responsável, o perfil e os ids nunca saem. A página mostra o comando `fpagent.exe install -server <servidor> -invite <token>`. O download do executável assinado ainda não existe: ele chega com o instalador MSI. Para testes, a CI publica o executável **sem assinatura** como artefato `fpagent-windows-unsigned` (14 dias, com SHA-256) em cada execução do job `agent-windows`; baixe na página da execução no GitHub, confira o hash e rode o comando numa pasta que contenha o arquivo. O agente não tem janela: dar duplo clique só mostra as instruções. O `install` espera até 45 s pelo primeiro registro e informa o resultado; se falhar, mostra as últimas linhas do log (`%ProgramData%\FullPassword\Agent\logs\agent.log`).

## Backup

`monitor_settings`, `monitor_profiles`, `monitor_companies`, `monitor_enrollment_invites`, `monitor_agents` e `monitor_agent_events` entram no backup. Os nonces anti-replay não entram.

## Painel (Monitoramento > Agentes)

Página `/monitoring`, só para o Super Admin e só com o módulo ativo (menu lateral e cartão em Configurações → Módulos).

- **Agentes**: filtros Todos, Aguardando aprovação, Não vinculados, Online, Offline, Suspensos e Revogados (com contagem), busca por nome, hostname, empresa, unidade ou IP, paginação 20/40/100. Aprovar exige a empresa (já preenchida quando veio de um link); unidade e perfil são escolhidos no diálogo. O detalhe mostra resumo, configuração desejada x aplicada, histórico e as ações permitidas no estado atual (renomear, vincular, trocar perfil, ajustes do equipamento, suspender/reativar, revogar e remover; revogar, rejeitar e remover pedem confirmação). Seleção em lote troca o perfil com prévia do impacto antes de confirmar.
- **Empresas**: cadastro (nome e responsável), edição, remoção e **Gerar link** por empresa.
- **Inscrição e links**: abre/fecha a janela de inscrição (minutos e vagas) e lista os links com empresa, usos e estado; **Gerar link** (empresa, unidade, perfil, validade, usos e aprovação automática) mostra link e comando uma única vez, e o link pode ser revogado.
- **Perfis**: lista, cria, duplica, edita (parâmetros em JSON validados pelo servidor), ativa/desativa e mostra os equipamentos que usam cada perfil. Os três perfis iniciais são somente leitura.

**Internet e hardware** (detalhe do equipamento): medidores com a última leitura de CPU, memória e de cada disco (verde até 75 %, amarelo até 90 %, vermelho acima), gráficos de latência, perda, CPU (média e pico), memória e disco, e seletor de período (1 h, 6 h, 24 h, 7 d). Todo gráfico também informa último, mínimo e máximo em texto, e uma falha de medição quebra a linha em vez de desenhar um zero falso. Um equipamento aprovado que ainda não enviou leituras mostra um aviso, não gráficos vazios.

**Painel da empresa** (Empresas > Painel): totais (equipamentos, online, offline, aguardando aprovação) e, por equipamento, as últimas leituras de CPU, memória, disco, latência e perda, com a idade da leitura; leitura com mais de 10 minutos aparece como "sem leitura recente". Atualiza sozinho a cada minuto e abre o detalhe de cada equipamento. Para perda de pacotes, verde abaixo de 5 %, amarelo até 20 %, vermelho a partir de 20 %. É interno (exige login de Super Admin); um link somente leitura para a empresa pode reaproveitar `GET /companies/:id/overview` no futuro.

## Agente Windows

Código em `agent/` (veja `agent/README.md`). Resumo do comportamento no protocolo:

- Primeiro start: gera o par Ed25519, grava a chave **antes** de registrar (uma queda no meio repete com a mesma chave), consulta `GET /instance`, fixa `instance_id` e a chave pública da instalação, e chama `POST /enroll` com o convite (se houver). O convite gasto é apagado do disco.
- Cada ciclo: incrementa e grava `seq`, envia o heartbeat assinado e, se vier `config`, confere a assinatura do servidor (`fpcfg1\n<agent_id>\n<revisão>\n<JSON canônico>`) com a chave fixada, valida com os mesmos limites do servidor e só então aplica. Recusas ficam como `apply_state: rejected` com o motivo; a última configuração válida continua em uso. Revisão menor que a em uso é recusada.
- `revoked` (403 `MONITOR_AGENT_REVOKED`): o agente grava o estado e nunca mais se comunica.
- Intervalo = `heartbeat_interval` da configuração aplicada (padrão 30 s) com variação de ±10 %; falhas usam espera exponencial de 5 s a 5 min.
- O JSON canônico em Go é verificado contra um vetor gerado pelo próprio servidor, e a CI executa o binário real contra o servidor real (registro, aprovação, configuração, nova revisão, detecção de clone, revogação).

### Telemetria no agente

Com a configuração aplicada (só agente aprovado), um executor **separado do heartbeat** coleta nos intervalos da configuração (`ping_interval`, `cpu_interval`, `memory_interval`, `disk_interval`, com as chaves `enable_*`), agrega por janela de `telemetry_interval` e envia lotes assinados. Um ping lento ou um envio que falha nunca atrasa a presença.

- **Coletas (v1):** latência, perda e jitter por destino de `ping_targets` (só IPv4; o nome é resolvido no agente), CPU, memória e todos os discos fixos (letras de unidade). Gateways, DNS, HTTPS, interfaces, serviços, IP público, alertas e janelas de manutenção ficam para uma etapa seguinte.
- **Sem processos externos:** só chamadas diretas ao Windows (`GetSystemTimes`, `GlobalMemoryStatusEx`, `GetDiskFreeSpaceEx`, `IcmpSendEcho`). Nada de `ping.exe`, `wmic`, PowerShell nem contadores de desempenho, cujo texto muda com o idioma. Um teste impede o uso de `os/exec` nesses pacotes. O ping usa `IcmpSendEcho`, que funciona para uma conta de serviço comum (sockets ICMP crus exigiriam administrador).
- **Fila offline em disco** (`telemetry-queue.json`, regravada de forma atômica): no máximo 5000 amostras e 24 h, descartando as mais antigas; se o arquivo estiver danificado, recomeça vazio. Sai do mais antigo para o mais novo, em até 5 lotes de 200 por rodada e com pausa de 10 s entre rodadas, para um acúmulo grande não virar rajada. Falha de rede usa espera de 5 s a 5 min; `400` descarta o lote (ele nunca será aceito); o reenvio depois de uma resposta perdida é reconhecido pelo servidor (`duplicate`), então cada janela fica gravada **uma vez**.
- `fpagent selftest` testa cada coleta neste computador, e o serviço registra uma linha `collector check` por coleta ao iniciar. Isso mostra o que funciona **na conta do serviço** (LocalService), não só na do administrador.
- A CI executa os coletores reais no Windows (inclusive o ping de loopback), confere no serviço instalado que as quatro coletas funcionam como LocalService e roda o binário real contra o servidor real com a telemetria cortada, uma resposta perdida e a volta do enlace.

### Computador removido do painel

O servidor responde o mesmo `401` para assinatura inválida, relógio errado e identidade que ele **não conhece mais** (equipamento revogado e removido do painel), para não revelar quais agentes existem. Por isso o agente distingue os casos: compara o relógio com o cabeçalho `Date` da resposta e, acima de 100 s de diferença (a janela do servidor é de 120 s), avisa que o relógio do Windows está errado e **não** gasta um link. Com o relógio certo, ele se registra de novo **com a mesma chave** e o link guardado em `install -invite`: o servidor que ainda conhece a chave devolve o mesmo agente, e o que a esqueceu cria um novo, já vinculado à empresa do link e aguardando aprovação. A nova identidade começa limpa (sem a configuração aplicada da anterior). Uma tentativa a cada 10 minutos, para não martelar o servidor. Sem link e com a janela fechada, o log diz que é preciso instalar de novo com um link novo.

O `install` só diz "Registrado" quando o servidor **aceitou** o equipamento (um heartbeat respondido depois da instalação); ter uma identidade guardada em disco não prova nada. Se o equipamento foi revogado (e não removido), ele avisa e indica `uninstall -purge`.

### Atualização manual do agente

Ainda não há atualização automática. Para trocar o executável: `fpagent uninstall` (**sem** `-purge`), `fpagent install -server https://...` com o novo `fpagent.exe`. A identidade (chave e sequência) fica em `%ProgramData%\FullPassword\Agent`, então o equipamento continua o mesmo, sem convite novo e sem nova aprovação. A CI confere no Windows que a pasta de estado sobrevive à reinstalação sem `-purge` e some com `-purge`; que a identidade é relida da pasta é coberto pelos testes do armazenamento (DPAPI incluído) e do agente. A chave só nasce depois que o agente alcança o servidor pela primeira vez, para fixar a identidade da instalação.. A versão aparece no painel e na CI vem carimbada com o commit (`0.2.0+abc1234`).

## Acesso remoto (integração)

O FullPassword **não faz acesso remoto** e o agente continua sem executar nada que venha do servidor. O que existe é a ponte para uma ferramenta de acesso remoto que você já usa (RustDesk, CortenDesk, DWService ou outra):

- **ID por equipamento** (`PUT /agents/:id/remote`, `monitor_agents.remote_id`): o ID do equipamento na ferramenta (3 a 64 letras, números, ponto, traço ou sublinhado; espaços são removidos, como em `123 456 789`). Vazio apaga. O histórico registra que o ID mudou, sem copiá-lo.
- **Modelo de URL do navegador** (`GET/PUT /remote-settings`, `monitor_settings.remote_url_template`, em Empresas > Acesso remoto): um único `https` com `{id}` exatamente uma vez, sem usuário e senha, sem fragmento, sem espaços nem aspas. Vazio desliga o link do navegador. A forma do link depende da ferramenta: confira na documentação dela.
- No detalhe do equipamento, **Abrir no RustDesk** (`rustdesk://connection/new/<id>`, que abre o cliente instalado no computador do técnico) e **Abrir no navegador** (o modelo com o ID, em nova aba, `noopener noreferrer`).

Os links são montados no navegador a partir de valores que o servidor já validou e que o navegador valida de novo, então um valor guardado nunca vira script nem esquema estranho. O ID e o modelo **não** aparecem no painel da empresa nem em dados que um link compartilhado possa reaproveitar. Só o Super Admin altera, com auditoria (`monitor_agent_remote_changed`, `monitor_remote_settings_changed`, sem o ID nem a URL).

**CortenDesk** (leitura pública do projeto, sem teste em ambiente real): console web para o servidor e os clientes RustDesk, licença **AGPL-3.0**, em PHP/Laravel com MySQL/MariaDB e Docker, com cliente web no navegador, links de compartilhamento e uma API REST de leitura de dispositivos (`GET /api/v1/devices`, com token de leitura). Foi mantido **fora** do FullPassword de propósito: rodar como serviço separado evita misturar a licença AGPL com o código MIT. Ainda não há integração automática (listar dispositivos pela API e casar com os equipamentos pelo nome); ela depende de confirmar o formato dos dados num ambiente real. O projeto é recente e de um único mantenedor visível, e a versão 2.0 está em beta.

**Colunas legadas.** Uma integração com o MeshCentral existiu por pouco tempo e foi removida. Bancos que chegaram a aplicar as suas migrações ainda têm as colunas `monitor_settings.mesh_*`, `monitor_agents.mesh_node_id` e `monitor_companies.remote_install_url`. Elas ficam **sem uso** e não são apagadas pelo atualizador (as migrações são só aditivas, para que a volta às imagens anteriores continue possível). Se quiser removê-las de um banco de testes: `ALTER TABLE monitor_settings DROP COLUMN IF EXISTS mesh_base_url, DROP COLUMN IF EXISTS mesh_login_key_enc, DROP COLUMN IF EXISTS mesh_domain, DROP COLUMN IF EXISTS mesh_user_view, DROP COLUMN IF EXISTS mesh_user_control, DROP COLUMN IF EXISTS mesh_token_minutes, DROP COLUMN IF EXISTS mesh_embed;` e `ALTER TABLE monitor_agents DROP COLUMN IF EXISTS mesh_node_id;` e `ALTER TABLE monitor_companies DROP COLUMN IF EXISTS remote_install_url;`. Depois disso, não volte a uma versão anterior à remoção.

## Fora desta etapa

Notificação de pendentes (sino/e-mail), alertas e janelas de manutenção, link somente leitura por empresa, instalador MSI e assinatura do executável, atualização automática do agente e agente Linux. O ciclo do serviço (instalar, executar como LocalService, parar, remover) roda num executor Windows da CI; reinicialização do computador, instalação por MSI e queda de energia ainda precisam de teste em máquina real.
