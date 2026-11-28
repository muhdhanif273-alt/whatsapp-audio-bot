const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
} = require('@whiskeysockets/baileys');
const { Sticker, StickerTypes } = require('wa-sticker-formatter');
const pino = require('pino');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PACK = process.env.PACK_NAME || 'My Stickers';
const AUTHOR = process.env.AUTHOR || 'Sticker Bot';
const PHONE = (process.env.PHONE_NUMBER || '').replace(/\D/g, '');
const AUTH_DIR = process.env.AUTH_DIR || './auth';
const MAX_VIDEO_SECONDS = 10;

let currentSock = null;
let isOpen = false;

const page = (body) =>
  `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">` +
  `<body style="font-family:sans-serif;text-align:center;padding:24px;background:#111;color:#fff">${body}</body>`;

http
  .createServer(async (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');

    if (req.url.startsWith('/pair')) {
      if (isOpen || (currentSock && currentSock.authState.creds.registered)) {
        return res.end(page('<h2>Already linked ✅</h2><p>The bot is connected to WhatsApp.</p>'));
      }
      if (!PHONE) {
        return res.end(page('<h2>PHONE_NUMBER is not set</h2><p>Add it in Render → Environment.</p>'));
      }
      if (!currentSock) {
        return res.end(page('<h2>Starting...</h2><p>Wait 20 seconds, then <a style="color:#4af" href="/pair">tap here</a>.</p>'));
      }
      try {
        const code = await currentSock.requestPairingCode(PHONE);
        return res.end(page(
          `<p>Type this in WhatsApp now:</p>` +
          `<h1 style="font-size:16vw;letter-spacing:4px;font-family:monospace">${code}</h1>` +
          `<p>Expired? <a style="color:#4af" href="/pair">Get a new code</a></p>`
        ));
      } catch (e) {
        return res.end(page(
          `<h2>Could not get a code</h2><p>${e.message}</p>` +
          `<p><a style="color:#4af" href="/pair">Try again</a> in 20 seconds.</p>`
        ));
      }
    }

    return res.end(page(
      `<h2>Sticker bot is running</h2>` +
      `<p>Status: ${isOpen ? 'Linked ✅' : 'Not linked yet'}</p>` +
      (isOpen ? '' : `<p><a style="color:#4af;font-size:22px" href="/pair">Get pairing code</a></p>`)
    ));
  })
  .listen(process.env.PORT || 3000);

function extractAudio(videoBuffer) {
  return new Promise((resolve, reject) => {
    const id = Date.now() + '-' + Math.random().toString(36).slice(2);
    const inFile = path.join(os.tmpdir(), `in-${id}.mp4`);
    const outFile = path.join(os.tmpdir(), `out-${id}.ogg`);
    fs.writeFileSync(inFile, videoBuffer);
    const ff = spawn('ffmpeg', [
      '-y', '-i', inFile, '-vn', '-t', String(MAX_VIDEO_SECONDS),
      '-c:a', 'libopus', '-b:a', '48k', outFile,
    ]);
    ff.on('close', (code) => {
      try {
        if (code !== 0 || !fs.existsSync(outFile)) return resolve(null);
        resolve(fs.readFileSync(outFile));
      } finally {
        fs.rmSync(inFile, { force: true });
        fs.rmSync(outFile, { force: true });
      }
    });
    ff.on('error', reject);
  });
}

const HELP = `*Sticker Bot*
• Send an image / GIF / video in private chat → sticker automatically
• In groups: send media with caption *.sticker* or reply to media with *.sticker*
• *.sticker full* → no cropping
• *.sticker audio* → animated sticker + the video's sound as a voice note
(WhatsApp stickers can't hold sound, so audio is sent right after the sticker.)`;

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    browser: ['Ubuntu', 'Chrome', '22.04'],
  });
  currentSock = sock;

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', ({ connection, lastDisconnect }) => {
    if (connection === 'open') {
      isOpen = true;
      console.log('Connected to WhatsApp');
    }
    if (connection === 'close') {
      isOpen = false;
      const code = lastDisconnect?.error?.output?.statusCode;
      console.log('Connection closed, code:', code);
      if (code === DisconnectReason.loggedOut) {
        console.log('Logged out. Clear the auth folder and pair again.');
      } else {
        console.log('Reconnecting...');
        setTimeout(start, 2000);
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    const msg = messages[0];
    if (!msg?.message || msg.key.fromMe) return;

    const jid = msg.key.remoteJid;
    const isGroup = jid.endsWith('@g.us');
    const m = msg.message;

    const text = (
      m.conversation ||
      m.extendedTextMessage?.text ||
      m.imageMessage?.caption ||
      m.videoMessage?.caption ||
      ''
    ).trim().toLowerCase();

    if (text === '.help' || text === '.start') {
      return sock.sendMessage(jid, { text: HELP }, { quoted: msg });
    }

    let target = null;
    if (m.imageMessage || m.videoMessage) {
      target = msg;
    } else {
      const ctx = m.extendedTextMessage?.contextInfo;
      if (ctx?.quotedMessage && (ctx.quotedMessage.imageMessage || ctx.quotedMessage.videoMessage)) {
        target = {
          key: { remoteJid: jid, id: ctx.stanzaId, participant: ctx.participant },
          message: ctx.quotedMessage,
        };
      }
    }
    if (!target) return;

    const isCommand = text.startsWith('.sticker') || text.startsWith('.s ') || text === '.s';
    if (isGroup && !isCommand) return;
    if (!isGroup && text && !isCommand) return;

    const wantsFull = text.includes('full');
    const wantsAudio = text.includes('audio');
    const media = target.message.imageMessage || target.message.videoMessage;
    const isVideo = !!target.message.videoMessage;

    if (isVideo && media.seconds > MAX_VIDEO_SECONDS) {
      return sock.sendMessage(jid, { text: `Video too long. Max ${MAX_VIDEO_SECONDS} seconds.` }, { quoted: msg });
    }

    try {
      const buffer = await downloadMediaMessage(target, 'buffer', {}, {
        logger: pino({ level: 'silent' }),
        reuploadRequest: sock.updateMediaMessage,
      });

      const sticker = new Sticker(buffer, {
        pack: PACK,
        author: AUTHOR,
        type: wantsFull ? StickerTypes.FULL : StickerTypes.CROPPED,
        quality: 50,
      });
      await sock.sendMessage(jid, { sticker: await sticker.toBuffer() }, { quoted: msg });

      if (isVideo && wantsAudio) {
        const audio = await extractAudio(buffer);
        if (audio) {
          await sock.sendMessage(
            jid,
            { audio, mimetype: 'audio/ogg; codecs=opus', ptt: true },
            { quoted: msg }
          );
        } else {
          await sock.sendMessage(jid, { text: 'That video has no audio track.' }, { quoted: msg });
        }
      }
    } catch (err) {
      console.error(err);
      await sock.sendMessage(jid, { text: 'Could not make the sticker. Try a different file.' }, { quoted: msg });
    }
  });
}

start();
