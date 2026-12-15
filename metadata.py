import sys, os, json, re, time, urllib.request, urllib.parse
from mutagen import File
from mutagen.mp4 import MP4FreeForm
from mutagen.id3 import (
    ID3, TIT2, TPE1, TALB, TPE2, TCOM, TEXT, TDRC,
    TRCK, TPOS, TCON, TPUB, TSRC, TXXX, USLT, SYLT
)

def first(*values):
    for v in values:
        if v:
            if isinstance(v, list):
                return ', '.join(str(x) for x in v if x)
            return str(v)
    return ''

def request_json(url):
    req = urllib.request.Request(url, headers={
        'User-Agent': 'PersonalWABot/1.0 (personal metadata tagger)',
        'Accept': 'application/json'
    })
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read().decode('utf-8'))


def musicbrainz(title, artist, duration):
    if not title or not artist:
        return {}

    q = 'recording:"{}" AND artist:"{}"'.format(
        title.replace('"', ''),
        artist.replace('"', '')
    )
    params = {
        'query': q,
        'fmt': 'json',
        'limit': 10,
        'inc': (
            'artists+releases+isrcs+genres+tags+'
            'artist-rels+work-rels+recording-rels+release-rels'
        )
    }
    url = 'https://musicbrainz.org/ws/2/recording/?' + urllib.parse.urlencode(params)

    try:
        time.sleep(1.1)
        data = request_json(url)
        recordings = data.get('recordings', [])
        best = None
        best_score = -1

        for rec in recordings:
            name = rec.get('title', '').strip().lower()
            credits = rec.get('artist-credit', [])
            rec_artist = ''.join(
                x.get('name', '') if isinstance(x, dict) else str(x)
                for x in credits
            ).strip().lower()

            score = 0
            if name == title.strip().lower():
                score += 5
            elif title.strip().lower() in name:
                score += 2

            if artist.strip().lower() == rec_artist:
                score += 5
            elif artist.strip().lower() in rec_artist:
                score += 2

            rec_duration = rec.get('length')
            if duration and rec_duration:
                diff = abs(float(duration) * 1000 - float(rec_duration))
                if diff <= 3000:
                    score += 3
                elif diff <= 8000:
                    score += 1
                else:
                    score -= 2

            if score > best_score:
                best, best_score = rec, score

        if not best or best_score < 7:
            return {}

        result = {
            'musicbrainz_recordingid': best.get('id', ''),
            'isrc': first(best.get('isrcs'))
        }

        # Kredit berdasarkan relationships MusicBrainz.
        credit_types = {
            'composer': 'composer',
            'lyricist': 'lyricist',
            'writer': 'lyricist',
            'producer': 'producer',
            'arranger': 'arranger',
            'orchestrator': 'arranger',
            'mixer': 'mixer',
            'engineer': 'engineer'
        }
        credits_found = {key: [] for key in credit_types.values()}

        for rel in best.get('relations', []):
            rel_type = rel.get('type', '').lower()
            target = rel.get('artist') or rel.get('work') or {}
            name = target.get('name') or rel.get('target-credit', '')
            field = credit_types.get(rel_type)
            if field and name and name not in credits_found[field]:
                credits_found[field].append(name)

        for key, values in credits_found.items():
            result[key] = ', '.join(values)

        # Album, tanggal, UPC, label, nomor track dan disc.
        releases = best.get('releases', [])
        releases = sorted(
            releases,
            key=lambda r: (
                not bool(r.get('date')),
                r.get('date', '9999')
            )
        )

        if releases:
            release = releases[0]
            result['album'] = release.get('title', '')
            result['date'] = release.get('date', '')
            result['barcode'] = release.get('barcode', '')

            rg = release.get('release-group', {})
            result['original_date'] = rg.get('first-release-date', '')

            release_credits = release.get('artist-credit', [])
            result['album_artist'] = ''.join(
                x.get('name', '') if isinstance(x, dict) else str(x)
                for x in release_credits
            )

            text_rep = release.get('text-representation', {})
            result['language'] = text_rep.get('language', '')

            labels = release.get('label-info', [])
            if labels:
                result['label'] = first(
                    labels[0].get('label', {}).get('name')
                )

            media = release.get('media', [])
            for medium in media:
                for i, track in enumerate(medium.get('tracks', []), 1):
                    if track.get('recording', {}).get('id') == best.get('id'):
                        result['track_number'] = (
                            track.get('number') or str(i)
                        )
                        result['disc_number'] = medium.get('position', 1)
                        break
                if result.get('track_number'):
                    break

        genres = best.get('genres', [])
        if genres:
            result['genre'] = ', '.join(
                x.get('name', '') for x in genres if x.get('name')
            )

        # Mood hanya diisi jika tag sumber memang menunjukkan mood.
        mood_words = {
            'happy', 'sad', 'romantic', 'energetic', 'calm',
            'relaxing', 'melancholic', 'aggressive', ' uplifting',
            'dark', 'dreamy', 'nostalgic', 'hopeful', 'mellow'
        }
        tags = best.get('tags', [])
        moods = [
            x.get('name', '').strip()
            for x in tags
            if x.get('name', '').strip().lower() in mood_words
        ]
        if moods:
            result['mood'] = ', '.join(moods)

        return result

    except Exception as e:
        print('MusicBrainz lookup dilewati:', str(e)[:180])
        return {}

