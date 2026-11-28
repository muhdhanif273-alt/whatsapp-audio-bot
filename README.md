# WhatsApp Sticker Bot

Makes stickers from images, GIFs and videos.

- Private chat: send media and get a sticker.
- Groups: send media with the caption `.sticker`.
- `.sticker full` keeps the whole image.
- `.sticker audio` also sends the video's sound as a voice note.

Deploy on Render as a Docker web service. Set `PHONE_NUMBER`, `PACK_NAME` and `AUTHOR` as environment variables.
