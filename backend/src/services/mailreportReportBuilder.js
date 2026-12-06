// Builds the e-mails of the Mailreport notifications. Pure functions: data in, {subject, text, html, attachments} out.
// The HTML uses tables and inline styles only (mail clients drop everything else) and the same icons the Mail Report screen uses for the
// categories: skull = Segurança, banned = Banimento. Every value that comes from mail traffic is escaped.
const ICONS = Object.freeze({ seguranca: '💀', banimento: '🚫', inexistencia: '❔', sent: '✅', failed: '⚠️', deferred: '⏳', blocked: '🛡️', reputation: '📡' });
const COLORS = Object.freeze({ seguranca: '#9f1239', banimento: '#b91c1c', inexistencia: '#92400e', sent: '#166534', failed: '#b45309', deferred: '#1d4ed8', blocked: '#7f1d1d', ink: '#0f172a', muted: '#475569', line: '#e2e8f0', soft: '#f8fafc' });
const CATEGORY_ICON = Object.freeze({ 'segurança': ICONS.seguranca, banimento: ICONS.banimento, 'inexistência': ICONS.inexistencia });
const CATEGORY_LABEL = Object.freeze({ 'segurança': 'Segurança', banimento: 'Banimento', 'inexistência': 'Inexistência' });
const MAX_ROWS = 40;

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const oneLine = (value, max = 90) => { const text = String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max - 1)}…` : text; };
const stamp = (value) => {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const parts = Object.fromEntries(new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', year: '2-digit', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
};
const link = (path) => `${(process.env.APP_ORIGIN || '').replace(/\/$/, '')}${path}`;
const number = (n) => Number(n || 0).toLocaleString('pt-BR');

const shell = ({ title, subtitle, body, footer }) => `<!doctype html><html lang="pt-BR"><body style="margin:0;padding:0;background:#f1f5f9;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="820" cellpadding="0" cellspacing="0" style="max-width:820px;width:100%;background:#ffffff;border:1px solid ${COLORS.line};border-radius:10px;font-family:Arial,Helvetica,sans-serif;color:${COLORS.ink};">
<tr><td style="padding:22px 24px 8px 24px;"><div style="font-size:20px;font-weight:bold;">${escapeHtml(title)}</div><div style="font-size:13px;color:${COLORS.muted};padding-top:4px;">${escapeHtml(subtitle)}</div></td></tr>
${body}
<tr><td style="padding:16px 24px 22px 24px;font-size:12px;color:${COLORS.muted};border-top:1px solid ${COLORS.line};">${footer}</td></tr>
</table></td></tr></table></body></html>`;

const section = (heading, content) => `<tr><td style="padding:14px 24px 4px 24px;"><div style="font-size:15px;font-weight:bold;padding-bottom:8px;">${heading}</div>${content}</td></tr>`;
const emptyNote = (text) => `<div style="font-size:13px;color:${COLORS.muted};background:${COLORS.soft};border:1px dashed ${COLORS.line};border-radius:8px;padding:12px;">${escapeHtml(text)}</div>`;

// One big number with its icon. Cells are laid out in rows of up to three.
const tile = ({ icon, label, value, color, note = '' }) => `<td width="33%" valign="top" style="padding:4px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${COLORS.soft};border:1px solid ${COLORS.line};border-radius:8px;"><tr><td style="padding:12px;">
<div style="font-size:22px;line-height:26px;">${icon}</div><div style="font-size:26px;font-weight:bold;color:${color};line-height:32px;">${escapeHtml(number(value))}</div>
<div style="font-size:12px;color:${COLORS.muted};">${escapeHtml(label)}</div>${note ? `<div style="font-size:11px;color:${COLORS.muted};padding-top:2px;">${escapeHtml(note)}</div>` : ''}</td></tr></table></td>`;
const tileGrid = (tiles) => {
  const rows = [];
  for (let i = 0; i < tiles.length; i += 3) rows.push(`<tr>${tiles.slice(i, i + 3).map(tile).join('')}</tr>`);
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows.join('')}</table>`;
};

