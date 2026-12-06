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
<table role="presentation" width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%;background:#ffffff;border:1px solid ${COLORS.line};border-radius:10px;font-family:Arial,Helvetica,sans-serif;color:${COLORS.ink};">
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

const table = (headers, rows) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ${COLORS.line};border-radius:8px;font-size:12px;">
<tr>${headers.map((h) => `<th align="left" style="padding:7px 8px;background:${COLORS.soft};border-bottom:1px solid ${COLORS.line};color:${COLORS.muted};font-weight:bold;">${escapeHtml(h)}</th>`).join('')}</tr>
${rows.map((row) => `<tr>${row.map((cell) => `<td valign="top" style="padding:7px 8px;border-bottom:1px solid ${COLORS.line};word-break:break-all;">${cell}</td>`).join('')}</tr>`).join('')}</table>`;

// Every domain of the person, with its result in front: a problem list, "Sem problemas" or "Ainda não verificado".
const reputationResult = (item) => (item.problems.length ? { icon: ICONS.failed, text: item.problems.join(' · ') } : item.checked === false ? { icon: ICONS.inexistencia, text: 'Ainda não verificado' } : { icon: ICONS.sent, text: 'Sem problemas' });
const reputationHtml = (reputation) => {
  if (!reputation) return '';
  if (reputation.items.length === 0) return section(`${ICONS.reputation} Reputação dos domínios`, emptyNote('Nenhum domínio seu no Domain Manager.'));
  const rows = reputation.items.slice(0, MAX_ROWS).map((item) => { const r = reputationResult(item); return [`<strong>${escapeHtml(item.domain)}</strong>`, `${r.icon} ${escapeHtml(r.text)}`]; });
  return section(`${ICONS.reputation} Reputação dos domínios`, `${table(['Domínio', 'Reputação'], rows)}${reputation.items.length > MAX_ROWS ? `<div style="font-size:12px;color:${COLORS.muted};padding-top:6px;">E mais ${reputation.items.length - MAX_ROWS} domínio(s). Veja todos no Domain Manager.</div>` : ''}`);
};
const reputationText = (reputation) => {
  if (!reputation) return [];
  if (reputation.items.length === 0) return ['', 'REPUTAÇÃO DOS DOMÍNIOS', 'Nenhum domínio seu no Domain Manager.'];
  return ['', 'REPUTAÇÃO DOS DOMÍNIOS', ...reputation.items.map((item) => `- ${item.domain}: ${reputationResult(item).text}`)];
};
const alertCount = (reputation) => (reputation ? (reputation.alerts ?? reputation.items.filter((i) => i.problems.length > 0).length) : 0);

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
  const failureRows = failures.items.slice(0, MAX_ROWS).map((i) => [`${escapeHtml(oneLine(i.sender))}<br>&rarr; ${escapeHtml(oneLine(i.recipient))}`, `${ICONS.failed} ${escapeHtml(i.cause)}`, `<strong>${escapeHtml(number(i.count))}</strong>`, escapeHtml(stamp(i.at))]);
  const blockedRows = blocked.items.slice(0, MAX_ROWS).map((i) => [escapeHtml(stamp(i.at)), escapeHtml(oneLine(i.sender)), escapeHtml(oneLine(i.recipient)), `${CATEGORY_ICON[i.category] || ICONS.blocked} ${escapeHtml(CATEGORY_LABEL[i.category] || 'Bloqueado')}`]);
  const body = [
    hasMailreport ? `<tr><td style="padding:10px 20px 0 20px;">${tiles}</td></tr>` : '',
    hasMailreport ? section(`${ICONS.failed} Falhas no envio`, failureRows.length ? `${table(['Remetente → Destinatário', 'Motivo', 'Erros', 'Última'], failureRows)}${(failures.groups ?? failures.items.length) > failureRows.length ? `<div style="font-size:12px;color:${COLORS.muted};padding-top:6px;">Mostrando ${failureRows.length} de ${number(failures.groups ?? failures.items.length)} combinações de remetente e destinatário (${number(failures.total)} erros no total${failures.truncated ? '; a leitura foi limitada' : ''}).</div>` : ''}` : emptyNote('Nenhuma falha de envio no período.')) : '',
    hasMailreport ? section(`${ICONS.blocked} Bloqueados que podem ser válidos`, `${blockedRows.length ? `${table(['Quando', 'Remetente', 'Destinatário', 'Situação'], blockedRows)}${blocked.total > blockedRows.length ? `<div style="font-size:12px;color:${COLORS.muted};padding-top:6px;">Mostrando ${blockedRows.length} de ${number(blocked.total)}${blocked.truncated ? ' (a leitura foi limitada)' : ''}.</div>` : ''}` : emptyNote('Nenhum bloqueio de remetente possivelmente válido no período.')}<div style="font-size:11px;color:${COLORS.muted};padding-top:6px;">Entram aqui só caixas de pessoas ou departamentos de provedores conhecidos (Gmail, Outlook, Yahoo, UOL, Terra…) ou do domínio principal de uma empresa (.com.br, .com, .net, .org…). Disparos em massa, bounces e endereços automáticos ficam de fora. Se algum for legítimo, solicite a revisão no Mail Report.</div>`) : '',
    reputationHtml(reputation)
  ].join('\n');
  const subjectParts = [];
  if (hasMailreport) subjectParts.push(`${number(failures.total)} erro(s) de envio`, `${number(blocked.total)} bloqueio(s) a revisar`);
  if (alertCount(reputation)) subjectParts.push(`${alertCount(reputation)} domínio(s) com alerta de reputação`);
  const subject = `${manual ? '[Envio manual] ' : ''}Mailreport: ${subjectParts.length ? subjectParts.join(' · ') : 'sem ocorrências'}`;
  const html = shell({ title: 'Resumo do Mailreport', subtitle: periodLabel(period), body: nothing ? `${section('Tudo certo', emptyNote('Nenhuma ocorrência no período.'))}\n${reputationHtml(reputation)}` : body, footer: footerFor('/mailreport') });
  const text = [
    'RESUMO DO MAILREPORT', periodLabel(period), '',
    ...(hasMailreport ? [
      `ERROS DE ENVIO: ${failures.total} em ${failures.groups ?? failures.items.length} combinação(ões) de remetente e destinatário`,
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
  const maxCause = Math.max(1, ...causes.map((c) => c.n));
  const tiles = tileGrid([
    { icon: ICONS.blocked, label: 'E-mails maliciosos bloqueados', value: totals.blocked, color: COLORS.blocked, note: 'Banimento + Segurança + Inexistência' },
    { icon: ICONS.seguranca, label: 'Segurança', value: totals.seguranca, color: COLORS.seguranca, note: 'vírus e conteúdo perigoso' },
    { icon: ICONS.banimento, label: 'Banimento', value: totals.banimento, color: COLORS.banimento },
    { icon: ICONS.sent, label: 'Enviados com sucesso', value: totals.sent, color: COLORS.sent },
    { icon: ICONS.failed, label: 'Enviados com falha', value: totals.failed, color: COLORS.failed },
    { icon: ICONS.inexistencia, label: 'Inexistência', value: totals.inexistencia, color: COLORS.inexistencia }
  ]);
  const sentTotal = totals.sent + totals.failed;
  const successPct = sentTotal > 0 ? Math.round((totals.sent / sentTotal) * 1000) / 10 : null;
  const sendBars = `<table role="presentation" width="100%" cellpadding="0" cellspacing="4"><tr><td width="130" style="font-size:12px;">${ICONS.sent} Com sucesso</td><td>${bar(totals.sent, sentTotal, '#16a34a')}</td><td width="60" align="right" style="font-size:12px;">${escapeHtml(number(totals.sent))}</td></tr>
