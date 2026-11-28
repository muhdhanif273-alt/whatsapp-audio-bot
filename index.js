
const http = require('http');
const fs = require('fs');
const path = require('path');

const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage
} = require('@whiskeysockets/baileys');

const P = require('pino');
const ffmpeg = require('fluent-ffmpeg');

const PORT = process.env.PORT || 10000;
const PHONE_NUMBER = process.env.PHONE_NUMBER;

const SESSION_DIR = process.env.SESSION_DIR || './session';

let reconnectTimer = null;
let isStarting = false;
let currentSocket = null;

// Render HTTP server
http.createServer((req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/plain'
  });

  res.end('WhatsApp Bot is running!');
}).listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on port ${PORT}`);
});

// Start WhatsApp bot
async function startBot() {
  if (isStarting) return;

  isStarting = true;

  try {
    const { state, saveCreds } =
      await useMultiFileAuthState(SESSION_DIR);

    const sock = makeWASocket({
      auth: state,
      logger: P({ level: 'silent' }),
      printQRInTerminal: false,
      browser: ['Ubuntu', 'Chrome', '20.0.04'],
      connectTimeoutMs: 60000,
      defaultQueryTimeoutMs: 60000,
      keepAliveIntervalMs: 20000
    });

    currentSocket = sock;

    sock.ev.on('creds.update', saveCreds);

    let pairingRequested = false;

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect } = update;

      if (
        connection === 'open'
      ) {
        console.log('WhatsApp Bot Connected!');
      }

      if (
        connection === 'connecting' &&
        !state.creds.registered &&
        !pairingRequested &&
        PHONE_NUMBER
      ) {
        pairingRequested = true;

        try {
          await new Promise(resolve =>
            setTimeout(resolve, 3000)
          );

          if (sock !== currentSocket) return;

          const code = await sock.requestPairingCode(
            PHONE_NUMBER.replace(/[^0-9]/g, '')
          );

          console.log('PAIRING CODE:', code);

        } catch (error) {
          console.log(
            'Pairing error:',
            error.message
          );

          pairingRequested = false;
        }
      }

      if (connection === 'close') {
        const status =
          lastDisconnect?.error?.output?.statusCode;

        console.log('WhatsApp connection closed:', status);

        if (sock !== currentSocket) return;

        isStarting = false;

        if (status === DisconnectReason.loggedOut) {
          console.log(
            'WhatsApp logged out. Delete old session and pair again.'
          );
          return;
        }

        if (!reconnectTimer) {
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            startBot();
          }, 5000);
        }
      }
    });

    // Incoming messages
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;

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

        // MENU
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

        // PING
        else if (command === '.ping') {
          await sock.sendMessage(chat, {
            text: 'Pong! Bot is online ⚡'
          });
        }

        // VIDEO TO AUDIO
        else if (
          command === '.s-audio' ||
          command === '.toaudio'
        ) {
          const video = msg.message.videoMessage;

          if (!video) {
            await sock.sendMessage(chat, {
              text: 'Please send a video with caption .s-audio or .toaudio'
            });
            continue;
          }

          const input = path.join(
            '/tmp',
            `video-${Date.now()}.mp4`
          );

          const output = input.replace('.mp4', '.mp3');

          try {
            await sock.sendMessage(chat, {
              text: '⏳ Processing your video...'
            });

            const buffer = await downloadMediaMessage(
              msg,
              'buffer',
              {},
              {
                logger: P({ level: 'silent' })
              }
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

            console.log('Audio conversion successful!');

          } catch (error) {
            console.log('Conversion error:', error);

            await sock.sendMessage(chat, {
              text: '❌ Failed to process video. Please try again.'
            });

          } finally {
            if (fs.existsSync(input)) {
              fs.unlinkSync(input);
            }

            if (fs.existsSync(output)) {
              fs.unlinkSync(output);
            }
          }
        }
      }
    });

  } catch (error) {
    console.log('Bot startup error:', error);

    isStarting = false;

    if (!reconnectTimer) {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        startBot();
      }, 10000);
    }
  }
}

startBot();
