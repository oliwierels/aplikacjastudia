// Synchronizacja skrzynki przez IMAP (tylko odczyt — aplikacja niczego w skrzynce nie zmienia).
import { ImapFlow } from 'imapflow';
import { config, mailConfigured } from '../config.js';
import { db, getSetting, setSetting } from '../db.js';
import { ingestRawEmail } from './ingest.js';
import { kickProcessor } from '../processor.js';

let running = null;
let lastError = null;
// Postęp trwającej synchronizacji (ile maili już pobrano), widoczny w aplikacji na bieżąco.
let progress = null;
// Cała synchronizacja nie może trwać dłużej niż to (zabezpieczenie przed zawieszonym połączeniem).
const SYNC_WATCHDOG_MS = 30 * 60 * 1000;

export function syncStatus() {
  const last = db.prepare('SELECT * FROM sync_log ORDER BY id DESC LIMIT 1').get();
  return {
    configured: mailConfigured(),
    running: Boolean(running),
    fetched: progress ? progress.added : 0,
    stage: progress ? progress.stage : null,
    last: last || null,
    lastError,
    intervalMinutes: config.syncIntervalMinutes,
  };
}

function polishImapError(err) {
  const msg = String(err?.responseText || err?.message || err);
  if (err?.authenticationFailed || /auth|login|credentials|LOGIN failed/i.test(msg)) {
    return `Logowanie do skrzynki nie powiodło się (${msg}). Sprawdź IMAP_USER i IMAP_PASSWORD. Konta Microsoft 365 nie przyjmują logowania hasłem przez IMAP — zobacz README.`;
  }
  if (/TIMEOUT|timed? ?out/i.test(`${err?.code || ''} ${msg}`)) {
    return `Serwer ${config.imap.host} nie odpowiada (${err?.code || msg}). Sprawdź, czy w ustawieniach poczty jest włączony dostęp IMAP.`;
  }
  if (/ENOTFOUND|EAI_AGAIN/.test(msg)) return `Nie znaleziono serwera ${config.imap.host}. Sprawdź IMAP_HOST.`;
  if (/ETIMEDOUT|ECONNREFUSED|ECONNRESET/.test(msg)) {
    return `Brak połączenia z serwerem ${config.imap.host}:${config.imap.port} (${msg}).`;
  }
  return msg;
}

// Folderów z tymi oznaczeniami nie czytamy (wysłane, robocze, kosz; „Wszystkie” w Gmailu to duplikaty).
const SKIP_SPECIAL = new Set(['\\Sent', '\\Drafts', '\\Trash', '\\All', '\\Flagged', '\\Important']);
const SKIP_NAME = /^(sent|wys[łl]ane|elementy wys|drafts|szkice|kopie robocze|robocze|trash|kosz|deleted|usuni[eę]te|outbox|do wys[łl]ania|templates|szablony)/i;
const JUNK_NAME = /^(spam|junk|niechciane|bulk|wiadomo[sś]ci-?[sś]mieci)/i;

/** Lista folderów do czytania: Odebrane na początku, Spam na końcu. */
async function foldersToSync(client) {
  if (config.imap.folders) {
    return config.imap.folders.map((path) => ({ path, junk: JUNK_NAME.test(path.split(/[./]/).pop()) }));
  }
  const out = [];
  for (const mb of await client.list()) {
    if (mb.flags?.has('\\Noselect') || mb.flags?.has('\\NonExistent')) continue;
    if (SKIP_SPECIAL.has(mb.specialUse)) continue;
    if (!mb.specialUse && SKIP_NAME.test(mb.name)) continue;
    out.push({
      path: mb.path,
      inbox: mb.specialUse === '\\Inbox' || mb.path.toUpperCase() === 'INBOX',
      junk: mb.specialUse === '\\Junk' || JUNK_NAME.test(mb.name),
    });
  }
  out.sort((a, b) => Number(Boolean(b.inbox)) - Number(Boolean(a.inbox)) || Number(a.junk) - Number(b.junk));
  return out.length ? out : [{ path: 'INBOX', inbox: true, junk: false }];
}

