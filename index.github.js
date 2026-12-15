import 'dotenv/config';

import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage
} from '@whiskeysockets/baileys';

import P from 'pino';
import qrcode from 'qrcode-terminal';
import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

const execFileAsync = promisify(execFile);

const API_KEY = process.env.BOXLAND_API_KEY;
const API_URL = 'https://boxland.app/api/v1/video/info';

const MAX_SIZE = 100 * 1024 * 1024;
const MAX_DOWNLOAD_SIZE = 1024 * 1024 * 1024;

const YTDLP_PATH =
  process.env.YTDLP_PATH ||
  'yt-dlp';

const pendingYouTube = new Map();
const pendingYouTubeMusic = new Map();

let reconnectTimer = null;

// IDENTITAS PENGIRIM
function getSenderNumber(msg) {
  const senderJid =
    msg.key.participantAlt ||
    msg.key.remoteJidAlt ||
    msg.key.participant ||
    msg.key.remoteJid ||
    '';

  return senderJid.split('@')[0].replace(/\D/g, '');
}

function getExtension(mimetype) {
  const types = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'video/mp4': '.mp4',
    'video/quicktime': '.mov',
    'video/webm': '.webm'
  };

  return types[mimetype] || '.bin';
}

function getText(message) {
  return (
    message.conversation ||
    message.extendedTextMessage?.text ||
    message.imageMessage?.caption ||
    message.videoMessage?.caption ||
    message.documentMessage?.caption ||
    ''
  ).trim();
}

function getListSelection(message) {
  return message.listResponseMessage?.singleSelectReply?.selectedRowId || '';
}

function getNativeFlowSelection(message) {
  const templateButtonId = message.templateButtonReplyMessage?.selectedId;
  if (templateButtonId) return templateButtonId;

  const raw = message.interactiveResponseMessage
    ?.nativeFlowResponseMessage?.paramsJson;

  try {
    return JSON.parse(raw || '{}')?.id || '';
  } catch {
    return '';
  }
}

async function downloadMessageMedia(msg) {
  return await downloadMediaMessage(
    msg,
    'buffer',
    {},
    {
      logger: P({ level: 'silent' })
    }
  );
}

// BERSIHKAN JUDUL UNTUK NAMA FILE
function safeFileName(title) {
  return String(title || 'YouTube Audio')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 150) || 'YouTube Audio';
}

// TIKTOK
async function downloadTikTok(sock, jid, url, quotedMsg) {
  if (!API_KEY) {
    throw new Error('API KEY tidak ditemukan.');
  }

  const parsed = new URL(url);

  const validHost =
    parsed.hostname === 'tiktok.com' ||
    parsed.hostname.endsWith('.tiktok.com');

  if (!validHost) {
    throw new Error('Link bukan TikTok.');
  }

  if (quotedMsg?.key) {
    await sock.sendMessage(jid, {
      react: { text: '⏳', key: quotedMsg.key }
    });
  }

  const params = new URLSearchParams({ url });

  const response = await fetch(
    API_URL + '?' + params.toString(),
    {
      headers: {
        'X-API-Key': API_KEY
      }
    }
  );

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(
      'API TikTok error: ' + response.status + ' - ' + errorBody.slice(0, 500)
    );
  }

  const data = await response.json();

  const videoFormat = data.formats?.find(
    item => item.kind === 'video' && item.download_url
  );

  if (!videoFormat) {
    throw new Error('Video tidak ditemukan.');
  }

  const result = await fetch(videoFormat.download_url);

  if (!result.ok) {
    throw new Error('Gagal mengambil video.');
  }

  const buffer = Buffer.from(await result.arrayBuffer());

  if (buffer.length > MAX_SIZE) {
    throw new Error('Video lebih dari 64 MB.');
  }

  await sock.sendMessage(jid, {
    video: buffer,
    mimetype: 'video/mp4',
    caption: '*Uploaded by* ' + (data.author?.nickname || data.author?.name || data.author_name || data.uploader || data.username || (typeof data.author === 'string' ? data.author : '') || 'TikTok') + ((data.title || data.description) ? '\n\n' + (data.title || data.description) : '')
  }, { quoted: quotedMsg });

  console.log('Video TikTok berhasil dikirim.');
}

