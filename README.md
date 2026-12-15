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

## 📥 Installation

### 1. Clone the repository

```bash
git clone https://github.com/idongoo/whatsapp-media-downloader.git
cd whatsapp-media-downloader
```

### 2. Install system dependencies

For Termux:

```bash
pkg update && pkg upgrade
pkg install nodejs-lts python ffmpeg git
python -m pip install -U yt-dlp gallery-dl
```

### 3. Install Node.js dependencies

```bash
npm install
```

### 4. Configure environment variables

Create your environment configuration:

```bash
cp .env.example .env
```

Edit `.env` if necessary:

```env
BOXLAND_API_KEY=
YTDLP_PATH=yt-dlp
METADATA_SCRIPT=./metadata.py
```

**Configuration details:**

- `BOXLAND_API_KEY` is optional and required only for TikTok downloads.
- `YTDLP_PATH` defaults to `yt-dlp`.
- `METADATA_SCRIPT` defaults to `./metadata.py`.

### 5. Instagram authentication

Some Instagram content may require authentication.

If needed, place your exported Instagram cookies in the project directory:

```text
instagram-cookies.txt
```

Keep your cookies private. Never upload them to GitHub.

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