def read_lyrics(audio_path):
    base, _ = os.path.splitext(audio_path)
    for ext in ('.lrc', '.txt'):
        candidate = base + ext
        if os.path.isfile(candidate):
            with open(candidate, encoding='utf-8-sig') as f:
                return f.read(), candidate.endswith('.lrc')
    return '', False

def parse_lrc(text):
    lines = []
    for line in text.splitlines():
        match = re.match(r'\[(\d{2}):(\d{2})(?:\.(\d{1,3}))?\](.*)', line)
        if not match:
            continue
        minute, second, fraction, lyric = match.groups()
        fraction = (fraction or '0').ljust(3, '0')[:3]
        ms = int(minute) * 60000 + int(second) * 1000 + int(fraction)
        lines.append((lyric.strip(), ms))
    return lines

def set_id3(tags, key, frame):
    if frame is not None:
        tags.delall(key)
        tags.add(frame)

def apply_tags(audio_path, info_path):
    with open(info_path, encoding='utf-8') as f:
        d = json.load(f)

    title = first(d.get('track'), d.get('title'))
    artist = first(d.get('artist'), d.get('artists'), d.get('creator'))
    album = first(d.get('album'))
    album_artist = first(d.get('album_artist'), artist)
    date = first(d.get('release_date'), d.get('upload_date'))
    year = first(d.get('release_year'), date[:4] if date else '')
    duration = d.get('duration')

    extra = musicbrainz(title, artist, duration)
    print('MusicBrainz:', 'cocok' if extra else 'tidak ada kecocokan aman')

    album = first(extra.get('album'), album)
    date = first(extra.get('date'), date)
    year = first(date[:4] if date else '', year)
    genre = first(extra.get('genre'))
    composer = first(d.get('composer'), d.get('composers'))
    lyricist = first(d.get('lyricist'), d.get('writers'))
    producer = first(d.get('producer'), d.get('producers'))
    label = first(extra.get('label'), d.get('label'), d.get('publisher'))
    isrc = first(extra.get('isrc'), d.get('isrc'))
    track = first(extra.get('track_number'), d.get('track_number'))
    disc = first(extra.get('disc_number'), d.get('disc_number'))
    composer = first(extra.get('composer'), composer)
    lyricist = first(extra.get('lyricist'), lyricist)
    producer = first(extra.get('producer'), producer)
    arranger = first(extra.get('arranger'), d.get('arranger'))
    mixer = first(extra.get('mixer'), d.get('mixer'))
    engineer = first(extra.get('engineer'), d.get('engineer'))
    label = first(extra.get('label'), label)
    album_artist = first(extra.get('album_artist'), album_artist)
    original_date = first(extra.get('original_date'), d.get('original_date'))
    barcode = first(extra.get('barcode'), d.get('barcode'), d.get('upc'))
    language = first(extra.get('language'), d.get('language'))
    mood = first(extra.get('mood'), d.get('mood'))

    lyrics, is_lrc = read_lyrics(audio_path)

    audio = File(audio_path)
    if audio is None:
        raise Exception('Format audio tidak dikenali Mutagen.')

    ext = os.path.splitext(audio_path)[1].lower()

    if ext == '.mp3':
        if audio.tags is None:
            audio.add_tags()
        t = audio.tags

        # Bersihkan tag yang dikelola script agar tidak tertinggal.
        for key in [
            'TIT2', 'TPE1', 'TALB', 'TPE2', 'TDRC',
            'TCOM', 'TEXT', 'TCON', 'TPUB', 'TSRC',
            'TRCK', 'TPOS'
        ]:
            t.delall(key)

        managed_txxx = {
            'PRODUCER': producer,
            'RELEASE_DATE': date,
            'MUSICBRAINZ_RECORDINGID': extra.get('musicbrainz_recordingid'),
            'MUSICBRAINZ_RELEASEID': extra.get('musicbrainz_releaseid'),
            'ISRC': isrc
        }
        for frame in list(t.getall('TXXX')):
            key = frame.desc.upper()
            if key in managed_txxx and managed_txxx[key]:
                t.delall('TXXX:' + frame.desc)

        frames = [
            TIT2(encoding=3, text=title),
            TPE1(encoding=3, text=artist),
            TALB(encoding=3, text=album),
            TPE2(encoding=3, text=album_artist),
            TDRC(encoding=3, text=year)
        ]
        for frame in frames:
            if frame.text:
                t.add(frame)

        optional = [
            (TCOM, composer), (TEXT, lyricist),
            (TCON, genre), (TPUB, label), (TSRC, isrc)
        ]
        for cls, value in optional:
            if value:
                t.delall(cls.__name__)
                t.add(cls(encoding=3, text=value))

        if track:
            t.delall('TRCK')
            t.add(TRCK(encoding=3, text=str(track)))
        if disc:
            t.delall('TPOS')
            t.add(TPOS(encoding=3, text=str(disc)))

        if lyrics:
            t.delall('USLT')
            t.delall('SYLT')
            if is_lrc:
                timed = parse_lrc(lyrics)
                if timed:
                    t.add(SYLT(
                        encoding=3, lang='und',
                        format=2, type=1, text=timed
                    ))
            else:
                t.add(USLT(encoding=3, text=lyrics, lang='und'))

        for key, value in [
            ('PRODUCER', producer),
            ('RELEASE_DATE', date),
            ('MUSICBRAINZ_RECORDINGID', extra.get('musicbrainz_recordingid')),
            ('MUSICBRAINZ_RELEASEID', extra.get('musicbrainz_releaseid')),
            ('ARRANGER', arranger), ('MIXER', mixer),
            ('ENGINEER', engineer), ('ORIGINAL_RELEASE_DATE', original_date),
            ('BARCODE', barcode), ('LANGUAGE', language), ('MOOD', mood)
        ]:
            if value:
                t.add(TXXX(encoding=3, desc=key, text=value))

    elif ext == '.m4a':
        if audio.tags is None:
            audio.add_tags()
        t = audio.tags

        mapping = {
            '\xa9nam': title, '\xa9ART': artist,
            '\xa9alb': album, 'aART': album_artist,
            '\xa9day': date or year, '\xa9gen': genre,
            '\xa9wrt': composer,
        }

        for key, value in mapping.items():
            if value:
                if key in t:
                    del t[key]
                t[key] = [value]

        # Lirik lama dipertahankan jika tidak ada sidecar baru.
        if lyrics:
            t.pop('\xa9lyr', None)
            t['\xa9lyr'] = [lyrics]

        freeform = {
            'LYRICIST': lyricist,
            'PRODUCER': producer,
            'ISRC': isrc,
            'LABEL': label,
            'MUSICBRAINZ_RECORDINGID': extra.get('musicbrainz_recordingid'),
            'MUSICBRAINZ_RELEASEID': extra.get('musicbrainz_releaseid'),
            'ARRANGER': arranger, 'MIXER': mixer,
            'ENGINEER': engineer, 'ORIGINAL_RELEASE_DATE': original_date,
            'BARCODE': barcode, 'LANGUAGE': language, 'MOOD': mood
        }

        for key, value in freeform.items():
            tag = '----:com.apple.iTunes:' + key
            if value:
                if tag in t:
                    del t[tag]
                t[tag] = [MP4FreeForm(
                    value.encode('utf-8'),
                    dataformat=MP4FreeForm.FORMAT_TEXT
                )]

        for key, value in [('trkn', track), ('disk', disc)]:
            if value:
                if key in t:
                    del t[key]
                t[key] = [(int(value), 0)]

    elif ext in ('.flac', '.opus'):
        t = audio
        mapping = {
            'title': title, 'artist': artist, 'album': album,
            'albumartist': album_artist, 'date': date or year,
            'genre': genre, 'composer': composer,
            'lyricist': lyricist, 'producer': producer,
            'label': label, 'isrc': isrc,
            'musicbrainz_recordingid': extra.get('musicbrainz_recordingid'),
            'musicbrainz_releaseid': extra.get('musicbrainz_releaseid'),
            'arranger': arranger, 'mixer': mixer,
            'engineer': engineer, 'originaldate': original_date,
            'barcode': barcode, 'language': language, 'mood': mood
        }

        for key, value in mapping.items():
            if value:
                if key in t:
                    del t[key]
                t[key] = value

        for key, value in [
            ('tracknumber', track), ('discnumber', disc)
        ]:
            if value:
                if key in t:
                    del t[key]
                t[key] = str(value)

        # Lirik lama dipertahankan jika tidak ada sidecar baru.
        if lyrics:
            if 'lyrics' in t:
                del t['lyrics']
            t['lyrics'] = lyrics

    else:
        raise Exception('Format belum didukung: ' + ext)

    audio.save()
    print('OK:', ext, '|', title, '|', artist)
    print('Lyrics sidecar:', 'ditemukan' if lyrics else 'tidak ada')

if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit('Usage: metadata.py AUDIO_FILE INFO_JSON')
    apply_tags(sys.argv[1], sys.argv[2])
