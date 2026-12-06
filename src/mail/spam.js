import { config } from '../config.js';
import { fold, senderTrust } from '../db.js';

// Frazy typowe dla spamu i phishingu (porównywane bez polskich znaków).
const SPAM_PHRASES = [
  'wygrales', 'wygralas', 'wygrana', 'odbierz nagrode', 'darmowe pieniadze', 'szybka pozyczka',
  'kredyt bez bik', 'chwilowka', 'kasyno', 'bitcoin', 'kryptowalut', 'inwestycja gwarantowana',
  'zweryfikuj swoje konto', 'twoje konto zostanie zablokowane', 'konto zostanie zawieszone',
  'potwierdz swoje dane', 'doplata do przesylki', 'paczka czeka na odbior', 'oplac przesylke',
  'haslo wygasa', 'skrzynka jest pelna', 'przekroczono limit skrzynki',
  'you have won', 'lottery', 'winner', 'claim your prize', 'casino', 'viagra', 'crypto',
  'verify your account', 'account will be suspended', 'urgent action required', 'wire transfer',
  'mailbox is full', 'password expires', 'gift card', 'investment opportunity', 'sugar daddy',
];

function senderMatches(addr, entries) {
  const a = (addr || '').toLowerCase();
  const domain = a.split('@')[1] || '';
  return entries.some((e) => {
    if (e.includes('@')) return a === e;
    return domain === e || domain.endsWith(`.${e}`);
  });
}

export function isTrustedSender(addr) {
  return senderMatches(addr, [...config.trustedDomains, ...config.trustedSenders]) || senderTrust(addr) === 'study';
}

// Słowa, po których poznać, że wysyłka masowa (np. lista roku w Grupach Google) dotyczy studiów.
const STUDY_WORDS = [
  'wyklad', 'zajeci', 'cwiczeni', 'kolokwi', 'egzamin', 'zaliczeni', 'semestr', 'sylabus', 'prowadzac',
  'dziekanat', 'usos', 'student', 'uczelni', 'starost', 'seminari', 'konsultacj', 'quiz', 'material',
  'prezentacj', 'praca zaliczeniowa', 'esej', 'referat', 'projekt', 'harmonogram', 'plan zajec',
];

export function looksStudyRelated(subject, text) {
  const hay = fold(`${subject || ''}\n${(text || '').slice(0, 4000)}`);
  return STUDY_WORDS.some((w) => hay.includes(w));
}

function header(headers, name) {
  const v = headers?.get?.(name);
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.join(' ');
  if (typeof v === 'object' && 'value' in v) return String(v.value);
  return String(v);
}

/**
 * Szybka ocena regułami, bez AI. Zwraca wstępny werdykt:
 *  - study: zaufany nadawca (uczelnia)
 *  - spam / newsletter: odfiltrowane
 *  - other: nie wiadomo (AI rozstrzygnie, jeśli jest skonfigurowane)
 */
export function scoreMessage({ headers, fromAddr, fromName, subject, text }) {
  let score = 0;
  const reasons = [];
  const trusted = isTrustedSender(fromAddr);
  if (senderTrust(fromAddr) === 'ignore') {
    return { score: 0, reasons: ['Nadawca oznaczony jako niezwiązany ze studiami'], verdict: 'other', trusted: false, certain: true, ignored: true };
  }

  const spamFlag = header(headers, 'x-spam-flag').trim().toLowerCase();
  if (spamFlag.startsWith('yes')) {
    score += 10;
    reasons.push('Serwer pocztowy oznaczył jako spam (X-Spam-Flag)');
  }
  const spamStatus = header(headers, 'x-spam-status').trim().toLowerCase();
  if (spamStatus.startsWith('yes')) {
    score += 8;
    reasons.push('Serwer pocztowy oznaczył jako spam (X-Spam-Status)');
  }
  const msScl = Number.parseInt(
    (header(headers, 'x-ms-exchange-organization-scl') || '').trim(),
    10,
  );
  if (Number.isFinite(msScl) && msScl >= 5) {
    score += 8;
    reasons.push(`Exchange ocenił jako spam (SCL ${msScl})`);
  }

  const auth = header(headers, 'authentication-results').toLowerCase();
  if (/dmarc=fail/.test(auth)) {
    score += 4;
    reasons.push('Nie przeszedł weryfikacji DMARC');
  } else if (/spf=fail/.test(auth)) {
    score += 2;
    reasons.push('Nie przeszedł weryfikacji SPF');
  }

  const hay = fold(`${subject || ''}\n${(text || '').slice(0, 5000)}`);
  const hits = SPAM_PHRASES.filter((p) => hay.includes(p));
  if (hits.length) {
    score += Math.min(8, hits.length * 3);
    reasons.push(`Typowe frazy spamu: ${hits.slice(0, 3).join(', ')}`);
  }

  // Nazwa nadawcy udaje inny adres e-mail niż faktyczny.
  const nameEmail = (fromName || '').match(/[\w.+-]+@[\w-]+\.[\w.-]+/);
  if (nameEmail && nameEmail[0].toLowerCase() !== (fromAddr || '').toLowerCase()) {
    score += 3;
    reasons.push('Nazwa nadawcy podszywa się pod inny adres');
  }

  const bulk =
    Boolean(header(headers, 'list-unsubscribe')) ||
    /bulk|list/.test(header(headers, 'precedence').toLowerCase());

  if (trusted) {
    // Uczelnia: nie odfiltrowujemy regułami, ale podejrzane maile oznaczamy (phishing "z uczelni").
    return {
      score,
      reasons: score >= 6 ? reasons : ['Znany nadawca materiałów ze studiów'],
      verdict: score >= 10 ? 'spam' : 'study',
      trusted: true,
      certain: score < 6,
    };
  }
  if (score >= 6) return { score, reasons, verdict: 'spam', trusted: false, certain: score >= 10 };
  if (bulk) {
    return {
      score,
      reasons: [...reasons, 'Wysyłka masowa (newsletter)'],
      verdict: 'newsletter',
      trusted: false,
      certain: false,
      bulk: true,
      studyHint: looksStudyRelated(subject, text),
    };
  }
  return { score, reasons, verdict: 'other', trusted: false, certain: false };
}
