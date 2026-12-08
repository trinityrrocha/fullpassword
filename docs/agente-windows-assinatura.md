# Agente Windows: MSI e assinatura

O agente é distribuído como um **MSI** (`FullPassword-Agent-X.Y.Z.msi`). O EXE é compilado no GitHub; a **assinatura** é feita fora do GitHub, na máquina Windows de quem tem a chave; o MSI é publicado **exatamente** como saiu da assinatura. Nenhuma chave privada existe no GitHub.

## O certificado atual

| | |
|---|---|
| Tipo | **Autoassinado**, criado localmente (`CN=Fullpassword`), RSA 3072, SHA-256, uso: assinatura de código |
| Validade | 08/12/2026 a 08/12/2027 |
| SHA-1 | `73F15801FBB5556E62E7773D64A1929B8A45D0B2` |
| SHA-256 | `E93B53F34E0FCF4DB74F9B76C4FCCE30AB95ED8054D30E38924C06F3600D1D86` |
| Parte pública | `agent/packaging/windows/trust/Fullpassword-CodeSigning.cer` (fixada em `signing-policy.json`) |
| Chave privada | Na conta do Windows que criou o certificado, **não exportável**. Nunca vai ao repositório nem ao GitHub |

**O que isso resolve e o que não resolve.** Garante integridade e origem *para quem confia no certificado*: a CI e o painel conferem que o MSI foi assinado por ele. Mas o Windows **não confia** num certificado autoassinado por padrão: em qualquer computador sem o `.cer` instalado, o instalador aparece como *Editor desconhecido* e o SmartScreen avisa. Por isso este certificado serve para **homologação**. Para os computadores dos clientes, o caminho continua sendo um certificado de uma autoridade ou a assinatura gratuita da SignPath Foundation (abaixo).

## Fluxo de uma release

1. **Tag.** `git tag agent-v0.3.0 <commit-na-main> && git push origin agent-v0.3.0`. A CI (`agent-release.yml`) roda os testes, compila o EXE e cria um **rascunho** de release com `fpagent-0.3.0-unsigned.exe`. Tags fora da `main` são recusadas.
2. **Assinar o EXE** no seu Windows (mesma conta do certificado; precisa do Windows SDK, para o `signtool`, e da CLI `gh` autenticada):

   ```powershell
   gh release download agent-v0.3.0 --pattern 'fpagent-*-unsigned.exe'
   .\scripts\windows\Sign-FullPasswordAgent.ps1 -Path .\fpagent-0.3.0-unsigned.exe -Output .\fpagent-0.3.0-signed.exe
   gh release upload agent-v0.3.0 .\fpagent-0.3.0-signed.exe
   ```
3. **Gerar o MSI** a partir do EXE assinado: `gh workflow run agent-release.yml -f stage=package-msi -f tag=agent-v0.3.0`. A CI confere a assinatura do EXE e anexa `FullPassword-Agent-0.3.0-unsigned.msi`.
4. **Assinar o MSI:**

   ```powershell
   gh release download agent-v0.3.0 --pattern 'FullPassword-Agent-*-unsigned.msi'
   .\scripts\windows\Sign-FullPasswordAgent.ps1 -Path .\FullPassword-Agent-0.3.0-unsigned.msi -Output .\FullPassword-Agent-0.3.0.msi
   gh release upload agent-v0.3.0 .\FullPassword-Agent-0.3.0.msi
   ```
5. **Publicar:** `gh workflow run agent-release.yml -f stage=publish -f tag=agent-v0.3.0`. A CI só publica se **tudo** for verificado: assinatura do EXE e do MSI (certificado fixado, carimbo de tempo, cadeia válida), o EXE dentro do MSI ser byte a byte o assinado e a release ainda ser rascunho. Gera `SHA256SUMS.txt` e a página da release (o que monitora, para onde envia, como instalar e desinstalar). Enquanto o certificado for autoassinado, a release sai marcada como **pré-lançamento**.

Se qualquer verificação falhar, o rascunho **não é publicado** e a última release válida continua sendo a servida. Uma release já publicada nunca tem seus arquivos substituídos.

