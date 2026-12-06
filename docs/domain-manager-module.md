# Módulo Domain Manager

Lista de domínios com vencimento, servidores DNS, DNSSEC e certificado SSL, consultados por RDAP. O módulo vem **desativado**; o Super Admin o liga em Configurações → Módulos.

## O que a primeira fase entrega
- Lista paginada (20/40/100) com busca e ordenação por nome, vencimento ou última consulta.
- Domínios cadastrados à mão (um a um ou colando uma lista de até 200) e domínios do catálogo do SPFBL (entram sozinhos, só o nome).
- Consulta automática de todos os domínios. Cadência adaptativa: a cada N dias (padrão 7, configurável de 1 a 30) enquanto faltar mais de 30 dias para o vencimento, e **diária** dos 30 dias antes do vencimento em diante e enquanto o domínio estiver vencido. O intervalo nunca passa do dia em que a janela de 30 dias abre.
- Botão de consulta (`SearchAlert` (nome antigo do ícone search-exclamation-point, presente na versão do lucide-react travada no lockfile)) em cada linha: consulta na hora, atualiza a data e abre os detalhes. Intervalo mínimo de 30 s por domínio e limite por conta.
- Detalhe: vencimento, registro, registrador, status, servidores DNS, DNSSEC, certificado SSL e mudanças detectadas entre consultas.
- Integração com os cofres (lupa no modal do cofre) e API de apoio entram nas fases seguintes.

## Alertas de vencimento (fase 2)
- **Engrenagem** (`Settings`) em cada domínio abre o modal de alertas: interruptor de alertas, vários e-mails (até 20) e o checkbox **Notificar os administradores**, que dispensa digitar o e-mail deles. Com os alertas ligados é preciso ao menos um e-mail ou o checkbox. A lista mostra `Alertas ativos (N e-mails + administradores)` ao lado do domínio.
- **Quando avisa**: os mesmos passos do aviso de vencimento dos cofres: 30, 15 e 5 dias antes, no dia do vencimento e diariamente até 10 dias depois. Cada passo dispara na **primeira passada** em que o domínio entra na faixa (e não só no dia exato), então um dia perdido não vira um aviso perdido. Quando faltar pouco e nenhum passo anterior foi visto, vai só o passo atual.
- **Uma vez só**: cada (domínio, data de vencimento, passo, destinatário) é reservado no banco **antes** do envio e liberado se o envio falhar. Duas instâncias não enviam em dobro, uma falha tenta de novo depois de 1 hora, e renovar o domínio (nova data) recomeça a sequência.
- **Administradores**: com o checkbox, todos os Super Admins ativos recebem o e-mail e o sino de "Notificações recentes" mostra o aviso (selo "Atenção", abre `/domains`). Sem o checkbox não há aviso no sino.
- **Aviso dos cofres**: o aviso que já existe (data digitada no cofre) continua igual. Se um endereço já é coberto por ele para o mesmo domínio, o Domain Manager não envia um segundo e-mail a esse endereço. A unificação completa vem com a fase dos cofres.
- O corpo do e-mail traz domínio, data e dias restantes, sem dados do registro. A auditoria guarda só a quantidade de e-mails, nunca os endereços.
- O agendador avalia os alertas a cada 10 minutos. Migration `36_domain_manager_alerts.sql`: tabelas `dm_alert_settings` e `dm_notifications_sent`.
- Rotas novas: `GET|PUT /api/domain-manager/domains/:id/alerts` (Super Admin).