// A bar made of table cells: widths are percentages, so it works in clients that ignore CSS widths on divs.
const bar = (value, total, color) => {
  const pct = total > 0 ? Math.max(value > 0 ? 3 : 0, Math.round((value / total) * 100)) : 0;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#e2e8f0;border-radius:4px;"><tr>${pct > 0 ? `<td width="${pct}%" height="10" style="background:${color};border-radius:4px;font-size:1px;line-height:10px;">&nbsp;</td>` : ''}<td height="10" style="font-size:1px;line-height:10px;">&nbsp;</td></tr></table>`;
};

// `kinds` says how each column behaves: "fit" never breaks (dates, counts, short labels), "addr" may break inside long addresses, and the
// default "text" wraps between words. Dates that wrapped in two lines were the main complaint about the old layout.
const CELL_STYLE = Object.freeze({
  fit: 'white-space:nowrap;',
  addr: 'word-break:normal;overflow-wrap:anywhere;',
  text: 'word-break:normal;overflow-wrap:break-word;'
});
const table = (headers, rows, kinds = [], widths = []) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ${COLORS.line};border-radius:8px;font-size:13px;">
<tr>${headers.map((h, i) => `<th align="left"${widths[i] ? ` width="${widths[i]}"` : ''} style="padding:8px 10px;background:${COLORS.soft};border-bottom:1px solid ${COLORS.line};color:${COLORS.muted};font-weight:bold;${kinds[i] === 'fit' ? CELL_STYLE.fit : ''}">${escapeHtml(h)}</th>`).join('')}</tr>
${rows.map((row) => `<tr>${row.map((cell, i) => `<td valign="top" style="padding:8px 10px;border-bottom:1px solid ${COLORS.line};${CELL_STYLE[kinds[i]] || CELL_STYLE.text}">${cell}</td>`).join('')}</tr>`).join('')}</table>`;

// Every domain of the person, with its result in front: a problem list, "Sem problemas" or "Ainda não verificado".
const reputationResult = (item) => (item.problems.length ? { icon: ICONS.failed, text: item.problems.join(' · ') } : item.checked === false ? { icon: ICONS.inexistencia, text: 'Ainda não verificado' } : { icon: ICONS.sent, text: 'Sem problemas' });
const reputationHtml = (reputation) => {
  if (!reputation) return '';
  if (reputation.items.length === 0) return section(`${ICONS.reputation} Reputação dos domínios`, emptyNote('Nenhum domínio seu no Domain Manager.'));
  const rows = reputation.items.slice(0, MAX_ROWS).map((item) => { const r = reputationResult(item); return [`<strong>${escapeHtml(item.domain)}</strong>`, `${r.icon} ${escapeHtml(r.text)}`]; });
  return section(`${ICONS.reputation} Reputação dos domínios`, `${table(['Domínio', 'Reputação'], rows, ['addr', 'text'])}${reputation.items.length > MAX_ROWS ? `<div style="font-size:12px;color:${COLORS.muted};padding-top:6px;">E mais ${reputation.items.length - MAX_ROWS} domínio(s). Veja todos no Domain Manager.</div>` : ''}`);
};
const reputationText = (reputation) => {
  if (!reputation) return [];
  if (reputation.items.length === 0) return ['', 'REPUTAÇÃO DOS DOMÍNIOS', 'Nenhum domínio seu no Domain Manager.'];
  return ['', 'REPUTAÇÃO DOS DOMÍNIOS', ...reputation.items.map((item) => `- ${item.domain}: ${reputationResult(item).text}`)];
};
const alertCount = (reputation) => (reputation ? (reputation.alerts ?? reputation.items.filter((i) => i.problems.length > 0).length) : 0);

// Tells the reader, in plain words, whether the errors were the recipient's doing or deserve a look at the sending side.
const SIDE_ICON = Object.freeze({ recipient: '📭', review: ICONS.failed });
const sideTotals = (sides) => ({ recipient: Number(sides?.recipient || 0), review: Number(sides?.review || 0) });
const explanation = (sides) => {
  const { recipient, review } = sideTotals(sides);
  const total = recipient + review;
  if (total === 0) return null;
  if (review === 0) return { tone: 'ok', title: `${ICONS.sent} Com o seu servidor de envio está tudo certo.`, text: `Nenhum dos ${number(total)} erros do período indica problema no seu servidor. Todos aconteceram do lado de quem recebe: endereço digitado errado, caixa cheia ou servidor do destinatário indisponível ou offline.` };
  if (recipient === 0) return { tone: 'warn', title: `${ICONS.failed} Os erros deste período merecem uma conferência.`, text: `Os ${number(total)} erros estão listados em "Vale conferir" abaixo, com o motivo de cada um.` };
  const pct = Math.round((recipient / total) * 100);
  return { tone: 'warn', title: `${SIDE_ICON.recipient} A maior parte dos erros veio do lado do destinatário.`, text: `${number(recipient)} de ${number(total)} erros (${pct}%) aconteceram do lado de quem recebe e não são falha do seu servidor. ${number(review)} merecem uma conferência e estão em "Vale conferir".` };
};
const explanationHtml = (sides) => {
  const e = explanation(sides);
  if (!e) return '';
  const ok = e.tone === 'ok';
  return `<div style="background:${ok ? '#f0fdf4' : '#fffbeb'};border:1px solid ${ok ? '#bbf7d0' : '#fde68a'};border-radius:8px;padding:12px;margin-bottom:10px;"><div style="font-size:14px;font-weight:bold;color:${ok ? '#166534' : '#92400e'};">${escapeHtml(e.title)}</div><div style="font-size:13px;color:${COLORS.ink};padding-top:4px;line-height:19px;">${escapeHtml(e.text)}</div></div>`;
};
const explanationText = (sides) => { const e = explanation(sides); return e ? [e.title, e.text] : []; };

const periodLabel = (period) => `${stamp(period.since)} a ${stamp(period.until)} (horário de Brasília)`;
const footerFor = (path) => `Você recebe este e-mail porque um administrador ativou as notificações da sua conta. <a href="${escapeHtml(link(path))}" style="color:#4338ca;">Abrir o FullPassword</a>.`;

// ---- Daily report: sending failures and blocked mail that may be legitimate ----------------------------------------------------
const buildDigest = ({ data, manual = false }) => {
  const { period, failures, blocked, reputation } = data;
  const hasMailreport = data.includeMailreport !== false;
  const nothing = hasMailreport && failures.total === 0 && blocked.total === 0 && alertCount(reputation) === 0;
  const tiles = hasMailreport ? tileGrid([
    { icon: ICONS.failed, label: 'Erros de envio', value: failures.total, color: COLORS.failed, note: failures.total > 0 ? `${number(failures.groups ?? failures.items.length)} remetente(s) → destinatário(s)` : '' },
    { icon: ICONS.blocked, label: 'Bloqueados com remetente possivelmente válido', value: blocked.total, color: COLORS.blocked }
  ]) : '';
  const failureRows = failures.items.slice(0, MAX_ROWS).map((i) => [`${escapeHtml(oneLine(i.sender))}<br>&rarr; ${escapeHtml(oneLine(i.recipient))}`, `${SIDE_ICON[i.side] || ICONS.failed} ${escapeHtml(i.cause)}`, `<strong>${escapeHtml(number(i.count))}</strong>`, escapeHtml(stamp(i.at))]);
  const blockedRows = blocked.items.slice(0, MAX_ROWS).map((i) => [escapeHtml(stamp(i.at)), escapeHtml(oneLine(i.sender)), escapeHtml(oneLine(i.recipient)), `${CATEGORY_ICON[i.category] || ICONS.blocked} ${escapeHtml(CATEGORY_LABEL[i.category] || 'Bloqueado')}`]);
  const body = [
    hasMailreport ? `<tr><td style="padding:10px 20px 0 20px;">${tiles}</td></tr>` : '',
    hasMailreport ? section(`${ICONS.failed} Falhas no envio`, failureRows.length ? `${explanationHtml(failures.sides)}${table(['Remetente → Destinatário', 'Motivo', 'Erros', 'Última'], failureRows, ['addr', 'text', 'fit', 'fit'], ['46%', '', '', ''])}${(failures.groups ?? failures.items.length) > failureRows.length ? `<div style="font-size:12px;color:${COLORS.muted};padding-top:6px;">Mostrando ${failureRows.length} de ${number(failures.groups ?? failures.items.length)} combinações de remetente e destinatário (${number(failures.total)} erros no total${failures.truncated ? '; a leitura foi limitada' : ''}).</div>` : ''}` : emptyNote('Nenhuma falha de envio no período.')) : '',
    hasMailreport ? section(`${ICONS.blocked} Bloqueados que podem ser válidos`, `${blockedRows.length ? `${table(['Quando', 'Remetente', 'Destinatário', 'Situação'], blockedRows, ['fit', 'addr', 'addr', 'fit'])}${blocked.total > blockedRows.length ? `<div style="font-size:12px;color:${COLORS.muted};padding-top:6px;">Mostrando ${blockedRows.length} de ${number(blocked.total)}${blocked.truncated ? ' (a leitura foi limitada)' : ''}.</div>` : ''}` : emptyNote('Nenhum bloqueio de remetente possivelmente válido no período.')}<div style="font-size:11px;color:${COLORS.muted};padding-top:6px;">Entram aqui só caixas de pessoas ou departamentos de provedores conhecidos (Gmail, Outlook, Yahoo, UOL, Terra…) ou do domínio principal de uma empresa (.com.br, .com, .net, .org…). Disparos em massa, bounces e endereços automáticos ficam de fora. Se algum for legítimo, solicite a revisão no Mail Report.</div>`) : '',
    reputationHtml(reputation)
  ].join('\n');
  const subjectParts = [];
  if (hasMailreport) subjectParts.push(`${number(failures.total)} erro(s) de envio`, `${number(blocked.total)} bloqueio(s) a revisar`);
  if (alertCount(reputation)) subjectParts.push(`${alertCount(reputation)} domínio(s) com alerta de reputação`);
  const subject = `${manual ? '[Envio manual] ' : ''}Mailreport${data.days ? ` (${data.days} dias)` : ''}: ${subjectParts.length ? subjectParts.join(' · ') : 'sem ocorrências'}`;
  const html = shell({ title: data.days ? `Resumo do Mailreport (últimos ${data.days} dias)` : 'Resumo do Mailreport', subtitle: periodLabel(period), body: nothing ? `${section('Tudo certo', emptyNote('Nenhuma ocorrência no período.'))}\n${reputationHtml(reputation)}` : body, footer: footerFor('/mailreport') });
  const text = [
    data.days ? `RESUMO DO MAILREPORT (ÚLTIMOS ${data.days} DIAS)` : 'RESUMO DO MAILREPORT', periodLabel(period), '',
    ...(hasMailreport ? [
      `ERROS DE ENVIO: ${failures.total} em ${failures.groups ?? failures.items.length} combinação(ões) de remetente e destinatário`,
      ...explanationText(failures.sides),
      ...failures.items.slice(0, MAX_ROWS).map((i) => `- ${oneLine(i.sender)} -> ${oneLine(i.recipient)} | ${i.cause} | ${i.count} erro(s) | última: ${stamp(i.at)}`),
      '', `BLOQUEADOS COM REMETENTE POSSIVELMENTE VÁLIDO: ${blocked.total}`,
      ...blocked.items.slice(0, MAX_ROWS).map((i) => `- ${stamp(i.at)} | ${oneLine(i.sender)} -> ${oneLine(i.recipient)} | ${CATEGORY_LABEL[i.category] || 'Bloqueado'}`)
    ] : []),
    ...reputationText(reputation), '', `Abrir: ${link('/mailreport')}`
  ].join('\n');
  return { subject, html, text, attachments: [] };
};

// ---- Weekly report: totals with icons, plus the full detail as a .txt attachment ----------------------------------------------
const buildWeekly = ({ data, manual = false }) => {
  const { period, totals, causes, reputation, domains, generatedAt } = data;
  const days = data.days || null;
  const title = days ? `Relatório do Mailreport (últimos ${days} dias)` : 'Relatório semanal do Mailreport';
  const sides = sideTotals(data.failureSides);
  const sidesKnown = sides.recipient + sides.review > 0 && !data.failureSampled;
  const maxCause = Math.max(1, ...causes.map((c) => c.n));
  const tiles = tileGrid([
    { icon: ICONS.blocked, label: 'E-mails maliciosos bloqueados', value: totals.blocked, color: COLORS.blocked, note: 'Banimento + Segurança + Inexistência' },
    { icon: ICONS.seguranca, label: 'Segurança', value: totals.seguranca, color: COLORS.seguranca, note: 'vírus e conteúdo perigoso' },
    { icon: ICONS.banimento, label: 'Banimento', value: totals.banimento, color: COLORS.banimento },
    { icon: ICONS.sent, label: 'Enviados com sucesso', value: totals.sent, color: COLORS.sent },
    { icon: SIDE_ICON.recipient, label: 'Não entregues', value: totals.failed, color: COLORS.failed, note: sidesKnown ? `${number(sides.recipient)} por causa do destinatário` : 'veja o motivo abaixo' },
    { icon: ICONS.inexistencia, label: 'Inexistência', value: totals.inexistencia, color: COLORS.inexistencia }
  ]);
  const sentTotal = totals.sent + totals.failed;
  const successPct = sentTotal > 0 ? Math.round((totals.sent / sentTotal) * 1000) / 10 : null;
  const sendBars = `<table role="presentation" width="100%" cellpadding="0" cellspacing="4"><tr><td width="130" style="font-size:12px;">${ICONS.sent} Com sucesso</td><td>${bar(totals.sent, sentTotal, '#16a34a')}</td><td width="60" align="right" style="font-size:12px;">${escapeHtml(number(totals.sent))}</td></tr>
