## FullPassword Monitor Agent {{VERSION}}

Agente de monitoramento do módulo **Monitoramento** do FullPassword, para Windows 10/11 e Windows Server 2016 ou mais novo (x64).

### O que ele monitora
Nome do computador, versão do Windows, endereços IP locais, uso de CPU, memória e disco, testes de conectividade (ping, DNS e HTTPS) a destinos definidos pelo servidor e inventário de hardware e software. Ele **não** executa comandos ou arquivos recebidos do servidor, não captura tela, teclado nem conteúdo de arquivos e não abre portas.

### Para onde envia os dados
**Somente** ao servidor FullPassword cujo código de instalação você informou, por HTTPS, com requisições assinadas pela chave do próprio computador. Nenhum outro destino.

### Instalar
1. No painel do FullPassword: *Monitoramento > Agentes > Adicionar agente*. Escolha a empresa, dê um nome ao agente e copie o **código de instalação** (`servidor/XXXX-XXXX-XXXX`, vale para um único equipamento).
2. No computador, **execute este MSI** (duplo clique, como administrador). A primeira janela pede o código: cole-o e avance. Se o servidor recusar o código (inválido, expirado ou já usado), a instalação falha **sem alterar nada** no computador: gere outro código e tente de novo.

Instalação silenciosa (sem janelas), por exemplo para uma ferramenta de distribuição:

```
msiexec /i FullPassword-Agent-{{VERSION}}.msi /qn INSTALLCODE=servidor/XXXX-XXXX-XXXX
```

O pacote instala o serviço `FullPasswordAgent` (início automático, conta `LocalService`) e guarda a identidade em `%ProgramData%\FullPassword\Agent`. Para **atualizar**, rode o novo MSI sem parâmetros: o servidor e a identidade são reaproveitados.

### Desinstalar
*Configurações > Aplicativos* ou `msiexec /x FullPassword-Agent-{{VERSION}}.msi /qn`. Para apagar também a identidade, a configuração e os logs: acrescente `PURGE=1`.

### Assinatura
{{SIGNING}}

SHA-256 do MSI: `{{MSI_SHA256}}` (arquivo `SHA256SUMS.txt`).
