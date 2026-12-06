// Plain-language reading of a send error for the Mailreport e-mails. Most errors are not a problem of the sender's server: the address was typed
// wrong, the mailbox is full or the recipient's server is down. Those are labelled "recipient" so the reader can tell them apart from the few
// that deserve a look ("review"): blocked as spam, sending limit, TLS, message size or a reason that could not be identified.
const CAUSES = Object.freeze({
  typo: { label: 'Erro de digitação no endereço', side: 'recipient', hint: 'O endereço do destinatário parece escrito errado.' },
  domain_not_found: { label: 'Domínio do destinatário não existe', side: 'recipient', hint: 'O domínio depois do @ não existe ou está sem e-mail configurado.' },
  mailbox_not_found: { label: 'Endereço do destinatário não existe', side: 'recipient', hint: 'A caixa de e-mail não existe ou foi desativada.' },
  mailbox_full: { label: 'Caixa do destinatário cheia', side: 'recipient', hint: 'O destinatário precisa liberar espaço na caixa de e-mail.' },
  unreachable: { label: 'Servidor do destinatário indisponível ou offline', side: 'recipient', hint: 'O servidor de e-mail de quem recebe não respondeu.' },
  deferred: { label: 'Servidor do destinatário indisponível ou offline', side: 'recipient', hint: 'O servidor de e-mail de quem recebe não respondeu.' },
  greylisted: { label: 'Destinatário pediu para tentar de novo', side: 'recipient', hint: 'O servidor de destino atrasa o primeiro contato por segurança.' },
  rate_limited: { label: 'Limite de envios excedido', side: 'review', hint: 'Muitos e-mails em pouco tempo; vale revisar o volume de envios.' },
  blocked_spam: { label: 'Bloqueado pelo destinatário como spam', side: 'review', hint: 'O servidor de destino recusou o e-mail por suspeita de spam.' },
  tls: { label: 'Falha na conexão segura (TLS)', side: 'review', hint: 'A conexão segura com o servidor de destino não foi concluída.' },
  too_large: { label: 'Mensagem grande demais', side: 'review', hint: 'O e-mail ou os anexos passam do limite aceito pelo destino.' },
  failed: { label: 'Falha de entrega sem motivo identificado', side: 'review', hint: 'O servidor de destino recusou sem explicar o motivo.' }
});
const UNKNOWN = Object.freeze({ label: 'Falha de entrega sem motivo identificado', side: 'review', hint: 'O servidor de destino recusou sem explicar o motivo.' });

// `classified` is what classifyResult returns for the record.
const describeCause = (classified) => {
  const key = classified && classified.key;
  const known = Object.prototype.hasOwnProperty.call(CAUSES, key) ? CAUSES[key] : UNKNOWN;
  return { key: Object.prototype.hasOwnProperty.call(CAUSES, key) ? key : 'failed', ...known };
};

module.exports = { CAUSES, describeCause };