<tr><td style="font-size:12px;">${SIDE_ICON.recipient} Não entregues</td><td>${bar(totals.failed, sentTotal, '#d97706')}</td><td align="right" style="font-size:12px;">${escapeHtml(number(totals.failed))}</td></tr></table>${successPct === null ? '' : `<div style="font-size:12px;color:${COLORS.muted};padding-top:6px;">Taxa de entrega: <strong>${escapeHtml(String(successPct).replace('.', ','))}%</strong>. Os não entregues têm o motivo explicado abaixo.</div>`}`;
  // Causes in two groups: what happened on the recipient's side, and what is worth a look. Each cause says in one line what it means.
  const causeGroup = (heading, list, color) => (list.length ? `<div style="font-size:13px;font-weight:bold;padding:8px 0 4px 0;">${escapeHtml(heading)}</div><table role="presentation" width="100%" cellpadding="0" cellspacing="4">${list.map((c) => `<tr><td width="250" valign="top" style="font-size:12px;"><strong>${escapeHtml(c.label)}</strong><div style="font-size:11px;color:${COLORS.muted};">${escapeHtml(c.hint || '')}</div></td><td valign="middle">${bar(c.n, maxCause, color)}</td><td width="50" align="right" valign="middle" style="font-size:12px;">${escapeHtml(number(c.n))}</td></tr>`).join('')}</table>` : '');
  const recipientCauses = causes.filter((c) => c.side === 'recipient');
  const reviewCauses = causes.filter((c) => c.side === 'review');
  const causeHtml = causes.length
    ? `${explanationHtml(data.failureSides)}${causeGroup('Do lado do destinatário (não é falha do seu servidor)', recipientCauses, '#d97706')}${causeGroup('Vale conferir', reviewCauses, '#b91c1c')}${data.failureSampled ? `<div style="font-size:12px;color:${COLORS.muted};padding-top:6px;">A lista de motivos considera os erros mais recentes do período.</div>` : ''}`
    : emptyNote('Nenhum erro de envio no período.');
  const body = [
    `<tr><td style="padding:10px 20px 0 20px;">${tiles}</td></tr>`,
    section(`${ICONS.sent} Envios`, sendBars),
    section(`${SIDE_ICON.recipient} Por que alguns e-mails não foram entregues`, causeHtml),
    reputationHtml(reputation),
    `<tr><td style="padding:12px 24px 0 24px;font-size:12px;color:${COLORS.muted};">O relatório completo segue em anexo (${escapeHtml(days ? `relatorio-mailreport-${days}-dias.txt` : 'relatorio-mailreport.txt')}). Domínios considerados: ${escapeHtml(number(domains))}.</td></tr>`
  ].join('\n');
  const html = shell({ title, subtitle: periodLabel(period), body, footer: footerFor('/mailreport') });
  const causeLines = (list) => list.map((c) => `  ${c.n}\t${c.label} - ${c.hint}`);
  const lines = [
    title.toUpperCase(), `Período: ${periodLabel(period)}`, `Gerado em: ${stamp(generatedAt)}`, `Domínios considerados: ${domains}`, '',
    'RESUMO', `E-mails maliciosos bloqueados: ${totals.blocked}`, `  Segurança (vírus e conteúdo perigoso): ${totals.seguranca}`, `  Banimento: ${totals.banimento}`, `  Inexistência: ${totals.inexistencia}`,
    `E-mails enviados com sucesso: ${totals.sent}`, `E-mails não entregues (enviados com falha): ${totals.failed}`, `E-mails adiados: ${totals.deferred}`, successPct === null ? '' : `Taxa de entrega: ${String(successPct).replace('.', ',')}%`,
    '', 'POR QUE ALGUNS E-MAILS NÃO FORAM ENTREGUES', ...(causes.length ? [...explanationText(data.failureSides), ...(recipientCauses.length ? ['', 'Do lado do destinatário (não é falha do seu servidor):', ...causeLines(recipientCauses)] : []), ...(reviewCauses.length ? ['', 'Vale conferir:', ...causeLines(reviewCauses)] : [])] : ['  Nenhum erro de envio no período.']),
    ...(data.failureItems?.length ? ['', 'ERROS DE ENVIO POR REMETENTE E DESTINATÁRIO', ...data.failureItems.map((i) => `  ${oneLine(i.sender, 120)} -> ${oneLine(i.recipient, 120)} | ${i.cause} | ${i.count} erro(s) | última: ${stamp(i.at)}`)] : []),
    ...(data.blockedItems?.length ? ['', 'BLOQUEADOS COM REMETENTE POSSIVELMENTE VÁLIDO (mais recentes)', ...data.blockedItems.map((i) => `  ${stamp(i.at)} | ${oneLine(i.sender, 120)} -> ${oneLine(i.recipient, 120)} | ${CATEGORY_LABEL[i.category] || 'Bloqueado'}`)] : []),
    ...reputationText(reputation)
  ].filter((line) => line !== null && line !== undefined);
  const attachmentText = `${lines.join('\r\n')}\r\n`;
  const text = [title.toUpperCase(), periodLabel(period), '', `Maliciosos bloqueados: ${totals.blocked} (Segurança ${totals.seguranca}, Banimento ${totals.banimento}, Inexistência ${totals.inexistencia})`, `Enviados com sucesso: ${totals.sent}`, `Não entregues: ${totals.failed}`, ...explanationText(data.failureSides), '', 'O detalhe completo segue no anexo.', '', `Abrir: ${link('/mailreport')}`].join('\n');
  const subject = days
    ? `${manual ? '[Envio manual] ' : ''}Relatório do Mailreport (${days} dias): ${number(totals.blocked)} bloqueados · ${number(totals.sent)} enviados · ${number(totals.failed)} não entregues`
    : `${manual ? '[Envio manual] ' : ''}Relatório semanal do Mailreport: ${number(totals.blocked)} bloqueados · ${number(totals.sent)} enviados · ${number(totals.failed)} não entregues`;
  return { subject, html, text, attachments: [{ filename: days ? `relatorio-mailreport-${days}-dias.txt` : 'relatorio-mailreport.txt', content: attachmentText, contentType: 'text/plain; charset=utf-8' }] };
};

module.exports = { buildDigest, buildWeekly, escapeHtml, stamp, ICONS, CATEGORY_LABEL };
