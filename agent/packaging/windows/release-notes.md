## FullPassword Monitor Agent {{VERSION}}

Agente de monitoramento do módulo **Monitoramento** do FullPassword, para Windows 10/11 e Windows Server 2016 ou mais novo (x64).

### O que ele monitora
Nome do computador, versão do Windows, endereços IP locais, uso de CPU, memória e disco, testes de conectividade (ping, DNS e HTTPS) a destinos definidos pelo servidor e inventário de hardware e software. Ele **não** executa comandos ou arquivos recebidos do servidor, não captura tela, teclado nem conteúdo de arquivos e não abre portas.

### Para onde envia os dados
**Somente** ao servidor FullPassword informado na instalação (`SERVER=`), por HTTPS, com requisições assinadas pela chave do próprio computador. Nenhum outro destino.

### Instalar
No PowerShell **como administrador**, com o convite gerado em *Monitoramento > Agentes*:

```powershell
msiexec /i FullPassword-Agent-{{VERSION}}.msi /qn SERVER=https://seu-servidor INVITE=fpmi_...
```

O pacote instala o serviço `FullPasswordAgent` (início automático, conta `LocalService`) e guarda a identidade em `%ProgramData%\FullPassword\Agent`. Para **atualizar**, rode o novo MSI sem parâmetros: o servidor e a identidade são reaproveitados.

### Desinstalar
*Configurações > Aplicativos* ou `msiexec /x FullPassword-Agent-{{VERSION}}.msi /qn`. Para apagar também a identidade, a configuração e os logs: acrescente `PURGE=1`.

### Assinatura
{{SIGNING}}

SHA-256 do MSI: `{{MSI_SHA256}}` (arquivo `SHA256SUMS.txt`).