async function syncFolder(client, { path: folder, junk }, budget, onBatch) {
  const lock = await client.getMailboxLock(folder, { readOnly: true });
  let added = 0;
  try {
    const mb = client.mailbox;
    const uidValidity = String(mb.uidValidity);
    const stateKey = `imap:${folder}`;
    const state = JSON.parse(getSetting(stateKey, '{}'));
    let lastUid = state.uidValidity === uidValidity ? Number(state.lastUid || 0) : 0;

    let uids;
    if (!lastUid) {
      const since = new Date(Date.now() - config.syncSinceDays * 86400000);
      uids = (await client.search({ since }, { uid: true })) || [];
    } else {
      uids = ((await client.search({ uid: `${lastUid + 1}:*` }, { uid: true })) || []).filter((u) => u > lastUid);
    }
    uids.sort((a, b) => a - b);
    // Przy pierwszej synchronizacji bierzemy najnowsze maile, jeśli jest ich dużo.
    if (uids.length > budget) uids = uids.slice(-budget);

    for (let i = 0; i < uids.length; i += 25) {
      const batch = uids.slice(i, i + 25);
      const fetched = [];
      // Wewnątrz pętli fetch nie wolno wykonywać innych komend IMAP — najpierw zbieramy.
      for await (const msg of client.fetch(batch.join(','), { uid: true, source: true }, { uid: true })) {
        fetched.push({ uid: msg.uid, source: msg.source });
      }
      for (const m of fetched) {
        try {
          const id = await ingestRawEmail(m.source, { folder, uid: m.uid, uidValidity, junk });
          if (id) added++;
        } catch (err) {
          console.error(`[sync] Nie udało się zapisać maila UID ${m.uid}:`, err);
        }
        lastUid = Math.max(lastUid, m.uid);
      }
      setSetting(stateKey, JSON.stringify({ uidValidity, lastUid }));
      onBatch?.(added);
    }
    setSetting(stateKey, JSON.stringify({ uidValidity, lastUid: Math.max(lastUid, ...uids, 0) }));
  } finally {
    lock.release();
  }
  return added;
}

async function doSync() {
  const log = db.prepare('INSERT INTO sync_log DEFAULT VALUES').run();
  const logId = Number(log.lastInsertRowid);
  let added = 0;
  progress = { added: 0, stage: 'connect' };
  const client = new ImapFlow({
    host: config.imap.host,
    port: config.imap.port,
    secure: config.imap.secure,
    auth: { user: config.imap.user, pass: config.imap.pass },
    tls: { rejectUnauthorized: config.imap.rejectUnauthorized },
    logger: false,
    connectionTimeout: 30_000,
    greetingTimeout: 30_000,
  });
  client.on('error', (err) => console.error('[sync] Błąd połączenia IMAP:', err?.message || err));
  const watchdog = setTimeout(() => {
    console.error('[sync] Synchronizacja trwa zbyt długo — przerywam połączenie.');
    try {
      client.close();
    } catch {
      /* ignore */
    }
  }, SYNC_WATCHDOG_MS);
  try {
    await client.connect();
    progress.stage = 'fetch';
    let budget = config.maxMessagesPerSync;
    const folders = await foldersToSync(client);
    const problems = [];
    for (const folder of folders) {
      try {
        const before = added;
        // Po każdej paczce: licznik w dzienniku i AI od razu porządkuje to, co już przyszło.
        const n = await syncFolder(client, folder, budget, (inFolder) => {
          progress.added = before + inFolder;
          db.prepare('UPDATE sync_log SET new_count = ? WHERE id = ?').run(progress.added, logId);
          if (inFolder) kickProcessor();
        });
        added += n;
        budget = Math.max(10, budget - n);
      } catch (err) {
        // Jeden niedostępny folder nie zatrzymuje reszty.
        console.error(`[sync] Folder ${folder.path}:`, err?.message || err);
        problems.push(folder.path);
        if (!client.usable) throw err;
      }
    }
    setSetting('imap:folders', JSON.stringify({ folders: folders.map((f) => f.path), problems, at: new Date().toISOString() }));
    await client.logout();
    lastError = null;
    db.prepare("UPDATE sync_log SET finished_at = datetime('now'), new_count = ? WHERE id = ?").run(added, logId);
  } catch (err) {
    lastError = polishImapError(err);
    console.error('[sync]', lastError);
    db.prepare("UPDATE sync_log SET finished_at = datetime('now'), new_count = ?, error = ? WHERE id = ?").run(
      added, lastError, logId,
    );
    try {
      client.close();
    } catch {
      /* ignore */
    }
  }
  clearTimeout(watchdog);
  progress = null;
  // Trzymamy tylko ostatnie 200 wpisów dziennika.
  db.prepare('DELETE FROM sync_log WHERE id < ?').run(logId - 200);
  return added;
}

/** Uruchamia synchronizację (jedna naraz). Zwraca liczbę nowych maili. */
export function syncNow() {
  if (!mailConfigured()) return Promise.resolve(0);
  if (!running) {
    running = doSync().finally(() => {
      running = null;
    });
  }
  return running;
}
