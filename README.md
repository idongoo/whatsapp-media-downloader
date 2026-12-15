# WhatsApp Media Downloader Bot

A WhatsApp media downloader built with **Node.js** and **Baileys**. Download media from supported social media platforms and receive it directly in your WhatsApp chat.

## ✨ Features

- Download videos and photos from supported social media platforms.
- Instagram post and carousel media downloading.
- YouTube video downloads with selectable resolutions.
- YouTube audio downloads in multiple formats.
- TikTok video downloading.
- Facebook video downloading.
- Pinterest media downloading.
- Automatic media delivery directly to WhatsApp.
- Media metadata support.
- Document-to-media conversion.

## 🌐 Supported Platforms

- Instagram
- YouTube
- YouTube Music
- TikTok
- Facebook
- Pinterest

Platform availability may depend on the source platform and downloader compatibility.

## ⚙️ Requirements

- Node.js
- npm
- yt-dlp
- FFmpeg
- Python 3

Some platforms or features may require additional configuration or API access.

## 🔧 Configuration

The project uses environment variables for optional configuration.

| Variable | Description |
|---|---|
| `BOXLAND_API_KEY` | API key required for TikTok downloads |
| `YTDLP_PATH` | Path to the yt-dlp executable |
| `METADATA_SCRIPT` | Path to the metadata processing script |

Instagram downloads may require valid Instagram cookies.

## 🔒 Security

- Keep API keys and credentials private.
- Never publish your `.env` file.
- Do not share Instagram cookies or authentication sessions.
- Keep private account information out of public repositories.

## ⚠️ Disclaimer

This project is provided for educational and personal use. Users are responsible for complying with the terms of service of the platforms they access and respecting copyright and content ownership.

## 📄 License

No license has been specified for this project yet. All rights remain with their respective owners.
