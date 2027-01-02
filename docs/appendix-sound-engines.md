# Appendix: How VirtSyn makes sound

VirtSyn has three kinds of synth: **analog**, **FM** and **sample**. This appendix explains how each one produces its sound, the code that renders it, how the effects work, and how the same design runs in a browser and on macOS.

Code excerpts are copied from commit `a3939d1`. Most are from the browser version, because the macOS kernel is a close port of it. Section 8 covers what differs.

**Contents**

1. [The whole path, from key to speaker](#1-the-whole-path-from-key-to-speaker)
2. [Parts shared by all three synths](#2-parts-shared-by-all-three-synths)
3. [The analog synth](#3-the-analog-synth)
4. [The FM synth](#4-the-fm-synth)
5. [The sample synth](#5-the-sample-synth)
6. [The effects section](#6-the-effects-section)
7. [How it works in a browser](#7-how-it-works-in-a-browser)
8. [How it works on macOS](#8-how-it-works-on-macos)
9. [Browser and macOS side by side](#9-browser-and-macos-side-by-side)
10. [Limits and quirks](#10-limits-and-quirks)

## 1. The whole path, from key to speaker

Digital audio is a stream of numbers, typically 48,000 per second for each ear. The synth's whole job is to calculate the next small batch of those numbers before the speaker needs them. VirtSyn works in batches, called blocks, of up to 128 samples. At 48 kHz a full block lasts 2.67 ms.

```mermaid
flowchart TB
    K["Key pressed"] --> V["Voice (up to 24 at once)"]
    V --> A["Analog layer"]
    V --> F["FM layer"]
    V --> S["Sample layer"]
    A --> M["Volume envelope and pan, per layer"]
    F --> M
    S --> M
    M --> P["Part mix"]
    P --> FX["Chorus, then delay, then reverb"]
    FX --> L["Part level and balance"]
    L --> T["Sum of all parts, master, soft clip"]
    T --> O["Left and right out"]
```

| Term | Meaning | Limit |
|---|---|---|
| Layer | One analog, FM or sample synth with its own settings | 8 per patch |
| Patch | A stack of layers plus one set of effects | 1 per part |
| Part | A patch with a level, pan and keyboard range | 4 per performance |
| Voice | One sounding note, with its own copy of every layer's state | 24, shared by all parts |

A patch can mix types freely: an FM attack over an analog pad, for example. When all 24 voices are busy, a new note takes over the oldest released voice, or the oldest voice if none has been released ([processor.ts:868](../src/engine/processor.ts#L868)).

The main loop runs every sounding voice, then the effects, for each part ([processor.ts:923-938](../src/engine/processor.ts#L923)):

```ts
let sounding = false
for (const v of this.voices) {
  if (!v.active || v.part !== ps) continue
  v.glide(n, part.patch.play)
  let alive = false
  for (const lv of v.layers) {
    if (lv.p.enabled && lv.render(bL, bR, n)) alive = true
  }
  if (alive) sounding = true
  else v.active = false
}

const fx = part.patch.fx
ps.chorus.process(bL, bR, n, fx.chorus)
ps.delay.process(bL, bR, n, fx.delay)
ps.reverb.process(bL, bR, n, fx.reverb)
```

## 2. Parts shared by all three synths

Each synth fills two temporary buffers, `tL` and `tR`, with raw sound. Shared code then shapes it.

### Pitch

MIDI note numbers become frequencies with `440 × 2^((note − 69) / 12)`. The note is adjusted first for pitch bend, transpose, fine tuning and vibrato ([processor.ts:171](../src/engine/processor.ts#L171)). Pitch is worked out once per block.

### Envelopes

An envelope is a control signal that rises and falls over the life of a note. VirtSyn uses the standard four stages: attack, decay, sustain and release ([processor.ts:64-85](../src/engine/processor.ts#L64)).

```ts
next(): number {
  switch (this.stage) {
    case 1:
      this.v += this.aInc
      if (this.v >= 1) {
        this.v = 1
        this.stage = 2
      }
      break
    case 2:
      this.v = this.s + (this.v - this.s) * this.dCoef
      break
    case 3:
      this.v *= this.rCoef
      if (this.v < 0.0005) {
        this.v = 0
        this.stage = 0
      }
      break
  }
  return this.v
}
```

- **Attack** is a straight line up to full level.
- **Decay** is a curve that closes 99% of the gap to the sustain level in the set time.
- **Release** is a curve that falls to 0.1% in the set time. The voice is freed just after that, at 0.05%.

### LFO

Each layer has one slow sine wave that can move pitch (vibrato), filter cutoff and pan. It also updates once per block. The analog and sample synths use the filter amount. The FM synth has no filter, so it ignores it.

### Volume and pan

The last step for every layer multiplies the raw sound by the envelope, level, velocity and pan ([processor.ts:177-200](../src/engine/processor.ts#L177)):

```ts
protected mix(oL: Float32Array, oR: Float32Array, n: number, lfo: number): boolean {
  const p = this.p
  const env = this.env
  env.set(p.amp)
  const a = (clamp(p.pan + lfo * p.lfo.pan, -1, 1) + 1) * QPI
  const g = p.level * p.level * (1 - p.velSens + p.velSens * this.vel)
  const targetL = Math.cos(a) * g
  const targetR = Math.sin(a) * g
  if (this.fresh) {
    this.gL = targetL
    this.gR = targetR
    this.fresh = false
  }
  const dL = (targetL - this.gL) / n
  const dR = (targetR - this.gR) / n
  for (let i = 0; i < n; i++) {
    const e = env.next()
    this.gL += dL
    this.gR += dR
    oL[i] += tL[i] * e * this.gL
    oR[i] += tR[i] * e * this.gR
  }
  return env.stage !== 0
}
```

- Level is squared, which makes a slider feel more even to the ear.
- The cosine and sine pair is an equal-power pan, so a sound keeps the same loudness as it moves across.
- `dL` and `dR` spread a gain change over the whole block, which avoids clicks when you move a slider.
- The function returns `false` once the envelope has finished, which is how a voice knows it can be reused.

## 3. The analog synth

**The idea:** start with a bright, harmonically rich wave and carve sound away with a filter. This is subtractive synthesis, the method used by classic analog synths.

```mermaid
flowchart LR
    N["Note pitch"] --> U["1 to 7 detuned<br/>oscillators"]
    N --> B["Sub oscillator<br/>(one octave down)"]
    Z["Noise"] --> SUM["Mix"]
    U --> SUM
    B --> SUM
    SUM --> FIL["Filter: low-pass,<br/>band-pass or high-pass"]
    FE["Filter envelope"] --> FIL
    LF["LFO"] --> FIL
    KT["Key tracking"] --> FIL
    FIL --> AMP["Volume envelope<br/>and pan"]
```

### Step 1: oscillators

Each oscillator keeps a phase `t` that runs from 0 to 1 once per cycle. The wave shape is a formula on `t` ([processor.ts:238-262](../src/engine/processor.ts#L238)):

```ts
for (let u = 0; u < U; u++) {
  // d runs -1..1 across the unison set: flat voices sit left, sharp voices right.
  const d = U === 1 ? 0 : -1 + (2 * u) / (U - 1)
  const dt = Math.min((f0 * Math.pow(2, (d * p.detune) / 1200)) / SR, 0.45)
  const a = (d * p.spread + 1) * QPI
  const gl = Math.cos(a) * norm
  const gr = Math.sin(a) * norm
  let t = this.ph[u]
  for (let i = 0; i < n; i++) {
    let x: number
    if (wave === 0) x = 2 * t - 1 - blep(t, dt)
    else if (wave === 1) {
      let t2 = t + 1 - pw
      if (t2 >= 1) t2 -= 1
      // Subtract the pulse's DC offset (2·pw − 1) so narrow pulses stay centred.
      x = (t < pw ? 1 : -1) + blep(t, dt) - blep(t2, dt) - (2 * pw - 1)
    } else if (wave === 2) x = 1 - 4 * Math.abs(t - 0.5)
    else x = Math.sin(TAU * t)
    tL[i] += x * gl
    tR[i] += x * gr
    t += dt
    if (t >= 1) t -= 1
  }
  this.ph[u] = t
}
```

| Wave | Formula | Character |
|---|---|---|
| Saw | `2t − 1` | Bright and full: every harmonic |
| Pulse | `+1` for the first part of the cycle, then `−1` | Hollow at 50% width, thinner when narrow |
| Triangle | `1 − 4·abs(t − 0.5)` | Soft |
| Sine | `sin(2πt)` | Pure: one harmonic |

**Unison** runs up to seven copies, detuned evenly either side of the note. Flat copies go to the left and sharp ones to the right. All but the first start at a random phase. That gives the wide "supersaw" sound. Dividing by `√U` keeps the loudness steady as copies are added.

### Step 2: removing digital harshness

A saw or pulse jumps instantly from high to low. In digital audio, a sudden jump creates false tones called aliasing. The `blep` function rounds off the one sample on each side of the jump ([processor.ts:122-132](../src/engine/processor.ts#L122)):

```ts
function blep(t: number, dt: number): number {
  if (t < dt) {
    t /= dt
    return t + t - t * t - 1
  }
  if (t > 1 - dt) {
    t = (t - 1) / dt
    return t * t + t + t + 1
  }
  return 0
}
```

The technique is known as PolyBLEP. It costs very little and removes much of the aliasing, though not all of it. The triangle has corners but no jumps, so it is left uncorrected.

### Step 3: sub and noise

The sub oscillator is a square wave one octave below the note. Noise is a random number per sample. Both are added equally to left and right.

### Step 4: the filter

The mix goes through a resonant filter. The cutoff frequency moves with the filter envelope, LFO and key tracking ([processor.ts:287-301](../src/engine/processor.ts#L287)):

```ts
// Filter, with cutoff recomputed at control rate (every 16 samples).
const fenv = this.fenv
fenv.set(p.fenv)
const offset = (p.keyTrack * (this.note - 60)) / 12 + lfo * p.lfo.filter * 4
const type = p.filterType
let fe = fenv.v
for (let i = 0; i < n; i++) {
  if ((i & 15) === 0) {
    this.fL.set(p.cutoff * Math.pow(2, p.envAmt * 7 * fe + offset), p.res)
    this.fR.copy(this.fL)
  }
  fe = fenv.next()
  tL[i] = this.fL.tick(tL[i], type)
  tR[i] = this.fR.tick(tR[i], type)
}
```

- The envelope can sweep the cutoff by up to ±7 octaves, and the LFO by up to ±4.
- Key tracking opens the filter for higher notes, so they don't sound dull.
- The cutoff is updated every 16 samples rather than every sample, because calculating it needs a `tan` and a `pow`.

The filter is a state-variable design that produces low-pass, band-pass and high-pass from the same two stored values ([processor.ts:111-118](../src/engine/processor.ts#L111)). It was chosen because it stays stable when the cutoff moves quickly:

```ts
tick(x: number, type: number): number {
  const v3 = x - this.ic2
  const v1 = this.a1 * this.ic1 + this.a2 * v3
  const v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3
  this.ic1 = 2 * v1 - this.ic1
  this.ic2 = 2 * v2 - this.ic2
  return type === 0 ? v2 : type === 1 ? v1 : x - this.k * v1 - v2
}
```

## 4. The FM synth

**The idea:** use one sine wave to wobble the phase of another, so fast that you hear a new tone colour instead of vibrato. The analog synth starts rich and takes away. FM starts with pure sines and builds harmonics up. It excels at bells, electric pianos and metallic sounds.

The method used here is strictly *phase modulation*, the same approach as the Yamaha DX7.

### Operators

An operator is a sine wave with its own frequency ratio, level and envelope. Each FM layer has six.

- A **carrier** is an operator you hear.
- A **modulator** is one you don't hear directly. It changes the tone of the operator it feeds.

The **algorithm** is the wiring between them. VirtSyn has 16, stored as a table ([types.ts:176](../src/engine/types.ts#L176)). This is algorithm 4, the default for a new FM layer:

```mermaid
flowchart TB
    O2["Operator 2<br/>modulator"] --> O1["Operator 1<br/>carrier"]
    O4["Operator 4<br/>modulator"] --> O3["Operator 3<br/>carrier"]
    O6["Operator 6<br/>modulator"] --> O5["Operator 5<br/>carrier"]
    O6 -. "feedback to itself" .-> O6
    O1 --> MIX["Sum of carriers"]
    O3 --> MIX
    O5 --> MIX
```

### The rendering loop

This inner loop is the whole FM engine ([processor.ts:368-403](../src/engine/processor.ts#L368)):

```ts
for (let i = 0; i < n; i++) {
  for (let k = 0; k < FM_OPS; k++) ea[k] = envs[k].next() * lvl[k]
  let l = 0
  let r = 0
  for (let s = 0; s < stacks; s++) {
    const b = s * FM_OPS
    for (let k = FM_OPS - 1; k >= 0; k--) {
      let m = 0
      const mk = mods[k]
      for (let j = 0; j < mk.length; j++) m += out[mk[j]]
      m *= FM_INDEX
      if (k === fbOp) m += fb * (fb1[s] + fb2[s])
      const o = Math.sin(TAU * ph[b + k] + m) * ea[k]
      out[k] = o
      if (k === fbOp) {
        fb2[s] = fb1[s]
        fb1[s] = o
      }
      let t = ph[b + k] + inc[b + k]
      if (t >= 1) t -= 1
      ph[b + k] = t
    }
    let c = 0
    for (let j = 0; j < carriers.length; j++) c += out[carriers[j]]
    c *= cg
    if (s === 0) {
      l += c * g0L
      r += c * g0R
    } else {
      l += c * g0R
      r += c * g0L
    }
  }
  tL[i] = l
  tR[i] = r
}
```

Reading it from the top, for each sample:

1. Advance all six envelopes and multiply each by its operator's level (squared).
2. Work from operator 6 down to operator 1. Modulators always have higher numbers than what they feed, so their output is ready in time.
3. Add up the modulators feeding this operator, `m`, and scale them by `FM_INDEX`, which is 10 radians.
4. Calculate `sin(2π × phase + m)`. This single line is where the FM happens.
5. Add up the carriers to get the output.

### What the controls do to the sound

| Control | Effect |
|---|---|
| Modulator **level** | Brightness: more level adds more harmonics |
| **Ratio** | Which harmonics appear. Whole numbers sound musical; fractions sound like bells or metal |
| Modulator **envelope** | How brightness changes over time. A fast decay gives a struck attack |
| **Feedback** | One operator modulates itself, moving from a sine towards a saw and then noise |
| **Detune** | Runs two complete six-operator stacks, one slightly flat and one slightly sharp, spread left and right |

Feedback uses the sum of the operator's last two outputs (`fb1 + fb2`), which smooths it and keeps it from oscillating harshly. With detune at zero only one stack runs, which halves the work.

## 5. The sample synth

**The idea:** play back a recording, faster for higher notes and slower for lower ones.

```mermaid
flowchart LR
    SRC["Recording<br/>in memory"] --> RD["Read position,<br/>moves at a rate<br/>set by the note"]
    RD --> INT["Blend the two<br/>nearest samples"]
    INT --> LOOP{"Reached<br/>the end?"}
    LOOP -- "looping" --> RD
    LOOP -- "not looping" --> STOP["Note ends"]
    INT --> W["Stereo width"] --> LP["Low-pass filter"] --> AMP["Volume envelope<br/>and pan"]
```

### Playback speed

Each sample has a root note: the key at which it plays at its original speed ([processor.ts:430](../src/engine/processor.ts#L430)):

```ts
const rate = (Math.pow(2, (this.pitch(lfo) - smp.root) / 12) * smp.sr) / SR
```

One octave up gives a rate of 2, so it plays twice as fast and half as long. The `smp.sr / SR` part corrects for recordings made at a different sample rate from the output.

### The rendering loop

[processor.ts:448-477](../src/engine/processor.ts#L448):

```ts
for (let i = 0; i < n; i++) {
  if (pos >= end) {
    if (looping) pos = ls + ((pos - ls) % (le - ls))
    else {
      tL.fill(0, i, n)
      tR.fill(0, i, n)
      done = true
      break
    }
  }
  const i0 = pos | 0
  let i1 = i0 + 1
  if (looping && i1 >= le) i1 = ls
  const fr = pos - i0
  let l = L[i0] + (L[i1] - L[i0]) * fr
  let r = R[i0] + (R[i1] - R[i0]) * fr
  if (width !== 1) {
    const m = (l + r) * 0.5
    const s = (l - r) * 0.5 * width
    l = m + s
    r = m - s
  }
  if (useFilter) {
    l = this.fL.tick(l, 0)
    r = this.fR.tick(r, 0)
  }
  tL[i] = l
  tR[i] = r
  pos += rate
}
```

- **Interpolation.** The read position usually falls between two stored samples, so the code blends the two in proportion (`fr`).
- **Looping.** At the loop end the position wraps to the loop start. The last sample blends with the first one of the loop, so the join is continuous if the audio itself matches there.
- **Stereo width.** The sound is split into middle and side. Scaling the side goes from mono (0) through as recorded (1) to extra wide (2).
- **Filter.** The same filter as the analog synth, low-pass only, and skipped completely when the cutoff is 19 kHz or above.

### Where samples come from

- **Built in.** Five sounds are calculated when the app starts, so VirtSyn ships no audio files ([samples.ts:170](../src/engine/samples.ts#L170)).

| Sound | How it is made |
|---|---|
| Choir Pad, Glass Pad | Many sine waves placed so the buffer loops seamlessly |
| Digital Bell | 11 decaying sines at bell-like ratios |
| Plucked String | Karplus-Strong: a short burst of noise, recirculated and averaged until it becomes a string tone |
| 8-Bit Wave | One wave cycle rounded to coarse steps |

- **Imported files**, decoded by the browser or by macOS.
- **Microphone recordings.** These are trimmed and levelled, and the pitch is detected to set the root note so the result plays in tune ([recording.ts:72](../src/engine/recording.ts#L72)).

## 6. The effects section

Each part has its own chorus, delay and reverb, always in that order. They process the mixed sound of the whole part, not each note, so adding notes doesn't add effects cost.

```mermaid
flowchart LR
    IN["Part mix"] --> CH
    subgraph CH["1. Chorus"]
        direction TB
        C1["Short delay, about 14 ms,<br/>slowly moving"] --> C2["Mix with original"]
    end
    CH --> DL
    subgraph DL["2. Delay"]
        direction TB
        D1["Echo line,<br/>up to 2 seconds"] --> D2["Darken"]
        D2 -- "feedback" --> D1
    end
    DL --> RV
    subgraph RV["3. Reverb"]
        direction TB
        R1["8 comb filters per side"] --> R2["4 all-pass filters<br/>per side"]
    end
    RV --> OUT["Part level<br/>and balance"]
```

All three are built from the same thing: a **delay line**, which is a circular buffer that you write to now and read from later.

Any effect whose mix is zero returns immediately and costs nothing.

### Chorus: one player sounds like several

A copy of the sound is delayed by about 14 ms, and that delay drifts by up to ±6 ms. The drift bends the copy's pitch slightly, like a second player who is never perfectly in step ([processor.ts:548-567](../src/engine/processor.ts#L548)):

```ts
for (let i = 0; i < n; i++) {
  bL[this.w] = L[i]
  bR[this.w] = R[i]
  // Quadrature LFOs: left and right delay times move 90° apart.
  const dl = base + depth * Math.sin(this.ph)
  const dr = base + depth * Math.cos(this.ph)
  let rp = this.w - dl + 8192
  let i0 = rp | 0
  let fr = rp - i0
  const wl = bL[i0 & 8191] * (1 - fr) + bL[(i0 + 1) & 8191] * fr
  rp = this.w - dr + 8192
  i0 = rp | 0
  fr = rp - i0
  const wr = bR[i0 & 8191] * (1 - fr) + bR[(i0 + 1) & 8191] * fr
  L[i] = L[i] * dry + wl * p.mix
  R[i] = R[i] * dry + wr * p.mix
  this.w = (this.w + 1) & 8191
  this.ph += inc
  if (this.ph > TAU) this.ph -= TAU
}
```

The left side follows a sine and the right a cosine, so the two sides drift at different moments. That is where the stereo width comes from.

| Control | Range | Does |
|---|---|---|
| Mix | 0 to 1 | Amount of the delayed copy. The original drops by up to half |
| Rate | 0.05 to 6 Hz | Speed of the drift |
| Depth | 0 to 1 | Size of the drift, up to 6 ms |

### Delay: echoes

The code reads the sound from some time ago, adds it to the output, and feeds part of it back in for the next repeat ([processor.ts:585-608](../src/engine/processor.ts#L585)):

```ts
for (let i = 0; i < n; i++) {
  this.d += (target - this.d) * 0.0005
  let rp = this.w - this.d
  if (rp < 0) rp += size
  const i0 = rp | 0
  const i1 = i0 + 1 >= size ? 0 : i0 + 1
  const fr = rp - i0
  const dl = bL[i0] + (bL[i1] - bL[i0]) * fr
  const dr = bR[i0] + (bR[i1] - bR[i0]) * fr
  // Darken the repeats a little.
  this.lpL += (dl - this.lpL) * 0.6
  this.lpR += (dr - this.lpR) * 0.6
  if (p.pingPong) {
    // Mono in → left line → right line → left line …
    bL[this.w] = (L[i] + R[i]) * 0.5 + this.lpR * fb
    bR[this.w] = this.lpL
  } else {
    bL[this.w] = L[i] + this.lpL * fb
    bR[this.w] = R[i] + this.lpR * fb
  }
  L[i] += dl * p.mix
  R[i] += dr * p.mix
  if (++this.w >= size) this.w = 0
}
```

- **Darker repeats.** `lpL` and `lpR` are a simple low-pass filter in the feedback path, so each echo is duller than the last.
- **Smooth time changes.** `this.d` glides to a new delay time instead of jumping. You hear a pitch bend like a tape machine rather than a click.
- **Ping-pong.** The input goes to mono and into the left line only. The left line feeds the right and the right feeds the left, so echoes bounce across.

| Control | Range | Does |
|---|---|---|
| Mix | 0 to 1 | Echo volume. The original stays at full level |
| Time | 0.03 to 1.5 s | Gap between echoes |
| Feedback | 0 to 0.95 | How much of each echo repeats. The cap stops it building up forever |
| Ping-pong | on or off | Echoes alternate sides |

### Reverb: a room

A real room returns thousands of overlapping reflections. This design, based on the well-known Freeverb, imitates them in two stages ([processor.ts:666-680](../src/engine/processor.ts#L666)):

```ts
for (let i = 0; i < n; i++) {
  const x = (L[i] + R[i]) * 0.015
  let l = 0
  let r = 0
  for (let c = 0; c < 8; c++) {
    l += cL[c].tick(x, fb, damp)
    r += cR[c].tick(x, fb, damp)
  }
  for (let c = 0; c < 4; c++) {
    l = aL[c].tick(l)
    r = aR[c].tick(r)
  }
  L[i] = L[i] * dry + l * wet
  R[i] = R[i] * dry + r * wet
}
```

1. **Eight comb filters in parallel.** Each is a short feedback delay of about 25 to 37 ms. Their lengths are chosen not to line up, so the echoes blur together instead of ringing at one pitch.
2. **Four all-pass filters in series.** These smear the result into a dense wash without strongly colouring it.

The right side uses lines 23 samples longer (at 44.1 kHz) than the left, which makes the two sides different and the room feel wide. Line lengths scale with the sample rate, so the room sounds the same size at 44.1 and 48 kHz.

Each comb loses some high frequencies on every pass, as soft surfaces do ([processor.ts:619-625](../src/engine/processor.ts#L619)):

```ts
tick(x: number, fb: number, damp: number): number {
  const o = this.buf[this.i]
  this.store = o * (1 - damp) + this.store * damp
  this.buf[this.i] = x + this.store * fb
  if (++this.i >= this.buf.length) this.i = 0
  return o
}
```

| Control | Range | Does |
|---|---|---|
| Mix | 0 to 1 | Reverb amount. The original drops by up to half |
| Size | 0 to 1 | Comb feedback, from 0.70 to 0.98. The longest comb takes roughly 0.7 s to fade at 0, 1.8 s at 0.6 and 12.5 s at 1 |
| Damping | 0 to 1 | How quickly the high frequencies die away |

Those fade times are calculated from the code for a 60 dB drop with damping at zero. They are not measurements.

### After the effects

- **Part level and balance.** The level is squared, like layer level. The balance leaves both sides at full level in the centre.
- **Soft clip.** All the parts are added, scaled by 0.35 for headroom and passed through `tanh`. Loud passages round off gently instead of distorting harshly ([processor.ts:960-964](../src/engine/processor.ts#L960)).

```ts
const g = perf.master * HEADROOM
for (let i = 0; i < n; i++) {
  oL[i] = Math.tanh(mL[i] * g)
  if (oR !== oL) oR[i] = Math.tanh(mR[i] * g)
}
```

- **Sleeping parts.** When a part has no voices and has been silent for 2.5 seconds, it stops being processed until its next note. The wait is longer than the longest echo, so a late repeat is never cut off.

## 7. How it works in a browser

A web page normally does everything on one thread: drawing, clicks and JavaScript. Audio can't live there, because one slow redraw would cause a gap in the sound. Browsers solve this with an **AudioWorklet**, which runs your code on a separate audio thread.

```mermaid
flowchart LR
    subgraph MAIN["Main thread (the page)"]
        UI["React interface"] --> ENG["SynthEngine<br/>engine.ts"]
        MIDI["Web MIDI"] --> ENG
        KEY["Mouse and<br/>computer keys"] --> ENG
        DB[("IndexedDB<br/>your samples")] --> ENG
    end
    ENG -- "messages: notes,<br/>settings, samples" --> PORT["Message port"]
    subgraph AUDIO["Audio thread (AudioWorklet)"]
        PORT --> PROC["VirtSynProcessor<br/>processor.ts"]
    end
    PROC --> SPK["Speakers"]
    PROC --> AN["Analysers for<br/>the scope display"]
```

### Starting up

`SynthEngine.init` creates the audio system and loads the processor into it ([engine.ts:286-293](../src/engine/engine.ts#L286)):

```ts
const ctx = new AudioContext({ latencyHint: 'interactive' })
await ctx.audioWorklet.addModule(workletUrl)
const node = new AudioWorkletNode(ctx, 'virtsyn', {
  numberOfInputs: 0,
  numberOfOutputs: 1,
  outputChannelCount: [2],
})
node.connect(ctx.destination)
```

- The Web Audio graph has a single sound-making node. VirtSyn doesn't use the browser's built-in oscillators, filters or effects for the synth. Every sample comes from `processor.ts`.
- Browsers block sound until the user clicks or presses a key. That is why `start()` is called from the on-screen keys and the start button.

### Talking to the audio thread

The page and the processor don't share variables. The page posts messages such as `noteOn`, `bend` and `perf` ([types.ts:305](../src/engine/types.ts#L305)):

- **Notes** are tiny messages.
- **Settings** send the complete performance each time something changes. The browser copies it across, and sounding voices pick up the new values without restarting.
- **Samples** are sent once, when loaded or edited.

### Rendering

The browser calls `process()` for every block, 128 samples in today's browsers. The method fills the output arrays and returns `true` to stay alive. Messages are handled between blocks, so a note starts at a block boundary.

## 8. How it works on macOS

The macOS version is written in Swift. It doesn't use a web view. Its synth is an **Audio Unit**, Apple's standard plug-in format for instruments, and that one class serves two purposes:

- **The standalone app** loads it inside its own process and plays it through `AVAudioEngine` ([AudioHost.swift:20](../VirtSynMac/App/AudioHost.swift#L20)).
- **The AUv3 extension** offers the same class to Logic, GarageBand and other music software ([AudioUnitFactory.swift:17](../VirtSynMac/AUExtension/AudioUnitFactory.swift#L17)).

```mermaid
flowchart TB
    subgraph MAIN["Main thread"]
        UI["SwiftUI interface<br/>and SynthStore"] --> SNAP["DSPSnapshot<br/>(flat copy of all settings)"]
    end
    subgraph MT["CoreMIDI thread (app only)"]
        CM["MIDI keyboard"]
    end
    DAW["Logic or another host<br/>(notes, tempo, automation)"]
    subgraph RT["Audio render thread"]
        RB["Render block<br/>VirtSynAudioUnit"] --> KER["SynthEngineCore<br/>SynthKernel.swift"]
    end
    UI -- "notes: lock-free queue" --> RT
    SNAP -- "settings: atomic pointer swap" --> RT
    CM -- "notes: lock-free queue" --> RT
    DAW -- "timed event list" --> RT
    RT --> OUT["Speakers or the host's mixer"]
```

### The one rule: never wait

Core Audio asks for the next buffer on a high-priority thread with a strict deadline. If the code waits for anything, you hear a click. Requesting memory or taking a lock can both cause a wait, so the kernel is designed to avoid them:

- **All voices are created in advance.** There are 24 voices with 8 layers each, and every layer already holds the state for all three synth types. Starting a note resets one instead of creating it ([SynthKernel.swift:186](../VirtSynMac/Shared/DSP/SynthKernel.swift#L186)).
- **Settings arrive as a snapshot.** The main thread builds a complete, unchanging copy, then swaps one pointer. The audio thread sees the old settings or the new ones, never a mixture ([SynthKernel.swift:1123](../VirtSynMac/Shared/DSP/SynthKernel.swift#L1123)).
- **Notes arrive through lock-free queues** ([RealtimeSupport.swift:6](../VirtSynMac/Shared/DSP/RealtimeSupport.swift#L6)).
- **Old snapshots go back to the main thread** to be freed there.

Handing over a snapshot:

```swift
func send(_ s: DSPSnapshot) {
    let p = Unmanaged.passRetained(s).toOpaque()
    if let old = pending.exchange(p, ordering: .acquiringAndReleasing) {
        Unmanaged<DSPSnapshot>.fromOpaque(old).release()
    }
    collectGarbage()
}
```

### Rendering

Core Audio calls the render block with a buffer to fill and a list of timed events. The code renders up to each event, applies it, then carries on ([VirtSynAudioUnit.swift:213-238](../VirtSynMac/Shared/Audio/VirtSynAudioUnit.swift#L213)):

```swift
core.beginCycle()
let start = AUEventSampleTime(timestamp.pointee.mSampleTime)
var done = 0
var ev = eventList
while let e = ev {
    let head = e.pointee.head
    let at = max(0, min(frames, Int(head.eventSampleTime - start)))
    if at > done {
        core.render(outL + done, outR + done, at - done)
        done = at
    }
    switch head.eventType {
    case .MIDI:
        let m = e.pointee.MIDI
        if m.length >= 1 {
            core.handle(MIDIMessage(m.data.0, m.length > 1 ? m.data.1 : 0, m.length > 2 ? m.data.2 : 0), external: true)
        }
    case .parameter, .parameterRamp:
        let p = e.pointee.parameter
        core.setParameter(Int(p.parameterAddress), p.value)
    default:
        break
    }
    ev = UnsafePointer(head.next)
}
if done < frames { core.render(outL + done, outR + done, frames - done) }
```

So a note from Logic can begin at an exact sample, not just at the next block. Notes from the on-screen keyboard and the app's own MIDI input are picked up at the start of each buffer.

Buffers can be any size, up to the 4,096 frames VirtSyn declares. The kernel cuts them into pieces of up to 128 samples to match the browser version ([SynthKernel.swift:1341](../VirtSynMac/Shared/DSP/SynthKernel.swift#L1341)):

```swift
var done = 0
while done < frames {
    let n = min(BLOCK, frames - done)
    renderBlock(outL + done, outR + done, n, k)
    done += n
}
```

### The same synths in Swift

Compare the heart of the FM engine with the browser version in section 4 ([SynthKernel.swift:406-423](../VirtSynMac/Shared/DSP/SynthKernel.swift#L406)):

```swift
while o >= 0 {
    var m = 0.0
    let mc = modCount[o]
    let mk = mods + o * FM_OPS
    for j in 0..<mc { m += out[mk[j]] }
    m *= FM_INDEX
    if o == fbOp { m += fb * (f1 + f2) }
    let v = sin(TAU * fph[b + o] + m) * ea[o]
    out[o] = v
    if o == fbOp {
        f2 = f1
        f1 = v
    }
    var t = fph[b + o] + inc[b + o]
    if t >= 1 { t -= 1 }
    fph[b + o] = t
    o -= 1
}
```

The maths is identical. What changes is the storage: Swift reads raw memory through pointers, where TypeScript uses arrays and objects.

### Inside a music app

As a plug-in, VirtSyn also:

- follows the host's tempo for the arpeggiator
- offers the master level and four part levels for automation
- saves its complete state inside the host's project

## 9. Browser and macOS side by side

| | Browser | macOS |
|---|---|---|
| Language | TypeScript | Swift |
| Audio system | Web Audio, AudioWorklet | Core Audio, Audio Unit (AUv3) |
| Synth and effects code | `processor.ts` | `SynthKernel.swift`, a port of it |
| Who asks for audio | The browser | Core Audio or the host app |
| Block size | Set by the browser (128) | Any size, cut into pieces of up to 128 |
| Settings reach the audio thread by | Copied message | Atomic pointer to a snapshot |
| Notes reach it by | Message | Lock-free queue, or host event list |
| Note timing | Next block | Exact sample from a host; next buffer in the app |
| Starting a note | Creates new layer objects | Reuses pre-built ones |
| Memory clean-up | Automatic (garbage collector) | Explicit, intended for the main thread |
| Layer working buffers | 32-bit | 64-bit |
| MIDI input | Web MIDI, where supported | CoreMIDI, or the host |
| Works as a plug-in | No | Yes |
| To start | Open a page and click | Install the app |

**Will they sound the same?** They should sound very nearly identical: the synthesis and effects formulas, constants and built-in sample generators match. They won't be identical sample for sample, because random phases and noise differ and the two versions round numbers differently. I compared the code, not recordings of the output.

## 10. Limits and quirks

These come from reading the code. None was tested by listening.

| What | Detail |
|---|---|
| Aliasing | The analog saw and pulse are corrected. FM and samples are not, so very bright FM patches and samples played far above their root can sound harsh |
| Stepped updates | Pitch, vibrato and glide update once per block. Part level and the effect mixes also change in steps, with no smoothing |
| Loop joins | Sample loops have no crossfade, so a badly chosen loop point will click |
| Stolen voices | When all 24 voices are in use, the one taken over is cut off at once, which may click |
| Old echoes | An effect set to zero mix stops running but keeps its buffer. Turning it back up can briefly play sound from before it was turned off |
| Browser memory | New notes and settings messages create objects on the audio thread. A garbage-collection pause there could cause a dropout under heavy load |
| macOS snapshot release | See below |

**macOS snapshot release.** When the audio thread adopts new settings, it queues the old snapshot for the main thread to free *before* letting go of its own reference ([SynthKernel.swift:1140-1144](../VirtSynMac/Shared/DSP/SynthKernel.swift#L1140)). The comment on `snap` calls it an unowned view, but it is declared as an ordinary strong reference. If the main thread cleans up in that brief gap, the audio thread frees the memory itself, which breaks the "never wait" rule and could cause a rare click. Updating `snap` before queuing the old one would close the gap.

## Where to find things

| To see | Browser | macOS |
|---|---|---|
| Analog synth | [processor.ts:203](../src/engine/processor.ts#L203) | [SynthKernel.swift:283](../VirtSynMac/Shared/DSP/SynthKernel.swift#L283) |
| FM synth | [processor.ts:307](../src/engine/processor.ts#L307) | [SynthKernel.swift:367](../VirtSynMac/Shared/DSP/SynthKernel.swift#L367) |
| Sample synth | [processor.ts:409](../src/engine/processor.ts#L409) | [SynthKernel.swift:443](../VirtSynMac/Shared/DSP/SynthKernel.swift#L443) |
| Envelope | [processor.ts:44](../src/engine/processor.ts#L44) | [SynthKernel.swift:33](../VirtSynMac/Shared/DSP/SynthKernel.swift#L33) |
| Filter | [processor.ts:89](../src/engine/processor.ts#L89) | [SynthKernel.swift:72](../VirtSynMac/Shared/DSP/SynthKernel.swift#L72) |
| Chorus | [processor.ts:535](../src/engine/processor.ts#L535) | [SynthKernel.swift:550](../VirtSynMac/Shared/DSP/SynthKernel.swift#L550) |
| Delay | [processor.ts:571](../src/engine/processor.ts#L571) | [SynthKernel.swift:595](../VirtSynMac/Shared/DSP/SynthKernel.swift#L595) |
| Reverb | [processor.ts:643](../src/engine/processor.ts#L643) | [SynthKernel.swift:703](../VirtSynMac/Shared/DSP/SynthKernel.swift#L703) |
| Main render loop | [processor.ts:889](../src/engine/processor.ts#L889) | [SynthKernel.swift:1355](../VirtSynMac/Shared/DSP/SynthKernel.swift#L1355) |
| Connection to the system | [engine.ts:285](../src/engine/engine.ts#L285) | [VirtSynAudioUnit.swift:191](../VirtSynMac/Shared/Audio/VirtSynAudioUnit.swift#L191) |