## Acesso de usuários (fase 3)
- O Super Admin vê e administra tudo. Uma conta comum só acessa o módulo com **liberação no cadastro**: aba **Domain Manager** no modal de usuário (Gestão de Equipe), visível só para o Super Admin e só com o módulo ativo, ao lado da aba do SPFBL. Vale para criar e para editar o usuário.
- O acesso é **somente leitura** a **1 a 100 domínios escolhidos**: o usuário vê a lista (busca, paginação 20/40/100), abre os detalhes (status, DNS, DNSSEC, SSL e mudanças) e usa o botão de consulta. Não cadastra, não importa, não remove, não vê nem configura alertas e não altera as consultas automáticas. Esses controles nem aparecem na tela dele.
- **Escopo no servidor**: a lista, o detalhe e a consulta só alcançam os domínios liberados. Um domínio fora da liberação responde **404** (não 403), para não revelar que ele existe; a busca nunca sai do escopo. Para o usuário comum a resposta não traz as configurações nem o resumo de alertas.
- **Vale a cada requisição**: revogar, desativar a conta, desligar o módulo, ou remover o domínio do sistema tira o acesso na hora. Um admin que não é Super Admin não tem acesso implícito. O Super Admin não recebe liberação (já tem acesso).
- Conceder ou revogar exige **reautenticação** ligada ao usuário-alvo (propósito `domain_manager_access:<id>`), como no SPFBL, e é auditado (`domain_manager_access_saved` e `domain_manager_access_revoked`, com o alvo e a quantidade de domínios). Salvar sem mexer na aba não pede reautenticação.
- Migration `37_domain_manager_user_access.sql` (`dm_user_access`, `dm_user_domains`). Rotas: `GET /domains`, `GET /domains/:id` e `POST /domains/:id/check` aceitam também contas liberadas; `GET /access`, `GET /access/domains`, `PUT|DELETE /access/:userId` são do Super Admin.

## Autenticação de e-mail: SPF, DKIM e DMARC (fase 5a)
Verificação **somente por DNS**, feita pelo próprio servidor: nenhum dado sai para serviço externo e não há cota nem custo.
- **Na lista**: três marcadores por linha, com símbolo e texto (nunca só cor): `SPF ✓ -all`, `DKIM ✓ 2 seletores`, `DMARC ⚠ p=none`. Os estados são válido, aviso, falha, ausente, **não encontrado** (só DKIM) e **inconclusivo**. O detalhe do domínio mostra o registro, a política, as consultas DNS do SPF (x de 10), os IPs autorizados, os relatórios do DMARC, as chaves DKIM (tipo e tamanho) e as mensagens.
- **Regras**: SPF ausente ou sem registro; mais de um registro, erro de sintaxe, `+all`, mais de 10 consultas DNS, laço entre includes ou include sem SPF são **falha**; `?all`, ausência de `all`, `ptr` e muitas consultas sem resposta são **aviso**; `~all` é aceito (com nota) e `-all` é o mais rígido. DMARC `p=none`, sem `rua=`, `pct` abaixo de 100 e `sp=none` são aviso; mais de um registro ou política inválida é falha. No DKIM, uma chave de 2048 bits ou Ed25519 basta para ficar válido; só chaves de 1024 bits é aviso.
- **O limite do DKIM**: o DNS não lista os seletores de um domínio. O sistema procura os da lista padrão (ajustável nas configurações) mais os cadastrados na configuração do domínio. "Não encontrado" significa apenas "não está entre os testados", nunca "não usa DKIM". Se o domínio responde a qualquer seletor (curinga), isso é detectado e nada é listado.
- **O DMARC de subdomínios** não herda do domínio principal nesta fase: um nome sem registro mostra "Nenhum registro DMARC neste nome".
- **DNS inconclusivo nunca vira "ausente"**: falha do resolvedor, tempo esgotado ou recusa mantêm o último dado conhecido, não geram linha em "Mudanças detectadas" e a verificação é repetida em 6 horas. Só uma resposta clara do DNS ("não existe") conta como ausência.
- **Limites de segurança**: cada domínio tem um orçamento de consultas (60) e de tempo (25 s), porque os `include:` de um SPF são controlados por terceiros. Nomes com macros do SPF são contados, mas nunca consultados.
- **Agenda própria**: padrão de 7 dias (1 a 30), em coluna separada da consulta RDAP. Um Registro.br limitando as respostas **não** atrasa as verificações de DNS nem os alertas.
- **Configurações**: o ícone no cabeçalho da página abre o card de configurações do Domain Manager (intervalos, verificação de e-mail ligada ou desligada, lista de seletores DKIM e servidores DNS opcionais, até 4 endereços IP; vazio usa o DNS do sistema). A engrenagem de cada domínio ganhou a verificação ligada ou desligada daquele domínio e os seletores extras.
- **Mudanças detectadas**: mudança de estado do SPF, DKIM ou DMARC, da política DMARC e do texto do registro SPF. Alertas por e-mail para essas mudanças ainda não existem.
- **Acesso**: administradores veem e configuram tudo. Contas liberadas (fase 3) veem os resultados dos seus domínios, somente leitura, e não veem seletores nem configurações.
- Migration `38_domain_manager_mail_auth.sql`: colunas novas em `dm_settings` e `dm_domains`, tabelas `dm_mail_checks` e `dm_mail_domain_settings` (no backup, como opcionais) e o rol de campos de `dm_changes` ampliado.
- Rotas novas: `GET|PUT /api/domain-manager/domains/:id/mail-settings` (Super Admin). `GET|PUT /settings` agora recebe e devolve todos os campos.