// PERIKSA KUALITAS YOUTUBE
async function inspectYouTube(url) {
  console.log('[YT-DIAG] inspectYouTube mulai:', url);
  console.log('[YT-DIAG] yt-dlp path:', YTDLP_PATH);
  const startedAt = Date.now();
  let result;
  try {
    result = await execFileAsync(YTDLP_PATH, [
    '--dump-single-json',
    '--skip-download',
    '--no-warnings',
    '--no-playlist',
    '--js-runtimes', 'node',
    url
  ], {
    maxBuffer: 20 * 1024 * 1024,
    timeout: 120000
    });
  } catch (error) {
    console.error('[YT-DIAG] yt-dlp GAGAL setelah', Date.now() - startedAt, 'ms');
    console.error('[YT-DIAG] code:', error.code, 'signal:', error.signal);
    console.error('[YT-DIAG] stderr:', String(error.stderr || '').slice(0, 4000));
    console.error('[YT-DIAG] stdout:', String(error.stdout || '').slice(0, 1000));
    throw new Error('yt-dlp gagal: ' + (error.stderr || error.message || 'unknown error'));
  }

  const stdout = result.stdout;
  console.log('[YT-DIAG] yt-dlp selesai dalam', Date.now() - startedAt, 'ms; stdout:', stdout.length, 'karakter');
  const info = JSON.parse(stdout);
  console.log('[YT-DIAG] JSON terbaca; judul:', info.title, '; format:', (info.formats || []).length);

  const heights = [...new Set(
    (info.formats || [])
      .filter(format => format.height && format.vcodec !== 'none')
      .map(format => Number(format.height))
  )].sort((a, b) => b - a);

  return {
    title: info.title || 'Video YouTube',
    heights: heights.length
      ? heights
      : [1080, 720, 480, 360]
  };
}

