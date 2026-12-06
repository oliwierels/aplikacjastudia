import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, aiConfigured, mailConfigured } from './config.js';
import { api } from './api.js';
import { syncNow } from './mail/sync.js';
import { kickProcessor, startProcessor } from './processor.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, '..', 'public');

if (!config.appPassword) {
  console.warn('⚠️  Brak APP_PASSWORD — nikt nie zaloguje się do aplikacji. Ustaw tę zmienną w Railway.');
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // Railway stoi przed aplikacją jako proxy HTTPS

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (!req.path.startsWith('/api/attachments/')) {
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' https: data: blob:",
        "media-src 'self' blob:",
        "frame-src 'self' https://www.youtube-nocookie.com",
        "connect-src 'self'",
        "base-uri 'none'",
        "form-action 'self'",
      ].join('; '),
    );
  }
  next();
});

app.use('/api', api);
app.use(express.static(publicDir, { index: 'index.html', maxAge: '1h' }));
// Aplikacja jednostronicowa: każdy inny adres -> index.html
app.use((req, res) => res.sendFile(path.join(publicDir, 'index.html')));

app.listen(config.port, '0.0.0.0', () => {
  console.log(`📚 Studia działa na porcie ${config.port}`);
  console.log(`   dane: ${config.dataDir}`);
  if (config.storageEphemeral) {
    console.warn('   UWAGA: brak wolumenu Railway — baza zniknie przy następnym wdrożeniu. Dodaj Volume z mount path /data (README).');
  }
  console.log(`   poczta: ${mailConfigured() ? `${config.imap.user} @ ${config.imap.host}` : 'nie skonfigurowana'}`);
  console.log(`   AI: ${aiConfigured() ? config.ai.model : 'wyłączone (brak ANTHROPIC_API_KEY)'}`);
});

startProcessor();

if (mailConfigured() && config.syncIntervalMinutes > 0) {
  const run = () => syncNow().then((n) => {
    if (n) console.log(`[sync] Nowe maile: ${n}`);
    kickProcessor();
  });
  setTimeout(run, 5000);
  setInterval(run, config.syncIntervalMinutes * 60 * 1000).unref();
}

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    console.log('Zamykanie…');
    process.exit(0);
  });
}