## Confiar no certificado nas máquinas de homologação

No PowerShell **como administrador**, com o `.cer` na pasta atual:

```powershell
Import-Certificate -FilePath .\Fullpassword-CodeSigning.cer -CertStoreLocation Cert:\LocalMachine\Root
Import-Certificate -FilePath .\Fullpassword-CodeSigning.cer -CertStoreLocation Cert:\LocalMachine\TrustedPublisher
```

Quem tem a chave passa a poder assinar código que essas máquinas aceitam. Limite isso às máquinas de teste, mantenha a chave só na conta que a criou e **remova** o certificado quando migrar para uma autoridade (`certmgr.msc`).

## Instalar com o MSI

```powershell
msiexec /i FullPassword-Agent-0.3.0.msi /qn SERVER=https://seu-servidor INVITE=fpmi_...   # nova instalação
msiexec /i FullPassword-Agent-0.4.0.msi /qn                                                 # atualização: reaproveita servidor e identidade
msiexec /x FullPassword-Agent-0.4.0.msi /qn [PURGE=1]                                       # PURGE=1 também apaga identidade, configuração e logs
```

O arquivo assinado é o mesmo para qualquer instalação do FullPassword: o endereço do servidor e o convite vão na linha de comando (ou no código de instalação, na próxima etapa), nunca dentro do pacote. O convite fica oculto no log do instalador. Sem `SERVER` e sem instalação anterior o pacote se recusa a instalar, em vez de deixar o computador sem serviço. A janela que pede o código é a próxima etapa.

## Validade e renovação

O certificado expira em **08/12/2027**. Como a assinatura tem carimbo de tempo, os MSI já assinados continuam válidos depois disso, mas **novas** assinaturas precisam de um certificado novo. Para trocar: coloque o `.cer` novo em `agent/packaging/windows/trust/` e atualize `signing-policy.json` (arquivo, SHA-1, SHA-256, `trust`). A conferência da CI recusa um `.cer` que não bata com a política.

## O que a CI valida a cada PR

`agent-packaging.yml` roda num Windows limpo, com um certificado **descartável criado no próprio job**: instala o MSI (e confere que o convite não vaza no log), atualiza sem parâmetros, desinstala, usa `PURGE=1`, e testa o pipeline de assinatura: assinatura válida passa; arquivo sem assinatura, adulterado, sem carimbo de tempo, assinado por **outro** certificado confiável, ou com `.cer` trocado são **recusados**.

## Runner Windows auto-hospedado (futuro, não ativado)

Para automatizar as etapas 2 e 4, é possível registrar um runner Windows na máquina da conta que tem a chave. **Nada disso está ligado e não foi testado.** Se for usado, o risco é real: quem consegue rodar um workflow nesse runner assina código com a sua chave. Regras mínimas:

- o runner roda **só** workflows disparados por tag ou `workflow_dispatch`, **nunca** `pull_request` (repositório público);
- grupo de runners restrito a este repositório, com um *environment* `agent-signing` que exige aprovação de um revisor antes de cada job de assinatura;
- conta do Windows dedicada, sem privilégios de administrador, dona da chave;
- os jobs de assinatura chamam o **mesmo** `Sign-FullPasswordAgent.ps1`, baixando e enviando os arquivos com `gh`, entre `build-exe` e `package-msi`, e entre `package-msi` e `publish`.

## Caminho para a SignPath Foundation (produção)

A SignPath assina projetos de código aberto gratuitamente, com o certificado emitido à fundação (o editor exibido será *SignPath Foundation*). Os termos exigem, entre outros: licença aprovada pela OSI (a MIT serve), projeto **já publicado** no formato a assinar, equipe com 2FA no GitHub e na SignPath, seção *Code signing policy* na página do projeto, aviso de privacidade exibido na instalação (já está na janela de licença do MSI) e desinstalação documentada. Cada pedido de assinatura precisa de **aprovação humana** na SignPath. Ao migrar, só a etapa de assinatura muda; os verificadores passam a apontar para o novo certificado/política.