## Lista, opções e gerador de registros
- **Lista**: uma linha de 40 px por domínio, com colunas alinhadas (Domínio, Vencimento, SPF, DKIM, DMARC, SSL, Consulta, ações). A ordenação é feita clicando no título das colunas Domínio, Vencimento e Consulta; a busca fica ao lado dos botões do cabeçalho. A descrição da página aparece como dica (ícone de informação ao lado do título), assim como nas demais páginas.
- **SPF com `~all`** passa a ser **aviso** (antes era só uma nota): o resultado sugere trocar por `-all`, que rejeita e-mail de servidores não autorizados.
- **Opções do card de configurações** (migration `39_domain_manager_report_ssl_options.sql`):
  - *Avisar quando o DMARC não pede relatórios (rua=)*: ligada por padrão. Desligada, um DMARC correto (por exemplo `p=reject`) não recebe aviso só por não ter endereço de relatórios; os demais avisos continuam. Ao mudar essa opção, as verificações de e-mail de todos os domínios são antecipadas para o resultado da lista refletir a regra nova.
  - *Verificar o vencimento do certificado SSL*: ligada por padrão. Desligada, o certificado não é mais consultado, a coluna SSL some da lista e o último valor guardado é apagado na próxima consulta de cada domínio.
- **Gerador de registros** (ícone ao lado do card de configurações, Super Admin): monta o texto de um registro DMARC ou SPF a partir de escolhas e explica cada parte. Só gera texto para copiar e publicar no DNS; nada é enviado a lugar nenhum. O SPF conta as consultas DNS diretas (máximo 10) e avisa quando o registro passa de 255 caracteres.
- **Sincronização de domínios com os servidores WHM** (migration `41_domain_manager_domain_sync.sql`): o botão "Sincronizar domínios" (ícone de setas circulares) e uma rotina automática trazem para a lista os domínios novos dos servidores WHM cadastrados no módulo SPFBL. Cada servidor é consultado em sequência (um que falha não interrompe os outros) e a mensagem diz quantos domínios entraram e qual servidor falhou. A rotina automática é parametrizável no card de configurações (ligada por padrão, a cada 1, 2, 3, 4, 6, 8, 12 ou 24 horas; padrão 6) e usa o mesmo caminho do botão; o turno é reservado no banco antes da consulta, então reinício ou segunda instância não a repetem. Exige o módulo SPFBL ativo (é lá que os servidores são cadastrados). O botão tem intervalo mínimo de 30 segundos e `POST /api/domain-manager/domains/sync` fica atrás do Super Admin.
- **Card de configurações**: mais largo, uma configuração por linha (nome e explicação à esquerda, controle à direita) e interruptores menores.
- **Veredito antigo de `~all`**: a lista mostra como aviso (com a sugestão de `-all`) mesmo o resultado gravado antes desta mudança, e a migration 41 antecipa a próxima verificação desses domínios.

## Como a consulta funciona
- **RDAP** (RFC 9083). O servidor de cada extensão vem da tabela pública da IANA (`data.iana.org/rdap/dns.json`, renovada a cada 24 h); `.br` usa `rdap.registro.br`. O endereço do registro nunca vem do usuário.
- **Extensões sem RDAP** na tabela (por exemplo `.io`, `.co`, `.de`) aparecem como "Extensão sem consulta RDAP"; a data de vencimento delas depende da fase de API de apoio.
- Registros que não publicam data (alguns `.br` institucionais) aparecem como "Sem data de vencimento publicada".
- A data é a do dia em Brasília (o RDAP envia um instante, não um dia).
- **Ritmo e proteção**: no máximo 1 consulta por segundo por registro, 5 domínios por rodada de 1 minuto. Três respostas de limite seguidas (o Registro.br responde 403 de forma intermitente) pausam as rodadas por 15 minutos. Falhas repetem em 6 h (1 h se for limitação).
- **Privacidade (LGPD)**: dados de titular (CPF/CNPJ, contatos) são descartados na entrada e nunca gravados nem registrados em log. Fica só o nome do registrador.
- **SSL do domínio raiz**: aperto de mão TLS na porta 443, sem enviar dados; lê validade, emissor e protocolo mesmo de certificado vencido ou não confiável. Como o nome é digitado por usuários, a conexão aceita só IPv4 público e é fixada ao IP resolvido, com prazo curto.

