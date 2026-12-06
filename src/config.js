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

// Na Railway wolumen jest montowany pod ścieżką z RAILWAY_VOLUME_MOUNT_PATH.
// Lokalnie dane lądują w ./data.
const dataDir = path.resolve(
  process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || './data',
);
fs.mkdirSync(path.join(dataDir, 'attachments'), { recursive: true });

export const config = {
  port: int(process.env.PORT, 3000),
  dataDir,
  dbPath: path.join(dataDir, 'studia.sqlite'),
  attachmentsDir: path.join(dataDir, 'attachments'),

  appPassword: process.env.APP_PASSWORD || '',
  sessionSecret: process.env.SESSION_SECRET || '',
  studentName: (process.env.STUDENT_NAME || '').trim(),

  imap: {
    host: (process.env.IMAP_HOST || '').trim(),
    port: int(process.env.IMAP_PORT, 993),
    secure: bool(process.env.IMAP_SECURE, true),
    user: (process.env.IMAP_USER || '').trim(),
    pass: process.env.IMAP_PASSWORD || '',
    folders: (process.env.IMAP_FOLDERS || 'INBOX')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    rejectUnauthorized: bool(process.env.IMAP_TLS_REJECT_UNAUTHORIZED, true),
  },
  syncIntervalMinutes: Math.max(0, int(process.env.SYNC_INTERVAL_MINUTES, 15)),
  syncSinceDays: Math.max(1, int(process.env.SYNC_SINCE_DAYS, 120)),
  maxMessagesPerSync: Math.max(10, int(process.env.MAX_MESSAGES_PER_SYNC, 400)),

  // Domeny uczelni (np. "uw.edu.pl"): poczta z nich nigdy nie trafia do spamu z reguł.
  trustedDomains: list(process.env.UNIVERSITY_DOMAINS),
  // Dodatkowi zaufani nadawcy: pełne adresy lub domeny.
  trustedSenders: list(process.env.TRUSTED_SENDERS),

  ai: {
    apiKey: process.env.ANTHROPIC_API_KEY || '',
    model: (process.env.ANTHROPIC_MODEL || 'claude-opus-5-5').trim(),
    // Ile maili analizować równolegle.
    concurrency: Math.min(4, Math.max(1, int(process.env.AI_CONCURRENCY, 2))),
  },
};

export const mailConfigured = () =>
  Boolean(config.imap.host && config.imap.user && config.imap.pass);

export const aiConfigured = () => Boolean(config.ai.apiKey);
