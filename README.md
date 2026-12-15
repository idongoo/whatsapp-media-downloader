# WhatsApp Media Downloader Bot

A WhatsApp media downloader built with **Node.js** and **Baileys**. Download media from supported social media platforms and receive it directly in your WhatsApp chat.

## ✨ Features

- **Instagram** — Download photos, videos, and carousel posts.
- **TikTok** — Download videos using the Boxland API.
- **Facebook** — Download supported media.
- **Pinterest** — Download supported media.
- **YouTube** — Download videos with selectable quality options or extract audio.
- **YouTube Music** — Download audio in supported formats.
- **Document to Media** — Convert supported image and video documents into regular WhatsApp media messages.

## 🛠️ Requirements

- Node.js
- npm
- Python 3
- FFmpeg
- yt-dlp
- gallery-dl

## ▶️ Usage

Start the bot:

```bash
npm start
```

Scan the WhatsApp QR code when prompted to link your account.

Once connected, send a supported social media link to the bot.

Available commands:

```text
/help
/ping
```

## 🔍 Code Validation

Check the JavaScript syntax:

```bash
npm run check
```

## 📁 Project Structure

```text
.
├── index.github.js
├── metadata.py
├── package.json
├── package-lock.json
├── .env.example
├── .gitignore
└── README.md
```

## 🔐 Security

This public version does not include a user whitelist. Anyone who can message the bot may be able to use its download features.

Never publish:

- API keys or `.env` files
- WhatsApp authentication sessions
- Instagram cookies
- Personal account information

## ⚠️ Disclaimer

This project is intended for educational and personal use.

- Download availability depends on the supported platforms and their current restrictions.
- Platform updates may affect download functionality.
- Users are responsible for complying with applicable terms of service and copyright laws.

## 📄 License

No license has been specified yet. All rights remain with the respective copyright holder unless a license is added to this repository.
