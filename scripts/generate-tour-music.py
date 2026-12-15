"""Original light electronic track for the MC-Ops full tour.

No samples or third-party recordings: pad, plucks, bass, kick, hat and bells are
synthesized from sine/noise primitives. 108 BPM, A-minor / C-major colour.
"""
import math
import sys
import wave

import numpy as np

SR = 48000
DURATION = 40.8
BPM = 108.0
BEAT = 60.0 / BPM
BAR = 4 * BEAT
N = int(SR * DURATION)
L = np.zeros(N, dtype=np.float64)
R = np.zeros(N, dtype=np.float64)


def midi(n):
    return 440.0 * (2.0 ** ((n - 69) / 12.0))


def add(sig, start, gain=1.0, pan=0.0):
    i = int(start * SR)
    if i >= N:
        return
    j = min(N, i + len(sig))
    s = sig[: j - i] * gain
    if pan == 0.0:
        L[i:j] += s
        R[i:j] += s
    else:
        a = math.sqrt((1.0 - pan) * 0.5)
        b = math.sqrt((1.0 + pan) * 0.5)
        L[i:j] += s * a * 1.414
        R[i:j] += s * b * 1.414


def env_ad(n, attack, decay, curve=6.0):
    t = np.arange(n) / SR
    return np.minimum(t / max(attack, 1e-5), 1.0) * np.exp(-t * curve / max(decay, 1e-4))


# Chords: Am7, Fmaj7, Cmaj7, G6. Each chord lasts two bars.
CHORDS = [
    {"root": 45, "notes": [57, 60, 64, 67]},
    {"root": 41, "notes": [53, 57, 60, 64]},
    {"root": 36, "notes": [48, 55, 59, 64]},
    {"root": 43, "notes": [55, 59, 62, 64]},
]

# Warm detuned pad.
for ci, chord in enumerate(CHORDS):
    chord_len = 2 * BAR
    t = np.arange(int((chord_len + 0.8) * SR)) / SR
    env = np.minimum(t / 0.55, 1.0) * np.minimum((chord_len + 0.8 - t) / 0.8, 1.0)
    env = np.maximum(env, 0.0) ** 1.4
    for k, note in enumerate(chord["notes"]):
        f = midi(note)
        vibrato = 1.0 + 0.0025 * np.sin(2 * math.pi * (0.18 + 0.03 * k) * t + k)
        left = np.sin(2 * math.pi * f * 0.998 * t * vibrato) + 0.22 * np.sin(2 * math.pi * f * 2.0 * t)
        right = np.sin(2 * math.pi * f * 1.003 * t * vibrato) + 0.22 * np.sin(2 * math.pi * f * 2.0 * t)
        start = ci * chord_len
        i = int(start * SR)
        j = min(N, i + len(t))
        L[i:j] += left[: j - i] * env[: j - i] * 0.028
        R[i:j] += right[: j - i] * env[: j - i] * 0.028
    # A soft high shimmer layer.
    shimmer = np.sin(2 * math.pi * midi(chord["notes"][3] + 12) * t) * env * 0.008
    add(shimmer, ci * chord_len, 1.0, 0.0)


def pluck(freq, length=0.34):
    t = np.arange(int(length * SR)) / SR
    attack = np.minimum(t / 0.006, 1.0)
    decay = np.exp(-t * 9.5)
    body = (
        np.sin(2 * math.pi * freq * t)
        + 0.36 * np.sin(2 * math.pi * freq * 2.0 * t) * np.exp(-t * 4.0)
        + 0.14 * np.sin(2 * math.pi * freq * 3.0 * t) * np.exp(-t * 7.0)
    )
    return attack * decay * body


def bell(freq, length=1.2):
    t = np.arange(int(length * SR)) / SR
    return (
        np.sin(2 * math.pi * freq * t)
        + 0.45 * np.sin(2 * math.pi * freq * 2.01 * t) * np.exp(-t * 3.0)
        + 0.2 * np.sin(2 * math.pi * freq * 3.0 * t) * np.exp(-t * 5.0)
    ) * np.minimum(t / 0.015, 1.0) * np.exp(-t * 2.6)