<tr><td style="font-size:12px;">${ICONS.failed} Com falha</td><td>${bar(totals.failed, sentTotal, '#d97706')}</td><td align="right" style="font-size:12px;">${escapeHtml(number(totals.failed))}</td></tr></table>${successPct === null ? '' : `<div style="font-size:12px;color:${COLORS.muted};padding-top:6px;">Taxa de entrega: <strong>${String(successPct).replace('.', ',')}%</strong></div>`}`;
  const causeBars = causes.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="4">${causes.map((c) => `<tr><td width="230" style="font-size:12px;">${escapeHtml(c.label)}</td><td>${bar(c.n, maxCause, '#d97706')}</td><td width="50" align="right" style="font-size:12px;">${escapeHtml(number(c.n))}</td></tr>`).join('')}</table>` : emptyNote('Nenhuma falha de envio no período.');
  const body = [
    `<tr><td style="padding:10px 20px 0 20px;">${tiles}</td></tr>`,
    section(`${ICONS.sent} Envios`, sendBars),
    section(`${ICONS.failed} Principais motivos de falha`, causeBars),
    reputationHtml(reputation),
    `<tr><td style="padding:12px 24px 0 24px;font-size:12px;color:${COLORS.muted};">O relatório completo segue em anexo (relatorio-mailreport.txt). Domínios considerados: ${escapeHtml(number(domains))}.</td></tr>`
  ].join('\n');
  const html = shell({ title: 'Relatório semanal do Mailreport', subtitle: periodLabel(period), body, footer: footerFor('/mailreport') });
  const lines = [
    'RELATÓRIO SEMANAL DO MAILREPORT', `Período: ${periodLabel(period)}`, `Gerado em: ${stamp(generatedAt)}`, `Domínios considerados: ${domains}`, '',
    'RESUMO', `E-mails maliciosos bloqueados: ${totals.blocked}`, `  Segurança (vírus e conteúdo perigoso): ${totals.seguranca}`, `  Banimento: ${totals.banimento}`, `  Inexistência: ${totals.inexistencia}`,
    `E-mails enviados com sucesso: ${totals.sent}`, `E-mails enviados com falha: ${totals.failed}`, `E-mails adiados: ${totals.deferred}`, successPct === null ? '' : `Taxa de entrega: ${String(successPct).replace('.', ',')}%`,
    '', 'MOTIVOS DE FALHA', ...(causes.length ? causes.map((c) => `  ${c.n}\t${c.label}`) : ['  Nenhuma falha no período.']),
    ...(data.failureItems?.length ? ['', 'ERROS DE ENVIO POR REMETENTE E DESTINATÁRIO', ...data.failureItems.map((i) => `  ${oneLine(i.sender, 120)} -> ${oneLine(i.recipient, 120)} | ${i.cause} | ${i.count} erro(s) | última: ${stamp(i.at)}`)] : []),
    ...(data.blockedItems?.length ? ['', 'BLOQUEADOS COM REMETENTE POSSIVELMENTE VÁLIDO (mais recentes)', ...data.blockedItems.map((i) => `  ${stamp(i.at)} | ${oneLine(i.sender, 120)} -> ${oneLine(i.recipient, 120)} | ${CATEGORY_LABEL[i.category] || 'Bloqueado'}`)] : []),
    ...reputationText(reputation)
  ].filter((line) => line !== null && line !== undefined);
  const attachmentText = `${lines.join('\r\n')}\r\n`;
  const text = [`RELATÓRIO SEMANAL DO MAILREPORT`, periodLabel(period), '', `Maliciosos bloqueados: ${totals.blocked} (Segurança ${totals.seguranca}, Banimento ${totals.banimento}, Inexistência ${totals.inexistencia})`, `Enviados com sucesso: ${totals.sent}`, `Enviados com falha: ${totals.failed}`, '', 'O detalhe completo segue em anexo.', `Abrir: ${link('/mailreport')}`].join('\n');
  return { subject: `${manual ? '[Envio manual] ' : ''}Relatório semanal do Mailreport: ${number(totals.blocked)} bloqueados · ${number(totals.sent)} enviados · ${number(totals.failed)} falhas`, html, text, attachments: [{ filename: 'relatorio-mailreport.txt', content: attachmentText, contentType: 'text/plain; charset=utf-8' }] };
};

module.exports = { buildDigest, buildWeekly, escapeHtml, stamp, ICONS, CATEGORY_LABEL };
