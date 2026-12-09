# FullPassword Monitor Agent (Windows)

Agente de monitoramento do módulo **Monitoramento** do FullPassword. Escrito em Go, sem dependências além de `golang.org/x/sys`, e mantido neste mesmo repositório para que servidor e agente evoluam juntos (o contrato do protocolo está em [`docs/monitor-agents.md`](../docs/monitor-agents.md)).

## O que esta versão faz

- Roda como **serviço do Windows** (`FullPasswordAgent`, início automático com atraso, conta `LocalService`, reinício automático em falha).
- **Registra-se** no servidor com um convite de uso único (ou com a janela de inscrição aberta) e fica *aguardando aprovação* no painel.
- Envia **heartbeat** assinado (Ed25519) em intervalo configurável; antes da aprovação só envia presença e identificação.
- Recebe a **configuração central**, confere a assinatura do servidor com a chave fixada no registro, valida os valores com os mesmos limites do servidor e guarda a última configuração válida. Configuração inválida ou mais antiga é recusada e informada ao servidor.
- Nunca executa comando, script ou arquivo vindo do servidor. Só aceita valores de parâmetros conhecidos.
- Não abre porta: toda comunicação parte do agente, por HTTPS.

Telemetria (ping, DNS, HTTPS, CPU, memória, disco), fila offline e atualização do agente vêm nas próximas PRs.

## Segurança

| Item | Como |
|---|---|
| Identidade | UUID do servidor + par Ed25519 gerado no equipamento. A chave privada fica selada com DPAPI (escopo da máquina) em `%ProgramData%\FullPassword\Agent\identity.json`. |
| Pasta de dados | `icacls` deixa só SYSTEM e Administradores (controle total) e LOCAL SERVICE (modificar). |
| Servidor | Endereço só `https://` (sem caminho, usuário ou consulta). A chave pública da instalação é fixada no primeiro contato; outro servidor atrás do mesmo endereço é recusado. |
| Redirecionamentos | Recusados: uma requisição assinada vai exatamente ao endereço configurado. |
| Replay | Cada requisição leva timestamp e nonce únicos. O número de sequência é gravado **antes** de enviar, então nunca se repete após uma queda de energia. |
| Convite | Fica em disco só até o primeiro registro e nunca aparece no log. |
| Logs | `logs\agent.log` (2 MB × 3 arquivos). Sem chaves, convites, assinaturas ou nonces. |

Limitações conhecidas: o executável é distribuído em um **MSI** assinado com o certificado de homologação (autoassinado; veja [`docs/agente-windows-assinatura.md`](../docs/agente-windows-assinatura.md)), e o Windows só confia nele onde o certificado foi instalado; o agente confia na cadeia de certificados do Windows para o HTTPS (não há *certificate pinning*); um agente removido do painel recebe `401` e continua tentando com espera crescente até alguém reinstalar com novo convite.

## Uso

O caminho normal é o **MSI** (duplo clique, ou `msiexec /i FullPassword-Agent-X.Y.Z.msi /qn INSTALLCODE=servidor/XXXX-XXXX-XXXX`): a primeira janela pede o código que o painel mostra em *Adicionar agente*. O código traz o endereço do servidor, então o mesmo MSI assinado serve a qualquer instalação. Se o servidor recusar o código, a instalação falha e nada fica no computador. Pela linha de comando o mesmo vale para `fpagent.exe install -code servidor/XXXX-XXXX-XXXX` (recusa = remove o que instalou e sai com erro).

Instalar como serviço por linha de comando, para suporte e testes (PowerShell **como administrador**):

```powershell
.\fpagent.exe install -server https://monitor.exemplo.com -invite fpmi_...
```

`-invite` aceita o convite longo (`fpmi_...`) ou o **código de instalação** curto (`XXXX-XXXX-XXXX`, de *Adicionar agente*) e é opcional quando a janela de inscrição está aberta no painel. O equipamento aparece em *Monitoramento > Agentes > Aguardando aprovação*.

```powershell
.\fpagent.exe status          # identidade, impressão digital da chave, revisão aplicada, último heartbeat
.\fpagent.exe selftest        # testa as coletas (CPU, memória, disco, ping) neste computador
.\fpagent.exe stop            # ou start
.\fpagent.exe uninstall       # mantém a identidade; use -purge para apagar tudo
```

Para desenvolver ou diagnosticar em qualquer sistema (primeiro plano, pasta de dados à escolha):

```bash
go run ./cmd/fpagent run -server https://monitor.exemplo.com -state-dir ./dados
go run ./cmd/fpagent run -server http://127.0.0.1:3000 -allow-http-loopback -state-dir ./dados -cycles 1
```

`-allow-http-loopback` só aceita `http` para 127.0.0.1/localhost, para testes.

## Desenvolvimento

```bash
cd agent
go vet ./... && go test -race ./...
GOOS=windows go build ./cmd/fpagent
go build -ldflags "-X main.version=0.1.0" -o fpagent ./cmd/fpagent
```

A CI roda: formatação, `vet`, testes com `-race`, compilação cruzada para Windows, o **teste de interoperabilidade** (`backend/scripts/test-monitor-agent-interop.js`, que executa o binário real contra o código real do servidor) e, num executor Windows, os testes (incluindo DPAPI) e um teste de ciclo do serviço (instalar, executar como LocalService, parar, remover).

Estrutura: `cmd/fpagent` (comandos e serviço), `internal/signing` (assinatura e conferência), `internal/canon` (JSON canônico idêntico ao do servidor), `internal/validate` (limites da configuração), `internal/store` (identidade e estado atômicos, DPAPI), `internal/client` (HTTP), `internal/agent` (laço), `internal/sysinfo`, `internal/logfile`.
