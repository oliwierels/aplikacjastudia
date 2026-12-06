import path from 'node:path';
import fs from 'node:fs';

function bool(v, def) {
  if (v === undefined || v === '') return def;
  return ['1', 'true', 'yes', 'tak', 'on'].includes(String(v).trim().toLowerCase());
}

function int(v, def) {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : def;
}

function list(v) {
  return String(v || '')
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

// Serwer IMAP dobierany po adresie, gdy IMAP_HOST nie jest ustawiony.
const IMAP_PRESETS = {
  'o2.pl': 'poczta.o2.pl',
  'gmail.com': 'imap.gmail.com',
  'googlemail.com': 'imap.gmail.com',
};
const imapUser = (process.env.IMAP_USER || '').trim();
const imapHostEnv = (process.env.IMAP_HOST || '').trim();
const imapPreset = IMAP_PRESETS[(imapUser.split('@')[1] || '').toLowerCase()] || '';

// Na Railway wolumen jest montowany pod ścieżką z RAILWAY_VOLUME_MOUNT_PATH.
// Lokalnie dane lądują w ./data.
const dataDir = path.resolve(
  process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || './data',
);
fs.mkdirSync(path.join(dataDir, 'attachments'), { recursive: true });
// Na Railway bez wolumenu dysk kontenera jest czyszczony przy każdym wdrożeniu:
// baza znika, a poczta jest pobierana (i porządkowana przez AI) od nowa.
const onRailway = Boolean(process.env.RAILWAY_PROJECT_ID || process.env.RAILWAY_SERVICE_ID);
const storageEphemeral = onRailway && !process.env.RAILWAY_VOLUME_MOUNT_PATH && !process.env.DATA_DIR;

export const config = {
  port: int(process.env.PORT, 3000),
  dataDir,
  storageEphemeral,
  dbPath: path.join(dataDir, 'studia.sqlite'),
  attachmentsDir: path.join(dataDir, 'attachments'),

  appPassword: process.env.APP_PASSWORD || '',
  sessionSecret: process.env.SESSION_SECRET || '',
  studentName: (process.env.STUDENT_NAME || '').trim(),

  imap: {
    host: imapHostEnv || imapPreset,
    hostFromPreset: !imapHostEnv && Boolean(imapPreset),
    port: int(process.env.IMAP_PORT, 993),
    secure: bool(process.env.IMAP_SECURE, true),
    user: imapUser,
    // Wklejone hasło bywa zakończone znakiem nowej linii.
    pass: (process.env.IMAP_PASSWORD || '').replace(/[\r\n]+$/, ''),
    // null = wszystkie foldery poza Wysłanymi, Kopiami roboczymi i Koszem (także Spam: aplikacja ma własny filtr).
    folders: process.env.IMAP_FOLDERS && process.env.IMAP_FOLDERS.trim().toLowerCase() !== 'auto'
      ? process.env.IMAP_FOLDERS.split(',').map((s) => s.trim()).filter(Boolean)
      : null,
    rejectUnauthorized: bool(process.env.IMAP_TLS_REJECT_UNAUTHORIZED, true),
  },
  syncIntervalMinutes: Math.max(0, int(process.env.SYNC_INTERVAL_MINUTES, 15)),
  syncSinceDays: Math.max(1, int(process.env.SYNC_SINCE_DAYS, 120)),
  maxMessagesPerSync: Math.max(10, int(process.env.MAX_MESSAGES_PER_SYNC, 400)),

  // Domeny uczelni (np. "uw.edu.pl"): poczta z nich nigdy nie trafia do spamu z reguł.
  trustedDomains: list(process.env.UNIVERSITY_DOMAINS),
  // Dodatkowi zaufani nadawcy: pełne adresy lub domeny.
  trustedSenders: list(process.env.TRUSTED_SENDERS),
  // Imiona / nazwiska prowadzących (po przecinku); można je też zmienić w Ustawieniach aplikacji.
  teacherNames: (process.env.TEACHER_NAMES || '').trim(),

  ai: {
    apiKey: process.env.ANTHROPIC_API_KEY || '',
    model: (process.env.ANTHROPIC_MODEL || 'claude-opus-5-5').trim(),
    // Ile maili analizować równolegle.
    concurrency: Math.min(4, Math.max(1, int(process.env.AI_CONCURRENCY, 2))),
  },
};

export const mailConfigured = () =>
  Boolean(config.imap.host && config.imap.user && config.imap.pass);

/** Których zmiennych poczty brakuje (same nazwy, bez wartości). */
export function mailMissing() {
  const out = [];
  if (!config.imap.user) out.push('IMAP_USER');
  if (!config.imap.pass) out.push('IMAP_PASSWORD');
  if (!config.imap.host) out.push('IMAP_HOST');
  return out;
}

export const aiConfigured = () => Boolean(config.ai.apiKey);