## Agendamento e reinício
A fila vive no banco: o turno de cada domínio é reservado com um `UPDATE` condicional (`SKIP LOCKED`), então reinício do backend ou uma segunda instância não duplicam consultas, e um turno reservado que não terminou volta à fila em 30 minutos. Não usa lock consultivo.

## Dados
Tabelas `dm_settings`, `dm_domains`, `dm_snapshots` (último resultado), `dm_changes` (mudanças), `dm_alert_settings`, `dm_notifications_sent`, `dm_user_access`, `dm_user_domains`, `dm_mail_checks` e `dm_mail_domain_settings`. Migrations `35_domain_manager.sql` a `38_domain_manager_mail_auth.sql`, aditivas; entram no backup como opcionais.

## API (`/api/domain-manager`, Super Admin, módulo ativo)
`GET /domains`, `POST /domains`, `POST /domains/import`, `GET /domains/:id`, `DELETE /domains/:id` (só os manuais), `POST /domains/:id/check`, `GET|PUT /settings`.

## Não verificado
A consulta foi testada com respostas simuladas e verificada à mão contra respostas reais do RDAP, mas o ritmo aceito pelo Registro.br deve ser medido na rede onde o sistema roda.

## Reputação em listas de bloqueio (RBL)

Verifica se os servidores de e-mail de cada domínio estão em listas públicas de bloqueio (Spamhaus, SpamCop, Barracuda, DroneBL, PSBL, SPFBL, SpamRats e a lista de
domínios do Spamhaus). **Desligada por padrão**; liga-se em *Configurações do Domain Manager → Reputação em listas de bloqueio* (migration
`46_domain_manager_rbl.sql`). A consulta é feita pelo **DNS**, com o mesmo princípio do plugin [check_rbl](https://github.com/matteocorti/check_rbl) de Matteo Corti: o endereço
IPv4 é invertido e consultado como `<ip invertido>.<zona da lista>`; uma resposta em `127.0.0.0/8` é "listado", um nome que não existe é "não listado". É uma implementação
própria em Node desse protocolo público, **sem usar código do check_rbl** (ele é GPL-3 e o FullPassword é MIT; também evita instalar Perl na imagem). As listas de domínio
(Spamhaus DBL) são consultadas como `<domínio>.<zona>`.

- **Quem é verificado**: os servidores de e-mail (MX, até 5) de cada domínio ativo e seus endereços IPv4 públicos (até 6; um domínio sem MX usa o próprio domínio; endereços
  privados e reservados nunca são consultados). Só as listas escolhidas na configuração são consultadas, e só as do catálogo.
- **Resultado por domínio**: *Limpo*, *Listado* (com a lista, o endereço e **todos** os códigos devolvidos), *Verificação parcial*, *Sem resposta* ou *Sem endereço*.
  **Limpo só aparece quando todas as listas escolhidas responderam de forma conclusiva, para todos os endereços verificados**. Se alguma lista recusou a consulta ou falhou, um
  servidor de e-mail ficou sem endereço, a lista de servidores ou de endereços foi truncada pelos limites, ou uma lista devolveu um código que o catálogo não reconhece, o resultado é
  **Verificação parcial** (símbolo ⚠ e a razão em palavras no detalhe), mesmo que outras listas tenham respondido "limpo". *Sem resposta* é quando nenhuma consulta foi conclusiva.
  Uma listagem encontrada continua *Listado*, com a indicação de que a verificação não foi completa. Um resultado parcial ou sem resposta **nunca substitui uma listagem** já
  conhecida (ela fica até uma verificação completa dar resposta conclusiva) e o domínio é tentado de novo em 6 horas. O histórico (*Mudanças detectadas*) registra a passagem a *Listado*
  e a saída dela; "parcial" e "sem resposta" não são mudanças de reputação.
- **Como as respostas são lidas** (por lista; `backend/src/services/domainManagerRbl.js`): todos os registros A de uma resposta são lidos, não só o primeiro. Um nome que não existe é
  "não listado" (a única resposta de "limpo"). Todo o intervalo `127.255.255.0/24` é aviso de erro (Spamhaus: consulta por resolvedor público, excesso de consultas, chave, erro de
  digitação) e **nunca** é listagem; o código de erro vence qualquer outro que venha junto. A resposta `REFUSED` do DNS (o SPFBL a usa acima de 10 consultas por segundo) é recusa.
  Spamhaus ZEN (127.0.0.2 SBL, .3 CSS, .4 XBL, .9 SBL DROP, .10 e .11 PBL), Spamhaus DBL (somente `127.0.1.x`: .2, .4, .5, .6 e .102 a .106; `127.0.1.255` é erro por consulta de IP; resposta
  fora de `127.0.1.0/24` é inválida) e SPFBL (127.0.0.2 a .5) têm tabela de códigos documentada: um código fora dela é **desconhecido** (para revisão: não é listagem, não é "limpo", nunca
  confirma uma remoção). Para as listas cuja tabela não foi confirmada em fonte oficial (SpamCop, Barracuda, DroneBL, PSBL), qualquer resposta em `127.0.0.0/8` fora do intervalo de erro é lida
  como listagem (convenção do RFC 5782).
- **SpamRATS** (DYNA, NOPTR, SPAM): continua no catálogo, **mas indisponível**: a consulta exige uma chave de acesso no nome (`<chave>.dyna.spamrats.com`) e o FullPassword ainda não guarda
  credenciais por lista. Não pode ser escolhida nem consultada, mesmo que apareça numa configuração antiga, até haver credenciais válidas.
- **Sem procedimento de remoção**: o FullPassword não mostra links nem instruções de remoção de listas. Os procedimentos só entrarão no catálogo depois de validados em fonte oficial.
- **Coluna RBL** na lista (marcador com símbolo e palavras), seção no detalhe do domínio (endereços verificados e respostas das listas) e uma linha em *Mudanças detectadas*
  quando o veredito passa de limpo a listado ou o contrário. Super Admin vê o botão *Verificar agora* no detalhe.
- **Limites para não estourar o limite de consultas das listas** (todos nas configurações): *domínios por rodada* (1 a 100; os verificados há mais tempo primeiro),
  *intervalo entre as rodadas* (1, 2, 3, 4, 6, 8, 12 ou 24 horas), *máximo de domínios por dia* (1 a 5000, contador no banco por dia de Brasília, reservado antes das
  consultas, então duas instâncias não o ultrapassam) e *intervalo mínimo entre duas verificações do mesmo domínio* (1 a 720 horas). A tela mostra quantos domínios passam por dia
  com os valores escolhidos e o uso de hoje (domínios e consultas). A verificação manual também gasta um domínio do teto diário (HTTP 409 ao esgotar).
  Cada domínio usa até cerca de 60 consultas DNS (limite interno de 400 por verificação).
- **Resolvedor DNS**: o Spamhaus e outras listas **bloqueiam resolvedores públicos** (Google, Cloudflare) e resolvedores abertos. Use o DNS do próprio servidor ou um resolvedor local
  na seção *Servidores DNS* das configurações (as mesmas que as verificações de SPF/DKIM/DMARC usam). Confira as condições de uso de cada lista no site dela (limites de consulta e cadastro); no Barracuda os requisitos não foram confirmados em fonte oficial.
  Um container Unbound dentro do compose continua como item à parte do roteiro.
- **Banco e backup**: migration `46_domain_manager_rbl.sql` (tabelas `dm_rbl_checks` e `dm_rbl_usage`) e `47_domain_manager_rbl_partial.sql` (status `partial` na restrição de `dm_rbl_checks` e a coluna `detail`);
  ambas aditivas e repetíveis. As duas tabelas entram nos backups V1 e V2, no Backup Nuvem e na restauração, como **opcionais**: um pacote feito antes delas não as tem e a restauração o
  aceita sem apagar o que está configurado. As linhas gravadas antes da migration 47 continuam válidas; sem o campo `detail`, a completude delas é desconhecida (não é presumida).