# Bright 16th-note pluck arpeggio with a 2-bar pattern.
pattern = [0, 1, 2, 3, 2, 1, 2, 3, 1, 2, 3, 4, 3, 2, 1, 2]
total_steps = int(DURATION / (BEAT / 4)) + 1
for step in range(total_steps):
    t = step * BEAT / 4.0
    bar = int(t / BAR)
    chord = CHORDS[(bar // 2) % 4]
    idx = pattern[step % len(pattern)]
    if idx == 4:
        note = chord["notes"][3] + 12
    else:
        note = chord["notes"][idx]
    if bar < 2:
        gain = 0.105 if step % 4 == 0 else 0.065
    elif bar >= 16:
        gain = 0.04
    else:
        gain = 0.135 if step % 4 == 0 else (0.095 if step % 2 == 0 else 0.075)
    pan = 0.38 if step % 2 else -0.38
    add(pluck(midi(note)), t, gain, pan)

# Bass follows the chord root with a light syncopated bounce.
for step in range(total_steps // 2):
    t = step * BEAT / 2.0
    bar = int(t / BAR)
    if bar < 2 or bar >= 17:
        continue
    chord = CHORDS[(bar // 2) % 4]
    if step % 4 in (0, 2, 3):
        note = chord["root"] + (7 if step % 4 == 3 else 0)
        length = 0.3 if step % 4 == 0 else 0.18
        tt = np.arange(int(length * SR)) / SR
        sig = np.sin(2 * math.pi * midi(note) * tt) + 0.13 * np.sin(4 * math.pi * midi(note) * tt)
        add(sig * env_ad(len(sig), 0.006, length, 5.0), t, 0.17 if step % 4 == 0 else 0.11, 0.0)

# Soft four-on-the-floor kick, rim clicks, and airy hats.
for b in range(int(DURATION / BEAT) + 1):
    t = b * BEAT
    bar = int(t / BAR)
    if bar < 2 or bar >= 17:
        continue
    tt = np.arange(int(0.24 * SR)) / SR
    sweep = 52.0 + 100.0 * np.exp(-tt * 22.0)
    phase = 2 * math.pi * np.cumsum(sweep) / SR
    kick = np.sin(phase) * np.exp(-tt * 15.0) * np.minimum(tt / 0.002, 1.0)
    add(kick, t, 0.26 if b % 4 == 0 else 0.19, 0.0)
    if b % 4 in (1, 3):
        # soft rim / clap on beats 2 and 4
        rng = np.random.default_rng(1000 + b)
        n = int(0.12 * SR)
        noise = rng.standard_normal(n)
        noise = np.concatenate([[0.0], np.diff(noise)])  # brighten
        rim = noise * np.exp(-np.arange(n) / SR * 42.0) + 0.35 * np.sin(2 * math.pi * 185 * np.arange(n) / SR) * np.exp(-np.arange(n) / SR * 30)
        add(rim, t, 0.055, 0.0)
    # offbeat hats
    th = t + BEAT / 2
    rng = np.random.default_rng(5000 + b)
    nh = int(0.055 * SR)
    hat = np.concatenate([[0.0], np.diff(rng.standard_normal(nh))])
    hat *= np.exp(-np.arange(nh) / SR * 75.0)
    add(hat, th, 0.045, 0.25 if b % 2 else -0.25)

# Sparkling bell motif every two bars.
bell_notes = [76, 79, 72, 74, 76, 81, 76, 79, 72, 79]
for i, t in enumerate(np.arange(2 * BAR, DURATION - 1.0, 2 * BAR)):
    add(bell(midi(bell_notes[i % len(bell_notes)])), float(t), 0.045 if i % 2 else 0.06, 0.3 if i % 2 else -0.3)

# Gentle sidechain pulse on the whole mix after the intro.
mix_t = np.arange(N) / SR
duck = np.ones(N)
for b in range(int(DURATION / BEAT) + 1):
    t0 = b * BEAT
    if t0 < 2 * BAR or t0 > 17 * BAR:
        continue
    i = int(t0 * SR)
    j = min(N, i + int(0.26 * SR))
    tt = np.arange(j - i) / SR
    duck[i:j] = np.minimum(duck[i:j], 0.84 + 0.16 * (1 - np.exp(-tt * 12.0)))
L *= duck
R *= duck

# Master fades and normalization.
fade_in = int(0.8 * SR)
fade_out = int(3.2 * SR)
L[:fade_in] *= np.linspace(0, 1, fade_in)
R[:fade_in] *= np.linspace(0, 1, fade_in)
L[-fade_out:] *= np.linspace(1, 0, fade_out) ** 2
R[-fade_out:] *= np.linspace(1, 0, fade_out) ** 2
peak = max(np.max(np.abs(L)), np.max(np.abs(R)), 1e-9)
L = L / peak * 0.86
R = R / peak * 0.86
stereo = np.stack([L, R], axis=1)
pcm = (np.clip(stereo, -1, 1) * 32767.0).astype("<i2")

out = sys.argv[1] if len(sys.argv) > 1 else "docs/promo/tour-music.wav"
with wave.open(out, "wb") as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes(pcm.tobytes())
print(f"wrote {out} ({DURATION:.1f}s, {BPM:.0f} BPM, stereo, original synthesis)")
