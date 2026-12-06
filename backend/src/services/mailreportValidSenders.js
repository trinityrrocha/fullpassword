// Which blocked senders look like real people or businesses, and so deserve a look in the daily report. The list is the product's own
// rule: well known mailbox providers (exact domains) and address ranges written "@*.tld" (any domain under that suffix).
const PROVIDER_DOMAINS = Object.freeze([
  'gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.com.br', 'outlook.com', 'outlook.com.br', 'live.com', 'live.com.br', 'msn.com', 'windowslive.com',
  'yahoo.com', 'yahoo.com.br', 'ymail.com', 'icloud.com', 'me.com', 'mac.com', 'uol.com.br', 'bol.com.br', 'terra.com.br', 'globo.com', 'globomail.com',
  'ig.com.br', 'r7.com', 'zipmail.com.br', 'oi.com.br', 'superig.com.br', 'pop.com.br', 'proton.me', 'protonmail.com', 'tuta.com', 'tutanota.com',
  'zoho.com', 'zohomail.com', 'aol.com', 'gmx.com', 'fastmail.com'
]);
const SUFFIXES = Object.freeze([
  'com.br', 'com', 'net', 'net.br', 'org', 'org.br', 'gov.br', 'edu.br', 'ind.br', 'adv.br', 'med.br', 'eng.br', 'cnt.br', 'adm.br', 'io', 'co', 'tech', 'app', 'dev', 'info', 'biz'
]);

const domainOf = (address) => {
  const text = String(address || '').trim().toLowerCase();
  const at = text.lastIndexOf('@');
  const domain = (at === -1 ? text : text.slice(at + 1)).replace(/\.$/, '');
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain) ? domain : '';
};

// "@*.com.br" matches every domain that ends in ".com.br"; a provider domain matches itself and its subdomains.
const isPossiblyValidSender = (address) => {
  const domain = domainOf(address);
  if (!domain) return false;
  if (PROVIDER_DOMAINS.some((provider) => domain === provider || domain.endsWith(`.${provider}`))) return true;
  return SUFFIXES.some((suffix) => domain.endsWith(`.${suffix}`));
};

module.exports = { PROVIDER_DOMAINS, SUFFIXES, domainOf, isPossiblyValidSender };
