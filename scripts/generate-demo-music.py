"""
Generates the demo soundtrack: an ORIGINAL, procedurally synthesised music-box
waltz written for this portfolio project (no samples, no third-party melody).

It exists only so the vinyl player can be demonstrated legally. Replace it with
the couple's licensed track by editing `music` in src/config/wedding.config.ts.

Usage: python3 scripts/generate-demo-music.py  (requires numpy + ffmpeg)
"""
import subprocess, wave, os
import numpy as np

SR = 44100
BPM = 132          # quarter notes; waltz in 3/4
BEAT = 60 / BPM

def hz(n):  # MIDI note -> frequency
    return 440.0 * 2 ** ((n - 69) / 12)

def tine(freq, dur, vel=1.0):
    t = np.arange(int(SR * dur)) / SR
    env = np.exp(-t * 3.2) * (1 - np.exp(-t * 400))
    tone = (np.sin(2*np.pi*freq*t) + 0.35*np.sin(2*np.pi*freq*2.0*t)*np.exp(-t*6)
            + 0.12*np.sin(2*np.pi*freq*3.01*t)*np.exp(-t*9) + 0.05*np.sin(2*np.pi*freq*5.2*t)*np.exp(-t*14))
    return tone * env * vel

# Original progression in F major: F – Dm – Bb – C, F – Am – Gm – C, Bb – C – Am – Dm, Gm – C – F – F
chords = [[53,57,60],[50,53,57],[46,50,53],[48,52,55],
          [53,57,60],[45,48,52],[43,46,50],[48,52,55],
          [46,50,53],[48,52,55],[45,48,52],[50,53,57],
          [43,46,50],[48,52,55],[53,57,60],[53,57,60]]
# Original melody, 3 beats per bar (MIDI, None = rest, tuples = (note, beats))
melody = [
  [(72,2),(74,1)], [(77,2),(76,1)], [(74,1),(72,1),(70,1)], [(72,3)],
  [(69,2),(72,1)], [(76,2),(74,1)], [(72,1),(70,1),(69,1)], [(67,3)],
  [(70,2),(72,1)], [(74,2),(76,1)], [(77,1),(76,1),(74,1)], [(74,2),(72,1)],
  [(70,1),(69,1),(67,1)], [(72,2),(70,1)], [(69,3)], [(65,3)],
]

bars = len(chords)
total = int(SR * BEAT * 3 * bars * 2 + SR * 3)
out = np.zeros(total)

def place(sig, start):
    s = int(start * SR); e = min(total, s + len(sig))
    out[s:e] += sig[:e-s]

for rep in range(2):
    base = rep * bars * 3 * BEAT
    for b in range(bars):
        t0 = base + b * 3 * BEAT
        root, *upper = chords[b]
        place(tine(hz(root - 12), 2.4, 0.38), t0)
        for beat in (1, 2):
            for n in upper:
                place(tine(hz(n), 1.2, 0.16), t0 + beat * BEAT)
        pos = t0
        for note, beats in melody[b]:
            vel = 0.55 if rep == 0 else 0.6
            place(tine(hz(note + (12 if rep == 1 and b >= 8 else 0)), 2.0, vel), pos)
            pos += beats * BEAT

# Simple room reverb: convolve with decaying noise
rng = np.random.default_rng(7)
ir_len = int(SR * 1.6)
ir = rng.standard_normal(ir_len) * np.exp(-np.arange(ir_len) / SR * 3.5) * 0.02
ir[0] = 1.0
wet = np.convolve(out, ir)[:total]
mix = wet / np.max(np.abs(wet)) * 0.8
# fade in/out
f = int(SR * 0.05); mix[:f] *= np.linspace(0, 1, f)
f = int(SR * 2.5); mix[-f:] *= np.linspace(1, 0, f)

here = os.path.dirname(os.path.abspath(__file__))
wav_path = os.path.join(here, '..', 'assets-source', 'music', 'demo-music-box-waltz.wav')
with wave.open(wav_path, 'w') as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
    w.writeframes((mix * 32767).astype(np.int16).tobytes())
mp3_path = os.path.join(here, '..', 'public', 'media', 'music', 'demo-music-box-waltz.mp3')
os.makedirs(os.path.dirname(mp3_path), exist_ok=True)
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', wav_path, '-c:a', 'libmp3lame', '-b:a', '96k', mp3_path], check=True)
print('wrote', mp3_path, round(len(mix)/SR, 1), 's')
