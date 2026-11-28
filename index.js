const http = require('http');

const PORT = process.env.PORT || 10000;

http.createServer((req, res) => {
  res.writeHead(200);
  res.end('WhatsApp Bot is running!');
}).listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on port ${PORT}`);
});
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage
} = require('@whiskeysockets/baileys');

const P = require('pino');
const ffmpeg = require('fluent-ffmpeg');
const fs = require('fs');
const path = require('path');

async function startBot() {
  const { state, saveCreds } =
    await useMultiFileAuthState('./session');

  const sock = makeWASocket({
    auth: state,
    logger: P({ level: 'silent' }),
    printQRInTerminal: false
  });

  sock.ev.on('creds.update', saveCreds);

  let pairingRequested = false;

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect } = update;

    if (
      !state.creds.registered &&
      !pairingRequested &&
      process.env.PHONE_NUMBER
    ) {
      pairingRequested = true;

      try {
        const code = await sock.requestPairingCode(
          process.env.PHONE_NUMBER
        );

        console.log('PAIRING CODE:', code);
      } catch (error) {
        console.log('Pairing error:', error);
        pairingRequested = false;
      }
    }

    if (connection === 'open') {
      console.log('WhatsApp Bot Connected!');
    }

    if (connection === 'close') {
      const status = lastDisconnect?.error?.output?.statusCode;

      if (status !== DisconnectReason.loggedOut) {
        startBot();
      } else {
        console.log('WhatsApp logged out.');
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages }) => {
    for (const msg of messages) {
      if (!msg.message || msg.key.fromMe) continue;

      const message =
        msg.message.extendedTextMessage?.text ||
        msg.message.videoMessage?.caption ||
        msg.message.imageMessage?.caption ||
        msg.message.conversation ||
        '';

      const command = message.trim().toLowerCase();
      const chat = msg.key.remoteJid;

      if (command === '.menu') {
        await sock.sendMessage(chat, {
          text:
`╔══════════════════╗
       WHATSAPP BOT
╚══════════════════╝

🎵 .s-audio
Convert video to audio

🎵 .toaudio
Convert video to MP3

⚡ .ping
Check bot status`
        });
      }

      else if (command === '.ping') {
        await sock.sendMessage(chat, {
          text: 'Pong! Bot is online ⚡'
        });
      }

      else if (
        command === '.s-audio' ||
        command === '.toaudio'
      ) {
        const video = msg.message.videoMessage;

        if (!video) {
          await sock.sendMessage(chat, {
            text: 'Sila hantar video bersama caption .s-audio'
          });
          continue;
        }

        const input = path.join('/tmp', `video-${Date.now()}.mp4`);
        const output = input.replace('.mp4', '.mp3');

        try {
          await sock.sendMessage(chat, {
            text: '⏳ Sedang memproses video...'
          });

          const buffer = await downloadMediaMessage(
            msg,
            'buffer',
            {},
            { logger: P({ level: 'silent' }) }
          );

          fs.writeFileSync(input, buffer);

          await new Promise((resolve, reject) => {
            ffmpeg(input)
              .noVideo()
              .audioCodec('libmp3lame')
              .audioBitrate(128)
              .save(output)
              .on('end', resolve)
              .on('error', reject);
          });

          await sock.sendMessage(chat, {
            audio: fs.readFileSync(output),
            mimetype: 'audio/mpeg',
            fileName: 'audio.mp3'
          });

        } catch (error) {
          console.log(error);

          await sock.sendMessage(chat, {
            text: '❌ Gagal memproses video.'
          });

        } finally {
          if (fs.existsSync(input)) fs.unlinkSync(input);
          if (fs.existsSync(output)) fs.unlinkSync(output);
        }
      }
    }
  });
}

startBot();
