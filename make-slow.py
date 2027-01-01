"""Make the app's slow clips (audio/<id>-slow2.mp3) from a voice's own slow recordings.

  pip install praat-parselmouth numpy; ffmpeg must be installed
  python3 make-slow.py FOLDER     # FOLDER holds <id>-slow.mp3 files

A voice's built-in "slow" is barely slower than normal on phrases, so each clip is lengthened to about
TARGET syllables a second. Praat's overlap-add keeps the pitch and blurs speech less than ffmpeg's atempo
or rubberband. Whole phrases are stretched, not cut into words, so sounds still link as they do in speech.
"""
import json, os, re, subprocess, sys
import numpy as np
import parselmouth

RATE = 24000
TARGET = 3.2            # Korean syllables a second, pauses included
LEAST, MOST = 1.25, 1.8  # always clearly slower, never stretched until it sounds artificial


def stretch(path, text):
    """Return the lengthened clip, and how long its speech was before and after."""
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-ar', str(RATE), '-ac', '1', '-f', 'f32le', '-'],
                         capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.float32).astype(float)
    loud = np.flatnonzero(abs(x) > 0.01)
    start, end = loud[0], loud[-1]
    speech = (end - start) / RATE
    syllables = len(re.findall('[가-힣]', text))
    factor = float(np.clip(syllables / speech / TARGET, LEAST, MOST))
    x = x[max(0, start - RATE // 20):end + RATE // 7]
    y = parselmouth.praat.call(parselmouth.Sound(x, RATE), 'Lengthen (overlap-add)', 75, 500, factor).values[0]
    return y, speech, speech * factor


def main(folder):
    course = json.load(open('data/phase1.json', encoding='utf-8'))
    for card in (c for u in course['units'] for c in u['cards']):
        path = os.path.join(folder, card['id'] + '-slow.mp3')
        if not os.path.exists(path):
            continue
        y, before, after = stretch(path, card['speak'])
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(RATE), '-ac', '1', '-i', '-',
                        '-b:a', '48k', 'audio/' + card['id'] + '-slow2.mp3'],
                       input=np.clip(y, -1, 1).astype(np.float32).tobytes(), check=True)
        print(f"{card['id']}\t{before:.2f}\t{after:.2f}\t{card['speak']}")


main(sys.argv[1])