// DOWNLOAD YOUTUBE, FACEBOOK, INSTAGRAM, PINTEREST
async function downloadWithYtDlp(sock, jid, url, mode, height, videoTitle, quotedMsg, audioFormat = 'mp3') {
  const folder = await fs.mkdtemp(
    path.join(os.tmpdir(), 'wa-download-')
  );

  const title = safeFileName(videoTitle || 'Media Download');

  const hostname = new URL(url).hostname
    .toLowerCase().replace(/^www\./, '');

  const isInstagram =
    hostname === 'instagram.com' ||
    hostname.endsWith('.instagram.com');

  const isInstagramPost =
    isInstagram && /^\/p\//i.test(new URL(url).pathname);

  const output = path.join(
    folder,
    isInstagram
      ? '%(autonumber)03d-' + title + '.%(ext)s'
      : title + '.%(ext)s'
  );

  try {
    const args = [
      '--no-warnings',
      '--no-progress',
      '--write-info-json',
      '--js-runtimes', 'node',
      '--force-ipv4',
      '--remote-components', 'ejs:github',
      '-o', output
    ];

    if (isInstagram && !isInstagramPost) {
      args.push('--yes-playlist');

      const cookiesPath = path.join(
        os.homedir(), 'wa-bot', 'instagram-cookies.txt'
      );

      await fs.access(cookiesPath);
      args.push('--cookies', cookiesPath);
    } else if (!isInstagram) {
      args.push('--no-playlist');
    }

    if (mode === 'audio') {
      args.push(
        '-f', 'bestaudio/best',
        '-x',
        '--audio-format', audioFormat,
        '--audio-quality', '0',
        '--embed-metadata',
        '--embed-thumbnail',
        '--convert-thumbnails', 'jpg',
        '--parse-metadata', '%(title)s:%(meta_title)s'
      );
    } else if (isInstagram) {
      // Instagram carousel bisa berisi foto dan video.
      // Biarkan yt-dlp memilih format terbaik tiap item.
      args.push('--ignore-errors');
    } else if (height) {
      const format =
        'bestvideo[height<=' + height +
        ']+bestaudio/best[height<=' + height + ']/best';

      args.push(
        '-f', format,
        '--merge-output-format', 'mp4'
      );
    } else {
      args.push(
        '-f', 'bv*+ba/b',
        '--merge-output-format', 'mp4'
      );
    }

    args.push(url);

    if (quotedMsg?.key) {
      await sock.sendMessage(jid, {
        react: { text: '⏳', key: quotedMsg.key }
      });
    }

    if (isInstagramPost) {
      const cookiesPath = path.join(
        os.homedir(), 'wa-bot', 'instagram-cookies.txt'
      );

      await fs.access(cookiesPath);

      await execFileAsync('gallery-dl', [
        '--cookies', cookiesPath,
        '--write-info-json',
        '-D', folder,
        '--filename',
        '{post_shortcode}{num:?_//>03}.{extension}',
        url
      ], {
        maxBuffer: 20 * 1024 * 1024,
        timeout: 600000
      });
    } else {
      await execFileAsync(YTDLP_PATH, args, {
        maxBuffer: 20 * 1024 * 1024,
        timeout: 300000
      });
    }

    const names = await fs.readdir(folder);

    // KIRIM SEMUA FOTO/VIDEO CAROUSEL INSTAGRAM
    if (isInstagram) {
      const extensions = [
        '.mp4', '.m4v', '.mov', '.webm',
        '.jpg', '.jpeg', '.png', '.webp'
      ];

      const mediaFiles = names.filter(name =>
        extensions.includes(path.extname(name).toLowerCase()) &&
        !name.endsWith('.part') &&
        !name.endsWith('.ytdl')
      ).sort((a, b) => a.localeCompare(b, undefined, {
        numeric: true
      }));

      if (!mediaFiles.length) {
        throw new Error('Media Instagram tidak ditemukan.');
      }

      let lastSentMessage;
      let albumParentKey = null;
      let captionAdded = false;

      if (isInstagramPost) {
        let expectedImageCount = 0;
        let expectedVideoCount = 0;

        for (const name of mediaFiles) {
          const ext = path.extname(name).toLowerCase();
          const stats = await fs.stat(path.join(folder, name));

          if (['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
            expectedImageCount++;
          } else if (
            ['.mp4', '.m4v', '.mov', '.webm'].includes(ext) &&
            stats.size <= MAX_SIZE
          ) {
            expectedVideoCount++;
          }
        }

        if (expectedImageCount + expectedVideoCount > 1) {
          const albumMessage = await sock.sendMessage(jid, {
            album: {
              expectedImageCount,
              expectedVideoCount
            }
          }, { quoted: quotedMsg });

          albumParentKey = albumMessage.key;
        }
      }

      for (let i = 0; i < mediaFiles.length; i++) {
        const fileName = mediaFiles[i];
        const filePath = path.join(folder, fileName);
        const ext = path.extname(fileName).toLowerCase();
        const stats = await fs.stat(filePath);

        if (stats.size > MAX_DOWNLOAD_SIZE) {
          throw new Error('Media melebihi batas unduhan 1 GB: ' + fileName);
        }

        let info = {};

        if (isInstagramPost) {
          try {
            info = JSON.parse(await fs.readFile(
              path.join(folder, 'info.json'), 'utf8'
            ));
          } catch {}
        } else {
          const infoName = path.parse(fileName).name + '.info.json';

          if (names.includes(infoName)) {
            try {
              info = JSON.parse(await fs.readFile(
                path.join(folder, infoName), 'utf8'
              ));
            } catch {}
          }
        }

        const account = (
          info.fullname || info.uploader ||
          info.channel || info.creator || 'Instagram'
        ).replace(/^@/, '');

        const isAlbumMedia =
          ['.jpg', '.jpeg', '.png', '.webp'].includes(ext) ||
          (['.mp4', '.m4v', '.mov', '.webm'].includes(ext) &&
           stats.size <= MAX_SIZE);

        const shouldAddCaption = isInstagramPost
          ? (isAlbumMedia ? !captionAdded : (!albumParentKey && i === 0))
          : i === 0;

        const caption = shouldAddCaption
          ? [
              '*Uploaded by* ' + account,
              (info.description || '').trim()
            ].filter(Boolean).join('\n\n')
          : '';

        if (caption) captionAdded = true;

        const albumAssociation = albumParentKey && isAlbumMedia
          ? {
              association: {
                type: 'MEDIA_ALBUM',
                parent: albumParentKey
              }
            }
          : {};

        if (['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
          lastSentMessage = await sock.sendMessage(jid, {
            image: { url: filePath },
            caption,
            ...albumAssociation
          }, { quoted: quotedMsg });
        } else if (
          ['.mp4', '.m4v', '.mov', '.webm'].includes(ext) &&
          stats.size <= MAX_SIZE
        ) {
          lastSentMessage = await sock.sendMessage(jid, {
            video: { url: filePath },
            mimetype: ext === '.mov' ? 'video/quicktime' : 'video/mp4',
            caption,
            ...albumAssociation
          }, { quoted: quotedMsg });
        } else {
          lastSentMessage = await sock.sendMessage(jid, {
            document: { url: filePath },
            mimetype: 'application/octet-stream',
            fileName,
            caption
          }, { quoted: quotedMsg });
        }

        console.log(
          '[INSTAGRAM] Terkirim ' + (i + 1) + '/' +
          mediaFiles.length + ': ' + fileName
        );
      }

      if (quotedMsg?.key) {
        await sock.sendMessage(jid, {
          react: { text: '✅', key: quotedMsg.key }
        });
      }

      return lastSentMessage;
    }

    const infoFile = names.find(name => name.endsWith('.info.json'));
    let sourceInfo = {};

    if (infoFile) {
      sourceInfo = JSON.parse(
        await fs.readFile(path.join(folder, infoFile), 'utf8')
      );
    }

    let fileName = names.find(name =>
      !name.endsWith('.part') &&
      !name.endsWith('.ytdl') &&
      !name.endsWith('.info.json')
    );

    if (!fileName) {
      throw new Error('File hasil unduhan tidak ditemukan.');
    }

    let filePath = path.join(folder, fileName);

    const isYouTube =
      hostname === 'youtube.com' ||
      hostname.endsWith('.youtube.com') ||
      hostname === 'youtu.be' ||
      hostname.endsWith('.youtu.be');

    // KOMPATIBILITAS SEMUA VIDEO YOUTUBE UNTUK WHATSAPP
    if (isYouTube && path.extname(filePath).toLowerCase() === '.mp4') {
      const probe = await execFileAsync('ffprobe', [
        '-v', 'error',
        '-show_entries', 'stream=codec_type,codec_name',
        '-of', 'json',
        filePath
      ]);

      const streams = JSON.parse(probe.stdout).streams || [];
      const videoCodec = streams.find(s => s.codec_type === 'video')?.codec_name;
      const audioCodec = streams.find(s => s.codec_type === 'audio')?.codec_name;

      if (videoCodec !== 'h264' || (audioCodec && audioCodec !== 'aac')) {
        const convertedPath = path.join(
          folder,
          path.parse(fileName).name + '-whatsapp.mp4'
        );

        await execFileAsync('ffmpeg', [
          '-y',
          '-i', filePath,
          '-map', '0:v:0',
          '-map', '0:a?',
          '-c:v', 'libx264',
          '-preset', 'slow',
          '-crf', '16',
          '-pix_fmt', 'yuv420p',
          '-fps_mode', 'passthrough',
          '-tag:v', 'avc1',
          '-c:a', 'aac',
          '-b:a', '192k',
          '-movflags', '+faststart',
          convertedPath
        ], {
          maxBuffer: 20 * 1024 * 1024,
          timeout: 600000
        });

        await fs.rm(filePath, { force: true });
        filePath = convertedPath;
        fileName = path.basename(convertedPath);
      }
    }

    if (isInstagram && path.extname(filePath).toLowerCase() === '.mp4') {
      const probe = await execFileAsync('ffprobe', [
        '-v', 'error',
        '-show_entries', 'stream=codec_type,codec_name',
        '-of', 'json',
        filePath
      ]);

      const streams = JSON.parse(probe.stdout).streams || [];
      const videoCodec = streams.find(s => s.codec_type === 'video')?.codec_name;
      const audioCodec = streams.find(s => s.codec_type === 'audio')?.codec_name;

      const needsVideoConversion = videoCodec !== 'h264';
      const needsAudioConversion = audioCodec && audioCodec !== 'aac';

      if (needsVideoConversion || needsAudioConversion) {
        const convertedPath = path.join(
          folder,
          path.parse(fileName).name + '-whatsapp.mp4'
        );

        await execFileAsync('ffmpeg', [
          '-y',
          '-i', filePath,
          '-map', '0:v:0',
          '-map', '0:a?',
          ...(needsVideoConversion
            ? ['-c:v', 'libx264', '-preset', 'slow', '-crf', '16',
               '-pix_fmt', 'yuv420p', '-fps_mode', 'passthrough',
               '-tag:v', 'avc1']
            : ['-c:v', 'copy']),
          ...(needsAudioConversion
            ? ['-c:a', 'aac', '-b:a', '192k']
            : ['-c:a', 'copy']),
          '-movflags', '+faststart',
          convertedPath
        ], {
          maxBuffer: 20 * 1024 * 1024,
          timeout: 600000
        });

        await fs.rm(filePath, { force: true });

        filePath = convertedPath;
        fileName = path.basename(convertedPath);
      }
    }

    const stats = await fs.stat(filePath);

    if (stats.size > MAX_DOWNLOAD_SIZE) {
      throw new Error('File melebihi batas unduhan 1 GB.');
    }

    const ext = path.extname(fileName).toLowerCase();
    const isAudio = mode === 'audio' ||
      ['.mp3', '.m4a', '.flac', '.opus'].includes(ext);

    // ENRICH YOUTUBE AUDIO METADATA
    if (isAudio && isYouTube && infoFile) {
      await execFileAsync('python', [
        process.env.METADATA_SCRIPT || path.join(process.cwd(), 'metadata.py'),
        filePath,
        path.join(folder, infoFile)
      ], {
        maxBuffer: 10 * 1024 * 1024,
        timeout: 60000
      });
    }

    const audioMimeTypes = {
      '.mp3': 'audio/mpeg',
      '.m4a': 'audio/mp4',
      '.flac': 'audio/flac',
      '.opus': 'audio/ogg'
    };

    const audioMime = audioMimeTypes[ext] || 'application/octet-stream';

    const originalCaption = (sourceInfo.description || '').trim();
    const accountName = sourceInfo.uploader ||
      sourceInfo.channel || sourceInfo.creator || '';

    const sourceIsInstagram = /instagram\\.com/i.test(url) ||
      /instagram/i.test(sourceInfo.extractor_key || '');

    const sourceIsPinterest = /pinterest/i.test(url) ||
      /pinterest/i.test(sourceInfo.extractor_key || '');

    const sourceIsFacebook = /facebook\.com|fb\.watch/i.test(url) ||
      /facebook/i.test(sourceInfo.extractor_key || '');

    let sourceCaption;

    if (sourceIsInstagram) {
      const accountLabel = accountName
        ? accountName.replace(/^@/, '')
        : 'Instagram';

      sourceCaption = [
        '*Uploaded by* ' + accountLabel,
        originalCaption
      ].filter(Boolean).join('\n\n');
    } else if (sourceIsPinterest) {
      const pinCaption = (sourceInfo.title || '').trim();
      const pinUrl = sourceInfo.webpage_url || url;

      sourceCaption = [
        '📌 *Pinterest' + (pinCaption ? ' — ' + pinCaption : '') + '*',
        '🔗 ' + pinUrl
      ].join('\n');
    } else if (sourceIsFacebook) {
      sourceCaption = [
        '*Uploaded by* ' + (accountName || 'Facebook'),
        originalCaption
      ].filter(Boolean).join('\n\n');
    } else {
      const channelLabel = accountName
        ? accountName.replace(/^@/, '')
        : 'YouTube';

      const videoTitle = (sourceInfo.title || '').trim();

      sourceCaption = [
        '*Uploaded by* ' + channelLabel,
        videoTitle,
        originalCaption
      ].filter(Boolean).join('\n\n');
    }

    let sentMessage;

    if (isAudio || stats.size > MAX_SIZE) {
      sentMessage = await sock.sendMessage(jid, {
        document: { url: filePath },
        mimetype: isAudio ? audioMime : 'video/mp4',
        fileName,
        caption: isAudio
          ? 'Audio YouTube: ' + title
          : sourceCaption
      }, { quoted: quotedMsg });
    } else if (ext === '.mp4') {
      sentMessage = await sock.sendMessage(jid, {
        video: { url: filePath },
        mimetype: 'video/mp4',
        caption: sourceCaption
      }, { quoted: quotedMsg });
    } else {
      sentMessage = await sock.sendMessage(jid, {
        document: { url: filePath },
        mimetype: 'application/octet-stream',
        fileName,
        caption: sourceCaption
      }, { quoted: quotedMsg });
    }

    if (quotedMsg?.key) {
      await sock.sendMessage(jid, {
        react: { text: '✅', key: quotedMsg.key }
      });
    }

    console.log('Download berhasil:', fileName);
    return sentMessage;
  } finally {
    await fs.rm(folder, {
      recursive: true,
      force: true
    });
  }
}

// START BOT
async function startBot() {
  const { state, saveCreds } =
    await useMultiFileAuthState('./auth_info');

  const sock = makeWASocket({
    auth: state,
    logger: P({ level: 'silent' })
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', ({
    connection,
    qr,
    lastDisconnect
  }) => {
    if (qr) {
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'open') {
      console.log('WhatsApp berhasil terhubung!');
    }

    if (connection === 'close') {
      const code =
        lastDisconnect?.error?.output?.statusCode;

      console.log('Koneksi terputus. Kode:', code);

      if (code === DisconnectReason.loggedOut) {
        console.log('Sesi logout. Hubungkan ulang manual.');
        return;
      }

      if (!reconnectTimer) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          startBot().catch(console.error);
        }, 5000);
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      if (!msg.message || msg.key.fromMe) continue;


      const jid = msg.key.remoteJid;
      let content = msg.message;

      if (content.ephemeralMessage) {
        content = content.ephemeralMessage.message;
      }

      if (content.documentWithCaptionMessage) {
        content = content.documentWithCaptionMessage.message;
      }

      const text = getText(content);

      const selectedRowId = getListSelection(content);
      const nativeFlowId = getNativeFlowSelection(content);
      const selectionId = nativeFlowId || selectedRowId;
      const isYouTubeQualityButton = selectionId.startsWith('yt_quality_');
      const isYouTubeAudioButton = selectionId === 'yt_audio';
      const isYouTubeMusicFormatButton = selectionId.startsWith('ytmusic_');

      if (isYouTubeQualityButton || isYouTubeAudioButton || isYouTubeMusicFormatButton) {
        try {
          await sock.sendMessage(jid, {
            react: { text: '⏳', key: msg.key }
          });
        } catch {}
      }

      const selectionCommand = selectionId.startsWith('yt_video_')
        ? '/yt ' + selectionId.slice('yt_video_'.length)
        : selectionId.startsWith('yt_quality_')
          ? '/yt ' + selectionId.slice('yt_quality_'.length)
          : isYouTubeAudioButton
            ? '/ytaudio'
            : isYouTubeMusicFormatButton
              ? '/ytmusicformat ' + selectionId.slice('ytmusic_'.length)
              : '';
      let effectiveText = selectionCommand || text;
      const senderNumber = getSenderNumber(msg);

      // DOCUMENT TO MEDIA: kirim foto/video sebagai media biasa
      const incomingDocument = content.documentMessage;

      if (incomingDocument) {
        const mime = incomingDocument.mimetype || '';
        const isImage = mime.startsWith('image/');
        const isVideo = mime.startsWith('video/');

        if (isImage || isVideo) {
          try {
            const declaredSize = Number(
              incomingDocument.fileLength?.toString?.() ||
              incomingDocument.fileLength || 0
            );

            if (declaredSize > MAX_SIZE) {
              throw new Error('File terlalu besar. Maksimal 100 MB.');
            }

            await sock.sendMessage(jid, {
              react: { text: '⏳', key: msg.key }
            });

            const buffer = await downloadMessageMedia({
              key: msg.key,
              message: content
            });

            if (!buffer?.length) {
              throw new Error('File gagal diunduh dari WhatsApp.');
            }

            if (buffer.length > MAX_SIZE) {
              throw new Error('File terlalu besar. Maksimal 100 MB.');
            }

            if (isImage) {
              await sock.sendMessage(jid, {
                image: buffer,
                mimetype: mime
              }, { quoted: msg });
            } else {
              await sock.sendMessage(jid, {
                video: buffer,
                mimetype: mime
              }, { quoted: msg });
            }

            await sock.sendMessage(jid, {
              react: { text: '✅', key: msg.key }
            });
          } catch (error) {
            console.error('Document to Media error:', error);
            await sock.sendMessage(jid, {
              react: { text: '❌', key: msg.key }
            });
            await sock.sendMessage(jid, {
              text: 'Gagal mengirim ulang media: ' + error.message
            });
          }

          continue;
        }
      }

      const pendingKey = jid + ':' + senderNumber;

      // PILIHAN ANGKA DARI MENU TEKS YOUTUBE
      const numericChoice = text.trim();
      const numericPending = pendingYouTube.get(pendingKey);
      if (numericPending && /^\d+$/.test(numericChoice)) {
        const choice = Number(numericChoice);
        if (choice >= 1 && choice <= numericPending.shownHeights.length) {
          effectiveText = '/yt ' + numericPending.shownHeights[choice - 1];
        } else {
          await sock.sendMessage(jid, {
            text: 'Pilihan tidak tersedia. Balas dengan angka 0 sampai ' + numericPending.shownHeights.length + '.'
          });
          continue;
        }
      }

      // PILIHAN FORMAT AUDIO YOUTUBE MUSIC
      if (effectiveText.toLowerCase().startsWith('/ytmusicformat ')) {
        const format = effectiveText.trim().split(/\s+/)[1]?.toLowerCase();
        const pending = pendingYouTubeMusic.get(pendingKey);
        const allowedFormats = ['mp3', 'm4a', 'flac', 'opus'];

        if (!pending || !allowedFormats.includes(format)) {
          await sock.sendMessage(jid, {
            text: 'Menu YouTube Music tidak ditemukan. Kirim ulang link YouTube Music.'
          });
          continue;
        }

        // Hapus kedua pesan menu setelah format dipilih
        for (const menuMsg of pending.menuMessages || []) {
          if (menuMsg?.key) {
            try {
              await sock.sendMessage(jid, {
                delete: menuMsg.key
              });
            } catch (error) {
              console.error('[YT MUSIC] Gagal hapus menu:', error.message);
            }
          }
        }

        try {
          await downloadWithYtDlp(
            sock, jid, pending.url, 'audio', null,
            pending.title, pending.quotedMsg, format
          );

          if (isYouTubeMusicFormatButton) {
            await sock.sendMessage(jid, {
              react: { text: '✅', key: msg.key }
            });
          }
        } catch (error) {
          console.error('[YT MUSIC] Download error:', error);

          if (isYouTubeMusicFormatButton) {
            try {
              await sock.sendMessage(jid, {
                react: { text: '❌', key: msg.key }
              });
            } catch {}
          }

          await sock.sendMessage(jid, {
            text: 'Gagal download YouTube Music ' + format.toUpperCase() + ': ' +
              String(error?.message || error).slice(0, 700)
          });
        }

        continue;
      }

      // PILIHAN AUDIO MP3 YOUTUBE
      if (effectiveText.toLowerCase() === '/ytaudio') {
        const pending = pendingYouTube.get(pendingKey);

        if (!pending) {
          await sock.sendMessage(jid, {
            text: 'Kirim link YouTube dulu, lalu pilih Audio MP3.'
          });
          continue;
        }

        try {
          await downloadWithYtDlp(
            sock, jid, pending.url, 'audio', null, pending.title, pending.quotedMsg
          );

          if (isYouTubeAudioButton) {
            await sock.sendMessage(jid, {
              react: { text: '✅', key: msg.key }
            });
          }
        } catch (error) {
          console.error('[YT AUDIO] Download error:', error);

          if (isYouTubeAudioButton) {
            try {
              await sock.sendMessage(jid, {
                react: { text: '❌', key: msg.key }
              });
            } catch {}
          }

          await sock.sendMessage(jid, {
            text: 'Gagal download Audio MP3: ' +
              String(error?.message || error).slice(0, 700)
          });
        }

        continue;
      }

      // PILIHAN DOWNLOAD YOUTUBE
      if (effectiveText.toLowerCase().startsWith('/yt ')) {
        const pending = pendingYouTube.get(pendingKey);

        if (!pending) {
          await sock.sendMessage(jid, {
            text: 'Kirim link YouTube dulu, lalu pilih kualitasnya.'
          });
          continue;
        }

        const requested = Number(effectiveText.slice(4).trim());

        if (!pending.heights.includes(requested)) {
          await sock.sendMessage(jid, {
            text: 'Resolusi tidak tersedia. Pilih salah satu: ' +
              pending.heights.join(', ')
          });
          continue;
        }

        try {
          const newVideoMessage = await downloadWithYtDlp(
            sock, jid, pending.url, 'video', requested, pending.title, pending.quotedMsg
          );

          // Hapus video dan menu sebelumnya setelah download baru berhasil.
          const oldMenuKeys = Array.isArray(pending.menuKey)
            ? pending.menuKey
            : [pending.menuKey];

          for (const oldKey of [pending.videoKey, ...oldMenuKeys]) {
            if (!oldKey) continue;

            try {
              await sock.sendMessage(jid, { delete: oldKey });
            } catch (deleteError) {
              console.log('Pesan YouTube lama tidak dapat dihapus:', deleteError.message);
            }
          }

          {
            // Simpan video terbaru tanpa membuat menu resolusi baru.
            pending.videoKey = newVideoMessage?.key || null;
            pending.currentHeight = requested;
            pending.menuKey = null;
          }

          if (isYouTubeQualityButton) {
            await sock.sendMessage(jid, {
              react: { text: '✅', key: msg.key }
            });
          }
        } catch (error) {
          if (isYouTubeQualityButton) {
            try {
              await sock.sendMessage(jid, {
                react: { text: '❌', key: msg.key }
              });
            } catch {}
          }

          console.error('YouTube download error:', error);

          await sock.sendMessage(jid, {
            text: 'Gagal download YouTube: ' + error.message
          });
        }

        continue;
      }

      // PING
      if (text.toLowerCase() === '/ping') {
        await sock.sendMessage(jid, {
          text: 'Pong! Bot aktif.'
        });
        continue;
      }

      // HELP
      if (text.toLowerCase() === '/help') {
        await sock.sendMessage(jid, {
          text:
            '🤖 *BOT DOWNLOADER*\n\n' +
            '📥 *FITUR BOT*\n\n' +
            '📸 *_Instagram_*\n' +
            '🎵 *_TikTok_*\n' +
            '📘 *_Facebook_*\n' +
            '📌 *_Pinterest_*\n' +
            '▶️ *_YouTube_*\n' +

            '⌨️ *DAFTAR COMMAND*\n\n' +
            '/help\n' +
            '/ping\n'
        });
        continue;
      }


      // DOWNLOAD TIKTOK OTOMATIS
      const tiktokLink = text.match(
        /https?:\/\/(?:www\.|m\.)?tiktok\.com\/[^\s]+|https?:\/\/(?:vt|vm)\.tiktok\.com\/[^\s]+/i
      );

      if (tiktokLink) {
        try {
          await downloadTikTok(sock, jid, tiktokLink[0], msg);
        } catch (error) {
          console.error('TikTok error:', error);

          await sock.sendMessage(jid, {
            text: 'Gagal download TikTok: ' + error.message
          });
        }

        continue;
      }

      // YOUTUBE, FACEBOOK, INSTAGRAM, PINTEREST
      const sharedLink = text.match(/https?:\/\/[^\s]+/i);

      if (sharedLink) {
        const url = sharedLink[0].replace(/[),.!?]+$/, '');

        let hostname;

        try {
          hostname = new URL(url)
            .hostname
            .toLowerCase()
            .replace(/^www\./, '');
        } catch {
          continue;
        }

        const isYouTubeMusic = hostname === 'music.youtube.com';

        const isYouTube =
          hostname === 'youtu.be' ||
          hostname === 'youtube.com' ||
          hostname.endsWith('.youtube.com');

        const isFacebook =
          hostname === 'fb.watch' ||
          hostname === 'facebook.com' ||
          hostname.endsWith('.facebook.com');

        const isInstagram =
          hostname === 'instagram.com' ||
          hostname.endsWith('.instagram.com');

        const isPinterest =
          hostname === 'pin.it' ||
          hostname === 'pinterest.com' ||
          hostname.endsWith('.pinterest.com');

        if (isYouTubeMusic) {
          try {
            await sock.sendMessage(jid, {
              react: { text: '⏳', key: msg.key }
            });
          } catch {}

          try {
            console.log('[YT MUSIC] Menyiapkan pilihan format:', url);
            const info = await inspectYouTube(url);

            pendingYouTubeMusic.set(pendingKey, {
              url,
              title: info.title,
              quotedMsg: msg
            });

            const titleMenuMsg = await sock.sendMessage(jid, {
              text: '🎵 *YOUTUBE MUSIC*\n' +
                '*' + info.title + '*\n\n' +
                'Pilih format audio yang ingin diunduh:',
              contextInfo: {}
            }, { quoted: msg });

            const formatMenuMsg = await sock.sendMessage(jid, {
              interactive: {
                body: 'Pilih format audio:',
                nativeFlow: {
                  buttons: [
                    {
                      type: 'quick_reply',
                      id: 'ytmusic_mp3',
                      text: '🎵 MP3'
                    },
                    {
                      type: 'quick_reply',
                      id: 'ytmusic_m4a',
                      text: '🎧 M4A'
                    },
                    {
                      type: 'quick_reply',
                      id: 'ytmusic_flac',
                      text: '💿 FLAC'
                    },
                    {
                      type: 'quick_reply',
                      id: 'ytmusic_opus',
                      text: '⚡ OPUS'
                    }
                  ]
                }
              }
            }, { quoted: msg });

            pendingYouTubeMusic.set(pendingKey, {
              url,
              title: info.title,
              quotedMsg: msg,
              menuMessages: [titleMenuMsg, formatMenuMsg]
            });

            try {
              await sock.sendMessage(jid, {
                react: { text: '✅', key: msg.key }
              });
            } catch {}

          } catch (error) {
            console.error('[YT MUSIC] Menu error:', error);

            try {
              await sock.sendMessage(jid, {
                react: { text: '❌', key: msg.key }
              });
            } catch {}

            await sock.sendMessage(jid, {
              text: 'Gagal menyiapkan menu YouTube Music: ' +
                String(error?.message || error).slice(0, 700)
            });
          }

          continue;
        }

        if (isYouTube) {
          // YOUTUBE SHORTS: LANGSUNG DOWNLOAD KUALITAS TERBAIK
          if (/youtube\.com\/shorts\//i.test(url)) {
            try {
              await downloadWithYtDlp(
                sock, jid, url, 'video', null, null, msg
              );
            } catch (error) {
              console.error('YouTube Shorts error:', error);

              try {
                await sock.sendMessage(jid, {
                  react: { text: '❌', key: msg.key }
                });
              } catch (reactionError) {
                console.error('Gagal mengirim reaction error:', reactionError);
              }

              await sock.sendMessage(jid, {
                text: 'Gagal download YouTube Shorts: ' +
                  String(error?.message || error).slice(0, 700)
              });
            }

            continue;
          }

          try {
            console.log('[YT] Memeriksa kualitas:', url);
            const info = await inspectYouTube(url);

            const initialHeight = info.heights.includes(360)
              ? 360
              : info.heights.includes(480)
                ? 480
                : info.heights.filter(h => h <= 480).sort((a, b) => b - a)[0]
                  || Math.min(...info.heights);

            const qualityHeights = [...new Set(info.heights)]
              .sort((a, b) => a - b);

            const buttonHeights = qualityHeights.length <= 10
              ? qualityHeights
              : [...qualityHeights.slice(0, 9), qualityHeights.at(-1)];

            const initialMessage = await downloadWithYtDlp(
              sock, jid, url, 'video', initialHeight, info.title, msg
            );

            pendingYouTube.set(pendingKey, {
              url,
              title: info.title,
              heights: info.heights,
              shownHeights: buttonHeights,
              menuKey: null,
              videoKey: initialMessage?.key || null,
              currentHeight: initialHeight,
              quotedMsg: msg
            });

            const qualityRows = [];

            const qualityButtons = buttonHeights.map(height => ({
              type: 'quick_reply',
              id: 'yt_quality_' + height,
              text: height + 'p'
            }));
            qualityButtons.push({
              type: 'quick_reply',
              id: 'yt_audio',
              text: '🎵 Audio MP3'
            });

            const qualityMessage = await sock.sendMessage(jid, {
              interactive: {
                body: 'Pilih kualitas video yang ingin kamu download:',
                footer: 'Kualitas saat ini: ' + initialHeight + 'p',
                nativeFlow: {
                  buttons: qualityButtons
                }
              }
            }, { quoted: initialMessage });

            if (qualityMessage?.key) qualityRows.push(qualityMessage.key);



            const pending = pendingYouTube.get(pendingKey);
            if (pending) pending.menuKey = qualityRows;
          } catch (error) {
            console.error('[YT] Gagal memproses video:', error?.stack || error);

            await sock.sendMessage(jid, {
              text: 'Gagal memproses YouTube: ' +
                String(error?.message || error).slice(0, 700)
            });
          }

          continue;
        }

        if (isFacebook || isInstagram || isPinterest) {
          try {
            await downloadWithYtDlp(
              sock, jid, url, 'video', null, null, msg
            );
          } catch (error) {
            console.error('Social download error:', error);

            await sock.sendMessage(jid, {
              text:
                'Gagal mengunduh link tersebut: ' + error.message +
                '\nCatatan: link harus bisa diakses publik; konten privat atau yang meminta login mungkin tidak bisa diunduh.'
            });
          }
        }
      }
    }
  });
}

startBot().catch(console.error);
