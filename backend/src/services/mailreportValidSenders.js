// Which blocked senders look like a real person or department of a real domain, and so deserve a look in the Mailreport e-mails.
// The rule is deliberately strict: only the ROOT domain of an allowed TLD (or a known mailbox provider), and never the local parts that
// mass mailers, bounce handlers (VERP) and Amazon SES generate. A sender that is rejected here is simply left out of the report.
const PROVIDER_DOMAINS = Object.freeze([
  'gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.com.br', 'outlook.com', 'outlook.com.br', 'live.com', 'live.com.br', 'msn.com', 'windowslive.com',
  'yahoo.com', 'yahoo.com.br', 'ymail.com', 'icloud.com', 'me.com', 'mac.com', 'uol.com.br', 'bol.com.br', 'terra.com.br', 'globo.com', 'globomail.com',
  'ig.com.br', 'r7.com', 'zipmail.com.br', 'oi.com.br', 'superig.com.br', 'pop.com.br', 'proton.me', 'protonmail.com', 'tuta.com', 'tutanota.com',
  'zoho.com', 'zohomail.com', 'aol.com', 'gmx.com', 'fastmail.com'
]);
// One label plus the TLD: a subdomain (smtp-009.empresa.com, mail.grupo.com) never matches.
const ROOT_SIMPLE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?\.(com|net|org|co|io|me|tech|app|dev|info|biz)$/;
const ROOT_BR = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?\.(com|net|org|gov|edu|ind|adv|med|eng|cnt|adm)\.br$/;
const LOCAL_SYNTAX = /^[a-z0-9]([a-z0-9._%+'-]*[a-z0-9])?$/;
const AUTOMATED_PREFIXES = Object.freeze([
  'rpainel', 'ib_bounces', 'bounce', 'bounces', 'mailer-daemon', 'postmaster', 'noreply', 'no-reply', 'no_reply', 'naoresponda', 'nao-responda'
]);

// Splits "local@domain" after trim and lower-casing; anything that is not a complete address gives null.
const parseAddress = (address) => {
  const text = String(address ?? '').trim().toLowerCase();
  const parts = text.split('@');
  if (parts.length !== 2) return null;
  const [local, domain] = parts;
  if (!local || local.length > 64 || text.length > 254 || local.includes('..') || !LOCAL_SYNTAX.test(local)) return null;
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain)) return null;
  return { local, domain };
};

const domainOf = (address) => {
  const text = String(address ?? '').trim().toLowerCase();
  const domain = (text.includes('@') ? text.slice(text.lastIndexOf('@') + 1) : text).replace(/\.$/, '');
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain) ? domain : '';
};

// Bounce (VERP), robot and automatic-id local parts: "rpainel2-x-user=dominio", "envio7", "noreply", SES "010101…", long hex/hyphen ids.
const isAutomatedLocalPart = (local) => {
  if (local.includes('=')) return true;
  if (AUTOMATED_PREFIXES.some((prefix) => local.startsWith(prefix))) return true;
  if (/^envio\d+/.test(local)) return true;
  if (local.startsWith('010101')) return true;
  const hyphens = (local.match(/-/g) || []).length;
  return local.length > 40 && hyphens >= 2 && /[0-9a-f]{6,}/.test(local);
};

const isLegitimateBlockedEmail = (address) => {
  const parsed = parseAddress(address);
  if (!parsed) return false;
  if (isAutomatedLocalPart(parsed.local)) return false;
  return PROVIDER_DOMAINS.includes(parsed.domain) || ROOT_SIMPLE.test(parsed.domain) || ROOT_BR.test(parsed.domain);
};

// Case-insensitive, trimmed list without repeats, keeping the first occurrence of each address.
const dedupeAddresses = (items, pick = (item) => item) => {
  const seen = new Set();
  return items.filter((item) => {
    const key = String(pick(item) ?? '').trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

module.exports = { PROVIDER_DOMAINS, domainOf, isLegitimateBlockedEmail, isPossiblyValidSender: isLegitimateBlockedEmail, dedupeAddresses };
