// VirtSyn DSP engine: a port of the web app's processor.ts. Runs on the audio render thread.
//
// Signal path (stereo throughout):
//   voice → [layer stack: analog | fm | sample] → per-layer amp env + pan
//         → part sum → chorus → delay → reverb → part level + balance
//         → sum of parts → master → soft clip → L/R
//
// A performance holds up to four parts. Each part is a complete patch with its own effects and
// keyboard zone; a note plays every enabled part whose zone contains it.
//
// Nothing in the render path allocates, locks or waits. Patch changes arrive as DSPSnapshots
// through an atomic pointer; notes arrive as MIDI from the host's event list or from two
// lock-free rings (the UI's own keyboard, and CoreMIDI in the standalone app).

import Foundation
import Synchronization

private let TAU = Double.pi * 2
private let QPI = Double.pi / 4
private let MAX_VOICES = 24
private let FM_INDEX = 10.0 // radians of phase modulation from a modulator at full level
private let HEADROOM = 0.35
private let MOD_VIBRATO_CENTS = 50.0
private let SILENCE: Float = 1e-5
let BEND_RANGE = 2.0 // semitones at full pitch-bend travel
let BLOCK = 128 // the web engine's block size: LFOs and envelope targets update once per block

@inline(__always) private func noteHz(_ n: Double) -> Double { 440 * pow(2, (n - 69) / 12) }
@inline(__always) private func clamp(_ v: Double, _ lo: Double, _ hi: Double) -> Double { v < lo ? lo : v > hi ? hi : v }

// ---------------------------------------------------------------- building blocks

struct Env {
    var stage = 0 // 0 idle, 1 attack, 2 decay/sustain, 3 release
    var v = 0.0
    private var aInc = 1.0
    private var dCoef = 0.0
    private var rCoef = 0.0
    private var s = 1.0

    @inline(__always)
    mutating func set(_ p: EnvParams, _ sr: Double) {
        aInc = 1 / max(1, p.a * sr)
        dCoef = exp(-4.6 / max(1, p.d * sr))
        rCoef = exp(-6.9 / max(1, p.r * sr))
        s = p.s
    }

    mutating func on() { stage = 1 }
    mutating func off() { if stage != 0 { stage = 3 } }
    mutating func reset() { stage = 0; v = 0 }

    @inline(__always)
    mutating func next() -> Double {
        switch stage {
        case 1:
            v += aInc
            if v >= 1 { v = 1; stage = 2 }
        case 2:
            v = s + (v - s) * dCoef
        case 3:
            v *= rCoef
            if v < 0.0005 { v = 0; stage = 0 }
        default:
            break
        }
        return v
    }
}

/// Trapezoidal state-variable filter (stable under fast cutoff modulation).
struct SVF {
    private var ic1 = 0.0, ic2 = 0.0
    var a1 = 0.0, a2 = 0.0, a3 = 0.0, k = 2.0

    @inline(__always)
    mutating func set(_ fc: Double, _ res: Double, _ sr: Double) {
        let g = tan(Double.pi * clamp(fc, 20, sr * 0.45) / sr)
        k = 2 - 1.96 * res
        a1 = 1 / (1 + g * (g + k))
        a2 = g * a1
        a3 = g * a2
    }

    @inline(__always)
    mutating func copy(_ o: SVF) { a1 = o.a1; a2 = o.a2; a3 = o.a3; k = o.k }

    mutating func reset() { ic1 = 0; ic2 = 0 }

    /// type: 0 low-pass, 1 band-pass, 2 high-pass
    @inline(__always)
    mutating func tick(_ x: Double, _ type: Int) -> Double {
        let v3 = x - ic2
        let v1 = a1 * ic1 + a2 * v3
        let v2 = ic2 + a2 * ic1 + a3 * v3
        ic1 = 2 * v1 - ic1
        ic2 = 2 * v2 - ic2
        return type == 0 ? v2 : type == 1 ? v1 : x - k * v1 - v2
    }
}

/// Band-limiting correction for saw/pulse discontinuities.
@inline(__always)
private func blep(_ t0: Double, _ dt: Double) -> Double {
    if t0 < dt {
        let t = t0 / dt
        return t + t - t * t - 1
    }
    if t0 > 1 - dt {
        let t = (t0 - 1) / dt
        return t * t + t + t + 1
    }
    return 0
}

/// FM algorithm tables flattened into raw memory for the render thread.
private struct AlgoTable {
    let modCount: UnsafeMutablePointer<Int> // [alg * 6 + op]
    let mods: UnsafeMutablePointer<Int> // [(alg * 6 + op) * 6 + j]
    let carrierCount: UnsafeMutablePointer<Int> // [alg]
    let carriers: UnsafeMutablePointer<Int> // [alg * 6 + j]
    let fb: UnsafeMutablePointer<Int> // [alg]

    init() {
        let n = FM_ALGOS.count
        modCount = .allocate(capacity: n * FM_OPS)
        mods = .allocate(capacity: n * FM_OPS * FM_OPS)
        carrierCount = .allocate(capacity: n)
        carriers = .allocate(capacity: n * FM_OPS)
        fb = .allocate(capacity: n)
        for (a, algo) in FM_ALGOS.enumerated() {
            for k in 0..<FM_OPS {
                modCount[a * FM_OPS + k] = algo.mods[k].count
                for (j, m) in algo.mods[k].enumerated() { mods[(a * FM_OPS + k) * FM_OPS + j] = m }
            }
            carrierCount[a] = algo.carriers.count
            for (j, c) in algo.carriers.enumerated() { carriers[a * FM_OPS + j] = c }
            fb[a] = algo.fb
        }
    }
}

// ---------------------------------------------------------------- layer voices

/// State of one layer of one sounding note. Preallocated; start() re-arms it for a new note.
final class LayerVoice {
    var type = 0
    var env = Env()
    private var lfoPh = 0.0
    private var gL = 0.0, gR = 0.0
    private var fresh = true
    var note = 60.0
    var vel = 0.8

    // analog
    private let ph = UnsafeMutablePointer<Double>.allocate(capacity: 7)
    private var subPh = 0.0
    private var fenv = Env()
    private var fL = SVF(), fR = SVF()
    // fm: two complete 6-operator stacks (left / right) share envelopes
    private let fph = UnsafeMutablePointer<Double>.allocate(capacity: FM_OPS * 2)
    private let inc = UnsafeMutablePointer<Double>.allocate(capacity: FM_OPS * 2)
    private let out = UnsafeMutablePointer<Double>.allocate(capacity: FM_OPS)
    private let lvl = UnsafeMutablePointer<Double>.allocate(capacity: FM_OPS)
    private let ea = UnsafeMutablePointer<Double>.allocate(capacity: FM_OPS)
    private let envs = UnsafeMutablePointer<Env>.allocate(capacity: FM_OPS)
    private var fb1 = (0.0, 0.0), fb2 = (0.0, 0.0)
    // sample
    private var pos = -1.0

    init() {
        ph.initialize(repeating: 0, count: 7)
        fph.initialize(repeating: 0, count: FM_OPS * 2)
        inc.initialize(repeating: 0, count: FM_OPS * 2)
        out.initialize(repeating: 0, count: FM_OPS)
        lvl.initialize(repeating: 0, count: FM_OPS)
        ea.initialize(repeating: 0, count: FM_OPS)
        envs.initialize(repeating: Env(), count: FM_OPS)
    }

    deinit {
        ph.deallocate(); fph.deallocate(); inc.deallocate(); out.deallocate()
        lvl.deallocate(); ea.deallocate(); envs.deallocate()
    }

    func start(type: Int, note: Double, vel: Double, rng: inout XorShift) {
        self.type = type
        self.note = note
        self.vel = vel
        env = Env()
        env.on()
        lfoPh = 0
        gL = 0; gR = 0
        fresh = true
        switch type {
        case 0:
            // Free-running phases keep unison voices decorrelated (wider stereo image).
            ph[0] = 0
            for i in 1..<7 { ph[i] = rng.next() }
            subPh = 0
            fenv = Env()
            fenv.on()
            fL = SVF(); fR = SVF()
        case 1:
            for i in 0..<(FM_OPS * 2) { fph[i] = 0; inc[i] = 0 }
            for i in 0..<FM_OPS {
                out[i] = 0
                envs[i] = Env()
                envs[i].on()
            }
            fb1 = (0, 0); fb2 = (0, 0)
        default:
            pos = -1
            fL = SVF(); fR = SVF()
        }
    }

    func release() {
        env.off()
        if type == 0 { fenv.off() }
        if type == 1 { for i in 0..<FM_OPS { envs[i].off() } }
    }

    /// Start the envelopes again from wherever they are, for a new note on a mono voice.
    func retrigger(_ vel: Double) {
        self.vel = vel
        env.on()
        if type == 0 { fenv.on() }
        if type == 1 { for i in 0..<FM_OPS { envs[i].on() } }
        if type == 2 { pos = -1 }
    }

    @inline(__always)
    private func lfo(_ p: UnsafePointer<LayerParams>, _ n: Int, _ k: Kernel) -> Double {
        let v = sin(lfoPh)
        lfoPh += TAU * p.pointee.lfoRate * Double(n) / k.sr
        if lfoPh > TAU { lfoPh -= TAU }
        return v
    }

    @inline(__always)
    private func pitch(_ p: UnsafePointer<LayerParams>, _ lfo: Double, _ k: Kernel) -> Double {
        let q = p.pointee
        return note + k.bend + q.transpose + q.fine / 100 + lfo * (q.lfoPitch + k.modWheel * MOD_VIBRATO_CENTS) / 100
    }

    /// Render one block, adding into oL/oR. Returns false once the layer is silent.
    func render(_ p: UnsafePointer<LayerParams>, _ ops: UnsafePointer<FMOp>, _ oL: UnsafeMutablePointer<Float>, _ oR: UnsafeMutablePointer<Float>, _ n: Int, _ k: Kernel) -> Bool {
        switch type {
        case 0: return renderAnalog(p, oL, oR, n, k)
        case 1: return renderFM(p, ops, oL, oR, n, k)
        default: return renderSample(p, oL, oR, n, k)
        }
    }

    /// Apply amp envelope, level, velocity and equal-power pan to the scratch buffers.
    @inline(__always)
    private func mix(_ p: UnsafePointer<LayerParams>, _ oL: UnsafeMutablePointer<Float>, _ oR: UnsafeMutablePointer<Float>, _ n: Int, _ lfo: Double, _ k: Kernel) -> Bool {
        let q = p.pointee
        env.set(q.amp, k.sr)
        let a = (clamp(q.pan + lfo * q.lfoPan, -1, 1) + 1) * QPI
        let g = q.level * q.level * (1 - q.velSens + q.velSens * vel)
        let targetL = cos(a) * g
        let targetR = sin(a) * g
        if fresh {
            gL = targetL
            gR = targetR
            fresh = false
        }
        let dL = (targetL - gL) / Double(n)
        let dR = (targetR - gR) / Double(n)
        let tL = k.tL, tR = k.tR
        for i in 0..<n {
            let e = env.next()
            gL += dL
            gR += dR
            oL[i] += Float(tL[i] * e * gL)
            oR[i] += Float(tR[i] * e * gR)
        }
        return env.stage != 0
    }

    private func renderAnalog(_ p: UnsafePointer<LayerParams>, _ oL: UnsafeMutablePointer<Float>, _ oR: UnsafeMutablePointer<Float>, _ n: Int, _ k: Kernel) -> Bool {
        let q = p.pointee
        let sr = k.sr
        let lfo = self.lfo(p, n, k)
        let f0 = noteHz(pitch(p, lfo, k))
        let U = max(1, min(7, q.unison))
        let norm = q.osc * 2.0.squareRoot() / Double(U).squareRoot()
        let wave = q.wave
        let pw = clamp(q.pw, 0.05, 0.95)
        let tL = k.tL, tR = k.tR
        tL.update(repeating: 0, count: n)
        tR.update(repeating: 0, count: n)

        for u in 0..<U {
            // d runs -1..1 across the unison set: flat voices sit left, sharp voices right.
            let d = U == 1 ? 0 : -1 + 2 * Double(u) / Double(U - 1)
            let dt = min(f0 * pow(2, d * q.detune / 1200) / sr, 0.45)
            let a = (d * q.spread + 1) * QPI
            let gl = cos(a) * norm
            let gr = sin(a) * norm
            var t = ph[u]
            for i in 0..<n {
                let x: Double
                if wave == 0 {
                    x = 2 * t - 1 - blep(t, dt)
                } else if wave == 1 {
                    var t2 = t + 1 - pw
                    if t2 >= 1 { t2 -= 1 }
                    // Subtract the pulse's DC offset (2·pw − 1) so narrow pulses stay centred.
                    x = (t < pw ? 1 : -1) + blep(t, dt) - blep(t2, dt) - (2 * pw - 1)
                } else if wave == 2 {
                    x = 1 - 4 * abs(t - 0.5)
                } else {
                    x = sin(TAU * t)
                }
                tL[i] += x * gl
                tR[i] += x * gr
                t += dt
                if t >= 1 { t -= 1 }
            }
            ph[u] = t
        }

        if q.sub > 0 {
            let dt = min(f0 / 2 / sr, 0.45)
            var t = subPh
            for i in 0..<n {
                var t2 = t + 0.5
                if t2 >= 1 { t2 -= 1 }
                let x = ((t < 0.5 ? 1 : -1) + blep(t, dt) - blep(t2, dt)) * q.sub
                tL[i] += x
                tR[i] += x
                t += dt
                if t >= 1 { t -= 1 }
            }
            subPh = t
        }

        if q.noise > 0 {
            for i in 0..<n {
                let x = (k.rng.next() * 2 - 1) * q.noise
                tL[i] += x
                tR[i] += x
            }
        }

        // Filter, with cutoff recomputed at control rate (every 16 samples).
        fenv.set(q.fenv, sr)
        let offset = q.keyTrack * (note - 60) / 12 + lfo * q.lfoFilter * 4
        let type = q.filterType
        var fe = fenv.v
        for i in 0..<n {
            if i & 15 == 0 {
                fL.set(q.cutoff * pow(2, q.envAmt * 7 * fe + offset), q.res, sr)
                fR.copy(fL)
            }
            fe = fenv.next()
            tL[i] = fL.tick(tL[i], type)
            tR[i] = fR.tick(tR[i], type)
        }

        return mix(p, oL, oR, n, lfo, k)
    }

    private func renderFM(_ p: UnsafePointer<LayerParams>, _ opsP: UnsafePointer<FMOp>, _ oL: UnsafeMutablePointer<Float>, _ oR: UnsafeMutablePointer<Float>, _ n: Int, _ k: Kernel) -> Bool {
        let q = p.pointee
        let sr = k.sr
        let lfo = self.lfo(p, n, k)
        let f0 = noteHz(pitch(p, lfo, k))
        let alg = q.algorithm
        let algo = k.algos
        let stacks = q.detune > 0 ? 2 : 1

        for i in 0..<FM_OPS {
            let op = opsP[i]
            lvl[i] = op.level * op.level
            envs[i].set(op.env, sr)
            for s in 0..<stacks {
                let det = stacks == 2 ? pow(2, (s != 0 ? 1 : -1) * q.detune / 2400) : 1
                inc[s * FM_OPS + i] = min(f0 * op.ratio * det / sr, 0.49)
            }
        }

        let nCar = algo.carrierCount[alg]
        let carriers = algo.carriers + alg * FM_OPS
        let cg = 1 / Double(nCar).squareRoot()
        let a = (1 - q.spread) * QPI // stack 0 pan angle; stack 1 mirrors it
        let g0L = stacks == 2 ? cos(a) : 1
        let g0R = stacks == 2 ? sin(a) : 1
        let fb = q.feedback * 1.5
        let fbOp = algo.fb[alg]
        let modCount = algo.modCount + alg * FM_OPS
        let mods = algo.mods + alg * FM_OPS * FM_OPS
        let tL = k.tL, tR = k.tR

        for i in 0..<n {
            for o in 0..<FM_OPS { ea[o] = envs[o].next() * lvl[o] }
            var l = 0.0, r = 0.0
            for s in 0..<stacks {
                let b = s * FM_OPS
                var f1 = s == 0 ? fb1.0 : fb1.1
                var f2 = s == 0 ? fb2.0 : fb2.1
                var o = FM_OPS - 1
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
                if s == 0 { fb1.0 = f1; fb2.0 = f2 } else { fb1.1 = f1; fb2.1 = f2 }
                var c = 0.0
                for j in 0..<nCar { c += out[carriers[j]] }
                c *= cg
                if s == 0 {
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

        return mix(p, oL, oR, n, lfo, k)
    }

    private func renderSample(_ p: UnsafePointer<LayerParams>, _ oL: UnsafeMutablePointer<Float>, _ oR: UnsafeMutablePointer<Float>, _ n: Int, _ k: Kernel) -> Bool {
        let q = p.pointee
        guard let L = q.smpL, let R = q.smpR else { return false }
        let len = q.smpLen
        if len < 4 { return false }
        let lfo = self.lfo(p, n, k)
        if pos < 0 { pos = q.start * Double(len - 2) }

        let rate = pow(2, (pitch(p, lfo, k) - q.smpRoot) / 12) * q.smpSR / k.sr
        var ls = Int(floor(q.loopStart * Double(len)))
        var le = Int(floor(q.loopEnd * Double(len)))
        if le - ls < 2 || ls < 0 || le > len {
            ls = 0
            le = len
        }
        let looping = q.loop
        let end = Double(looping ? le : len - 1)
        let useFilter = q.cutoff < 19000
        if useFilter {
            fL.set(q.cutoff * pow(2, lfo * q.lfoFilter * 4), q.res, k.sr)
            fR.copy(fL)
        }
        let width = q.width
        var pos = self.pos
        var done = false
        let tL = k.tL, tR = k.tR

        var i = 0
        while i < n {
            if pos >= end {
                if looping {
                    pos = Double(ls) + (pos - Double(ls)).truncatingRemainder(dividingBy: Double(le - ls))
                } else {
                    for j in i..<n { tL[j] = 0; tR[j] = 0 }
                    done = true
                    break
                }
            }
            let i0 = Int(pos)
            var i1 = i0 + 1
            if looping && i1 >= le { i1 = ls }
            if i1 >= len { i1 = len - 1 }
            let fr = pos - Double(i0)
            var l = Double(L[i0]) + Double(L[i1] - L[i0]) * fr
            var r = Double(R[i0]) + Double(R[i1] - R[i0]) * fr
            if width != 1 {
                let m = (l + r) * 0.5
                let s = (l - r) * 0.5 * width
                l = m + s
                r = m - s
            }
            if useFilter {
                l = fL.tick(l, 0)
                r = fR.tick(r, 0)
            }
            tL[i] = l
            tR[i] = r
            pos += rate
            i += 1
        }
        self.pos = pos

        return mix(p, oL, oR, n, lfo, k) && !done
    }
}

final class Voice {
    var key = 0 // the key that was pressed (the sounding note also includes the part's transpose)
    var slot = -1
    var active = false
    var held = false // key is down
    var sustained = false // key is up but the sustain pedal holds it
    var arp = false // played by the arpeggiator, so the keys and pedal don't end it
    var age = 0
    var layerCount = 0
    let layers: [LayerVoice] = (0..<MAX_LAYERS).map { _ in LayerVoice() }
    var pitch = 60.0 // where the glide is now, as a note number
    private var from = 60.0, to = 60.0
    private var travel = 1.0 // 0..1 along the glide

    /// Head for a note, starting from another pitch (the same one for no glide).
    func moveTo(_ note: Double, from start: Double) {
        from = start
        to = note
        pitch = start
        travel = start == note ? 1 : 0
    }

    /// Set the layers' note for the next n samples.
    @inline(__always)
    func glide(_ n: Int, mode: Int, time: Double, sr: Double) {
        if mode == 0 { travel = 1 }
        pitch = from + (to - from) * travel
        let note = mode == 2 ? pitch.rounded() : pitch
        for i in 0..<layerCount { layers[i].note = note }
        if travel < 1 { travel = min(1, travel + Double(n) / (max(0.001, time) * sr)) }
    }

    func release() {
        held = false
        sustained = false
        for i in 0..<layerCount { layers[i].release() }
    }
}

// ---------------------------------------------------------------- stereo effects

final class Chorus {
    private let bL = UnsafeMutablePointer<Float>.allocate(capacity: 8192)
    private let bR = UnsafeMutablePointer<Float>.allocate(capacity: 8192)
    private var w = 0
    private var ph = 0.0

    init() { reset() }
    deinit { bL.deallocate(); bR.deallocate() }

    func reset() {
        bL.initialize(repeating: 0, count: 8192)
        bR.initialize(repeating: 0, count: 8192)
        w = 0; ph = 0
    }

    func process(_ L: UnsafeMutablePointer<Float>, _ R: UnsafeMutablePointer<Float>, _ n: Int, _ p: ChorusParams, _ sr: Double) {
        if p.mix <= 0 { return }
        // Clamp so the read point stays inside the 8192-sample line at high sample rates.
        let base = min(0.014 * sr, 3000)
        let depth = min(p.depth * 0.006 * sr, 2000)
        let inc = TAU * p.rate / sr
        let dry = 1 - p.mix * 0.5
        for i in 0..<n {
            bL[w] = L[i]
            bR[w] = R[i]
            // Quadrature LFOs: left and right delay times move 90° apart.
            let dl = base + depth * sin(ph)
            let dr = base + depth * cos(ph)
            var rp = Double(w) - dl + 8192
            var i0 = Int(rp)
            var fr = Float(rp - Double(i0))
            let wl = bL[i0 & 8191] * (1 - fr) + bL[(i0 + 1) & 8191] * fr
            rp = Double(w) - dr + 8192
            i0 = Int(rp)
            fr = Float(rp - Double(i0))
            let wr = bR[i0 & 8191] * (1 - fr) + bR[(i0 + 1) & 8191] * fr
            L[i] = Float(Double(L[i]) * dry + Double(wl) * p.mix)
            R[i] = Float(Double(R[i]) * dry + Double(wr) * p.mix)
            w = (w + 1) & 8191
            ph += inc
            if ph > TAU { ph -= TAU }
        }
    }
}

final class Delay {
    private let size: Int
    private let bL: UnsafeMutablePointer<Float>
    private let bR: UnsafeMutablePointer<Float>
    private var w = 0
    private var d: Double // smoothed delay length, samples
    private var lpL: Float = 0, lpR: Float = 0
    private let sr: Double

    init(sr: Double) {
        self.sr = sr
        size = Int((sr * 2.1).rounded(.up))
        bL = .allocate(capacity: size)
        bR = .allocate(capacity: size)
        d = 0.3 * sr
        reset()
    }

    deinit { bL.deallocate(); bR.deallocate() }

    func reset() {
        bL.initialize(repeating: 0, count: size)
        bR.initialize(repeating: 0, count: size)
        w = 0; d = 0.3 * sr; lpL = 0; lpR = 0
    }

    func process(_ L: UnsafeMutablePointer<Float>, _ R: UnsafeMutablePointer<Float>, _ n: Int, _ p: DelayParams) {
        if p.mix <= 0 { return }
        let target = clamp(p.time, 0.01, 2) * sr
        let fb = Float(min(p.feedback, 0.95))
        let mix = Float(p.mix)
        for i in 0..<n {
            d += (target - d) * 0.0005
            var rp = Double(w) - d
            if rp < 0 { rp += Double(size) }
            let i0 = min(size - 1, Int(rp))
            let i1 = i0 + 1 >= size ? 0 : i0 + 1
            let fr = Float(rp - Double(i0))
            let dl = bL[i0] + (bL[i1] - bL[i0]) * fr
            let dr = bR[i0] + (bR[i1] - bR[i0]) * fr
            // Darken the repeats a little.
            lpL += (dl - lpL) * 0.6
            lpR += (dr - lpR) * 0.6
            if p.pingPong {
                // Mono in → left line → right line → left line …
                bL[w] = (L[i] + R[i]) * 0.5 + lpR * fb
                bR[w] = lpL
            } else {
                bL[w] = L[i] + lpL * fb
                bR[w] = R[i] + lpR * fb
            }
            L[i] += dl * mix
            R[i] += dr * mix
            w += 1
            if w >= size { w = 0 }
        }
    }
}

struct Comb {
    let buf: UnsafeMutablePointer<Float>
    let len: Int
    var i = 0
    var store: Float = 0

    init(_ len: Int) {
        self.len = max(1, len)
        buf = .allocate(capacity: self.len)
        buf.initialize(repeating: 0, count: self.len)
    }

    @inline(__always)
    mutating func tick(_ x: Float, _ fb: Float, _ damp: Float) -> Float {
        let o = buf[i]
        store = o * (1 - damp) + store * damp
        buf[i] = x + store * fb
        i += 1
        if i >= len { i = 0 }
        return o
    }

    mutating func reset() { buf.update(repeating: 0, count: len); i = 0; store = 0 }
}

struct Allpass {
    let buf: UnsafeMutablePointer<Float>
    let len: Int
    var i = 0

    init(_ len: Int) {
        self.len = max(1, len)
        buf = .allocate(capacity: self.len)
        buf.initialize(repeating: 0, count: self.len)
    }

    @inline(__always)
    mutating func tick(_ x: Float) -> Float {
        let b = buf[i]
        buf[i] = x + b * 0.5
        i += 1
        if i >= len { i = 0 }
        return b - x
    }

    mutating func reset() { buf.update(repeating: 0, count: len); i = 0 }
}

/// Freeverb-style stereo reverb: the right channel uses slightly longer lines.
final class Reverb {
    private let cL: UnsafeMutablePointer<Comb>
    private let cR: UnsafeMutablePointer<Comb>
    private let aL: UnsafeMutablePointer<Allpass>
    private let aR: UnsafeMutablePointer<Allpass>

    init(sr: Double) {
        let k = sr / 44100
        let combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617]
        let aps = [556, 441, 341, 225]
        cL = .allocate(capacity: 8); cR = .allocate(capacity: 8)
        aL = .allocate(capacity: 4); aR = .allocate(capacity: 4)
        for (i, c) in combs.enumerated() {
            (cL + i).initialize(to: Comb(Int((Double(c) * k).rounded())))
            (cR + i).initialize(to: Comb(Int((Double(c + 23) * k).rounded())))
        }
        for (i, c) in aps.enumerated() {
            (aL + i).initialize(to: Allpass(Int((Double(c) * k).rounded())))
            (aR + i).initialize(to: Allpass(Int((Double(c + 23) * k).rounded())))
        }
    }

    deinit {
        for i in 0..<8 { cL[i].buf.deallocate(); cR[i].buf.deallocate() }
        for i in 0..<4 { aL[i].buf.deallocate(); aR[i].buf.deallocate() }
        cL.deallocate(); cR.deallocate(); aL.deallocate(); aR.deallocate()
    }

    func reset() {
        for i in 0..<8 { cL[i].reset(); cR[i].reset() }
        for i in 0..<4 { aL[i].reset(); aR[i].reset() }
    }

    func process(_ L: UnsafeMutablePointer<Float>, _ R: UnsafeMutablePointer<Float>, _ n: Int, _ p: ReverbParams) {
        if p.mix <= 0 { return }
        let fb = Float(0.7 + 0.28 * p.size)
        let damp = Float(p.damp * 0.4)
        let wet = Float(p.mix * 3)
        let dry = Float(1 - p.mix * 0.5)
        for i in 0..<n {
            let x = (L[i] + R[i]) * 0.015
            var l: Float = 0, r: Float = 0
            for c in 0..<8 {
                l += cL[c].tick(x, fb, damp)
                r += cR[c].tick(x, fb, damp)
            }
            for c in 0..<4 {
                l = aL[c].tick(l)
                r = aR[c].tick(r)
            }
            L[i] = L[i] * dry + l * wet
            R[i] = R[i] * dry + r * wet
        }
    }
}

// ---------------------------------------------------------------- arpeggiator

/// The arpeggiator's sequencer (the web app's arp.ts): which notes to play and when, one per part.
final class Arp {
    struct Key {
        var key = 0
        var vel = 0.0
        var down = false // false: kept going by latch or the sustain pedal
    }

    static let maxKeys = 32
    private let keys = UnsafeMutablePointer<Key>.allocate(capacity: Arp.maxKeys) // in the order they were pressed
    private let sorted = UnsafeMutablePointer<Key>.allocate(capacity: Arp.maxKeys)
    private let order = UnsafeMutablePointer<Int>.allocate(capacity: Arp.maxKeys * 4) // the current shuffle
    private let sounding = UnsafeMutablePointer<Int>.allocate(capacity: Arp.maxKeys)
    private let next = UnsafeMutablePointer<Key>.allocate(capacity: Arp.maxKeys)
    private var count = 0, orderCount = 0, soundingCount = 0, nextCount = 0
    private var step = 0
    private var pos = 0 // where the random walk is
    private var wait = 0.0 // samples to the next step
    private var gate = 0.0 // samples until the current notes end
    private var running = false
    /// Its own generator: the notes it starts draw on the kernel's.
    private var rng = XorShift(s: UInt64.random(in: 1...UInt64.max))

    init() {
        keys.initialize(repeating: Key(), count: Arp.maxKeys)
        sorted.initialize(repeating: Key(), count: Arp.maxKeys)
        next.initialize(repeating: Key(), count: Arp.maxKeys)
        order.initialize(repeating: 0, count: Arp.maxKeys * 4)
        sounding.initialize(repeating: 0, count: Arp.maxKeys)
    }

    deinit { keys.deallocate(); sorted.deallocate(); order.deallocate(); sounding.deallocate(); next.deallocate() }

    func press(_ key: Int, _ vel: Double, latch: Bool) {
        if latch {
            // With latch, the first key after letting go of everything starts a new pattern.
            var anyDown = false
            for i in 0..<count where keys[i].down { anyDown = true }
            if !anyDown { count = 0; running = false }
        }
        for i in 0..<count where keys[i].key == key {
            keys[i].vel = vel
            keys[i].down = true
            return
        }
        guard count < Arp.maxKeys else { return }
        keys[count] = Key(key: key, vel: vel, down: true)
        count += 1
    }

    func release(_ key: Int) {
        for i in 0..<count where keys[i].key == key { keys[i].down = false }
    }

    func clear() {
        count = 0
        silence()
    }

    /// Forget what is sounding (the caller has stopped it) and start from the top next time.
    func silence() {
        soundingCount = 0
        running = false
    }

    /// Move on by one block of n samples. `hold` keeps released keys in the pattern.
    @inline(__always)
    func advance(_ n: Int, _ p: ArpParams, bpm: Double, hold: Bool, sr: Double, play: (Int, Double) -> Void, stop: (Int) -> Void) {
        if !p.on || !hold {
            var w = 0
            for i in 0..<count where keys[i].down {
                keys[w] = keys[i]
                w += 1
            }
            count = w
        }
        if !p.on { return }
        if count == 0 {
            for i in 0..<soundingCount { stop(sounding[i]) }
            silence()
            return
        }
        if !running {
            running = true
            step = 0; pos = 0; wait = 0
        }
        let half = Double(n) / 2
        if p.gate < 1 && soundingCount > 0 && gate < half {
            for i in 0..<soundingCount { stop(sounding[i]) }
            soundingCount = 0
        }
        // Steps land on the nearest block; the remainder carries over, so the tempo never drifts.
        if wait < half {
            let pair = step % 2 == 0 ? p.swing : 1 - p.swing
            let length = 60 / bpm * p.rate.beats * 2 * pair * sr
            pick(p)
            // At full gate the old notes end just after the new ones start, so a legato patch ties them.
            for i in 0..<soundingCount where again(sounding[i]) { stop(sounding[i]) }
            for i in 0..<nextCount { play(next[i].key, next[i].vel) }
            for i in 0..<soundingCount where !again(sounding[i]) { stop(sounding[i]) }
            for i in 0..<nextCount { sounding[i] = next[i].key }
            soundingCount = nextCount
            wait += length
            gate = wait - length * (1 - p.gate)
            step += 1
        }
        wait -= Double(n)
        gate -= Double(n)
    }

    private func again(_ key: Int) -> Bool {
        for i in 0..<nextCount where next[i].key == key { return true }
        return false
    }

    /// Fill `next` with what this step plays.
    private func pick(_ p: ArpParams) {
        for i in 0..<count {
            var j = i
            if p.mode != .played {
                while j > 0 && sorted[j - 1].key > keys[i].key {
                    sorted[j] = sorted[j - 1]
                    j -= 1
                }
            }
            sorted[j] = keys[i]
        }
        nextCount = 0
        let octaves = max(1, min(4, p.octaves))
        if p.mode == .chord {
            for i in 0..<count { add(i, step % octaves) }
        } else {
            let i = index(p.mode, step, count * octaves)
            add(i % count, i / count)
        }
    }

    private func add(_ i: Int, _ octave: Int) {
        var k = sorted[i]
        k.key += 12 * octave
        while k.key > 127 { k.key -= 12 }
        if again(k.key) { return }
        next[nextCount] = k
        nextCount += 1
    }

    /// Outside in: lowest, highest, second lowest, second highest …
    private func converge(_ i: Int, _ n: Int) -> Int { i % 2 == 0 ? i / 2 : n - 1 - (i - 1) / 2 }

    /// There and back over n steps. Without `twice` the end notes play once per pass, not twice.
    private func bounce(_ t: Int, _ n: Int, twice: Bool) -> Int {
        let period = twice ? 2 * n : max(1, 2 * n - 2)
        let x = t % period
        return x < n ? x : (twice ? period - 1 : period) - x
    }

    private func below(_ n: Int) -> Int { min(n - 1, Int(rng.next() * Double(n))) }

    /// Which of the n notes (the held keys, repeated up the octaves) step t plays.
    private func index(_ mode: ArpMode, _ t: Int, _ n: Int) -> Int {
        if n == 1 { return 0 }
        switch mode {
        case .up, .played, .chord: return t % n
        case .down: return n - 1 - t % n
        case .upDown: return bounce(t, n, twice: false)
        case .downUp: return n - 1 - bounce(t, n, twice: false)
        case .upDownRepeat: return bounce(t, n, twice: true)
        case .downUpRepeat: return n - 1 - bounce(t, n, twice: true)
        case .converge: return converge(t % n, n)
        case .diverge: return converge(n - 1 - t % n, n)
        case .conDiverge: return converge(bounce(t, n, twice: false), n)
        case .pinkyUp: return t % 2 == 0 ? (t / 2) % (n - 1) : n - 1
        case .thumbUp: return t % 2 == 0 ? 0 : 1 + ((t - 1) / 2) % (n - 1)
        case .random: return below(n)
        case .shuffle:
            if t % n == 0 || orderCount != n {
                orderCount = n
                for i in 0..<n { order[i] = i }
                var i = n - 1
                while i > 0 {
                    let j = below(i + 1)
                    let x = order[i]
                    order[i] = order[j]
                    order[j] = x
                    i -= 1
                }
            }
            return order[t % n]
        case .walk:
            if t > 0 { pos += rng.next() < 0.5 ? -1 : 1 }
            if pos < 0 { pos = 1 }
            if pos >= n { pos = n - 2 }
            return pos
        }
    }
}

/// Engine-side state of one part slot: its own effects chain and mix bus.
final class PartState {
    let bL: UnsafeMutablePointer<Float>
    let bR: UnsafeMutablePointer<Float>
    let chorus = Chorus()
    let delay: Delay
    let reverb: Reverb
    var asleep = true // no voices and the effect tails have died away
    var quiet = 0 // samples of continuous silence
    var gen = -1
    var shape = -1
    // Mono only: keys that are down, in the order they were pressed.
    private let keys = UnsafeMutablePointer<Int>.allocate(capacity: 256)
    private var keyCount = 0
    var last = -1.0 // the last note played, where the next glide starts (-1: none yet)

    var topKey: Int? { keyCount > 0 ? keys[keyCount - 1] : nil }

    func removeKey(_ key: Int) {
        var w = 0
        for i in 0..<keyCount where keys[i] != key {
            keys[w] = keys[i]
            w += 1
        }
        keyCount = w
    }

    /// A key is one byte and never held twice, so this can't outgrow the buffer.
    func pushKey(_ key: Int) {
        removeKey(key)
        keys[keyCount] = key
        keyCount += 1
    }

    let arp = Arp()
    var arpOn = false

    func clearKeys() {
        keyCount = 0
        last = -1
        arp.clear()
    }

    init(sr: Double) {
        bL = .allocate(capacity: BLOCK)
        bR = .allocate(capacity: BLOCK)
        bL.initialize(repeating: 0, count: BLOCK)
        bR.initialize(repeating: 0, count: BLOCK)
        keys.initialize(repeating: 0, count: 256)
        delay = Delay(sr: sr)
        reverb = Reverb(sr: sr)
    }

    deinit { bL.deallocate(); bR.deallocate(); keys.deallocate() }

    func reset() {
        clearKeys()
        chorus.reset()
        delay.reset()
        reverb.reset()
        asleep = true
        quiet = 0
    }
}

// ---------------------------------------------------------------- the kernel

/// Everything that depends on the sample rate; rebuilt (off the render thread) when it changes.
final class Kernel {
    let sr: Double
    let tL = UnsafeMutablePointer<Double>.allocate(capacity: BLOCK)
    let tR = UnsafeMutablePointer<Double>.allocate(capacity: BLOCK)
    let mL = UnsafeMutablePointer<Float>.allocate(capacity: BLOCK)
    let mR = UnsafeMutablePointer<Float>.allocate(capacity: BLOCK)
    let voices: [Voice] = (0..<MAX_VOICES).map { _ in Voice() }
    let parts: [PartState]
    fileprivate let algos = AlgoTable()
    var rng = XorShift()
    var bend = 0.0 // pitch bend, semitones
    var modWheel = 0.0 // 0..1, adds vibrato on top of each layer's own LFO depth
    var sustain = false
    var clock = 0
    let sleepAfter: Int

    // Preview playback.
    var pvToken = 0
    var pvPos = 0.0
    var pvFrames = 0
    var pvLoop = false

    init(sr: Double) {
        self.sr = sr
        sleepAfter = Int(sr * 2.5)
        parts = (0..<MAX_PARTS).map { _ in PartState(sr: sr) }
        tL.initialize(repeating: 0, count: BLOCK)
        tR.initialize(repeating: 0, count: BLOCK)
        mL.initialize(repeating: 0, count: BLOCK)
        mR.initialize(repeating: 0, count: BLOCK)
    }

    deinit {
        tL.deallocate(); tR.deallocate(); mL.deallocate(); mR.deallocate()
        algos.modCount.deallocate(); algos.mods.deallocate(); algos.carrierCount.deallocate()
        algos.carriers.deallocate(); algos.fb.deallocate()
    }
}

/// The real-time synth. Owns the kernel and the lock-free channels to and from the main thread.
public final class SynthEngineCore: @unchecked Sendable {
    private var kernel: Kernel?
    private let pending = Atomic<UnsafeMutableRawPointer?>(nil)
    private var current: UnsafeMutableRawPointer? // owned by the render thread
    private var snap: DSPSnapshot? // unowned view of `current`, for reading without retain traffic
    private let retired = SPSCRing<UnsafeMutableRawPointer>(capacity: 256)

    /// Notes from the UI's keyboard (main thread).
    public let uiMIDI = SPSCRing<MIDIMessage>(capacity: 512)
    /// Notes from external MIDI (the CoreMIDI thread, in the standalone app).
    public let extMIDI = SPSCRing<MIDIMessage>(capacity: 1024)
    /// What the render thread wants the UI to know.
    public let events = SPSCRing<EngineEvent>(capacity: 1024)

    /// Automatable parameters: 0 master, 1...4 part levels. Written by the main thread or by
    /// host automation on the render thread; a torn read is harmless.
    public let params = UnsafeMutablePointer<Float>.allocate(capacity: 1 + MAX_PARTS)

    /// The last 2048 output frames, for the vectorscope and meters.
    public let scopeL = UnsafeMutablePointer<Float>.allocate(capacity: 2048)
    public let scopeR = UnsafeMutablePointer<Float>.allocate(capacity: 2048)
    public let scopeWrite = Atomic<Int>(0)

    /// The DAW's tempo, written and read on the render thread; 0 when there is none to follow.
    var hostTempo = 0.0

    public private(set) var sampleRate: Double = 0
    private var needsApply = false

    public init() {
        params.initialize(repeating: 0.8, count: 1 + MAX_PARTS)
        params[0] = 1
        scopeL.initialize(repeating: 0, count: 2048)
        scopeR.initialize(repeating: 0, count: 2048)
    }

    deinit {
        if let p = pending.exchange(nil, ordering: .acquiringAndReleasing) { Unmanaged<DSPSnapshot>.fromOpaque(p).release() }
        if let c = current { Unmanaged<DSPSnapshot>.fromOpaque(c).release() }
        collectGarbage()
        params.deallocate(); scopeL.deallocate(); scopeR.deallocate()
    }

    /// Set up for a sample rate. Call while rendering is stopped (allocateRenderResources).
    public func prepare(sampleRate: Double) {
        if kernel?.sr != sampleRate { kernel = Kernel(sr: sampleRate) }
        self.sampleRate = sampleRate
        // A fresh kernel has no part state: make it re-apply the current snapshot.
        if let k = kernel { for ps in k.parts { ps.gen = -1; ps.shape = -1 } }
        needsApply = true
    }

    public func release() {
        kernel = nil
    }

    /// Main thread: hand over a new snapshot. An older one the render thread never picked up is freed here.
    func send(_ s: DSPSnapshot) {
        let p = Unmanaged.passRetained(s).toOpaque()
        if let old = pending.exchange(p, ordering: .acquiringAndReleasing) {
            Unmanaged<DSPSnapshot>.fromOpaque(old).release()
        }
        collectGarbage()
    }

    /// Main thread: free snapshots the render thread has finished with.
    public func collectGarbage() {
        while let r = retired.pop() { Unmanaged<DSPSnapshot>.fromOpaque(r).release() }
    }

    // ------------------------------------------------------------ render thread

    private func adoptPending(_ k: Kernel) {
        guard let p = pending.exchange(nil, ordering: .acquiringAndReleasing) else { return }
        if let c = current, !retired.push(c) {
            // The main thread has stalled for a long time; dropping the reference is the lesser evil.
        }
        current = p
        snap = Unmanaged<DSPSnapshot>.fromOpaque(p).takeUnretainedValue()
        apply(k)
    }

    /// Reconcile voices and effect state with the newly adopted snapshot.
    private func apply(_ k: Kernel) {
        guard let s = snap else { return }
        for slot in 0..<MAX_PARTS {
            let pp = s.parts[slot]
            let ps = k.parts[slot]
            var kill = false
            if !pp.present {
                kill = true
            } else {
                if pp.gen != ps.gen {
                    ps.reset()
                    ps.gen = pp.gen
                    kill = true
                }
                if pp.shape != ps.shape {
                    ps.shape = pp.shape
                    kill = true
                }
            }
            if kill { for v in k.voices where v.slot == slot { v.active = false } }
            if ps.arpOn != pp.arp.on {
                // Hand over cleanly: keys that are down join the pattern, or fall silent when it is switched off.
                ps.arpOn = pp.arp.on
                for v in k.voices where v.active && v.slot == slot { v.release() }
                while let key = ps.topKey { ps.removeKey(key) }
                ps.arp.silence()
            }
        }
    }

    public func handle(_ m: MIDIMessage, external: Bool) {
        guard let k = kernel else { return }
        handle(m, external: external, k)
    }

    private func handle(_ m: MIDIMessage, external: Bool, _ k: Kernel) {
        if m.status >= 0xF0 { return } // clock, active sensing, sysex
        if external { events.push(EngineEvent(kind: .midiActivity, a: 0, b: 0)) }
        let cmd = m.status & 0xF0
        let a = Int(m.data1), b = Int(m.data2)
        if cmd == 0x90 && b > 0 {
            noteOn(a, Double(b) / 127, k)
            events.push(EngineEvent(kind: .noteOn, a: Int32(a), b: Float(b) / 127))
        } else if cmd == 0x80 || cmd == 0x90 {
            noteOff(a, k)
            events.push(EngineEvent(kind: .noteOff, a: Int32(a), b: 0))
        } else if cmd == 0xE0 {
            k.bend = max(-1, Double((b << 7) | a) / 8192 - 1) * BEND_RANGE
        } else if cmd == 0xC0 {
            events.push(EngineEvent(kind: .program, a: Int32(a), b: 0))
        } else if cmd == 0xB0 {
            if a == 1 {
                k.modWheel = Double(b) / 127
            } else if a == 64 {
                k.sustain = b >= 64
                if !k.sustain { for v in k.voices where v.active && v.sustained && !fallBack(v, k) { v.release() } }
            } else if a == 120 || a == 123 {
                for v in k.voices { v.active = false }
                for ps in k.parts { ps.clearKeys() }
                events.push(EngineEvent(kind: .panic, a: 0, b: 0))
            }
        }
    }

    private func noteOff(_ key: Int, _ k: Kernel) {
        for ps in k.parts {
            ps.arp.release(key)
            if !ps.arpOn { ps.removeKey(key) }
        }
        for v in k.voices where v.active && v.held && !v.arp && v.key == key {
            if k.sustain {
                v.held = false
                v.sustained = true
            } else if !fallBack(v, k) {
                v.release()
            }
        }
    }

    /// When a mono voice's key comes up, go back to the latest key still down. False if there is none.
    private func fallBack(_ v: Voice, _ k: Kernel) -> Bool {
        guard let s = snap, v.slot >= 0 else { return false }
        let part = s.parts[v.slot]
        let ps = k.parts[v.slot]
        guard part.mono, let key = ps.topKey else { return false }
        v.key = key
        v.held = true
        v.sustained = false
        let note = clamp(Double(key + part.transpose), 0, 127)
        v.moveTo(note, from: part.glide == 0 ? note : v.pitch)
        ps.last = note
        return true
    }

    /// Play a note on a mono part's sounding voice. False if it has none, so a new voice is needed.
    private func monoNote(_ slot: Int, _ part: PartParams, _ key: Int, _ note: Double, _ vel: Double, _ k: Kernel) -> Bool {
        var newest: Voice?
        for o in k.voices where o.active && o.slot == slot && (newest == nil || o.age > newest!.age) { newest = o }
        guard let v = newest else { return false }
        // Only matters if the part was just switched from poly with notes sounding.
        for o in k.voices where o !== v && o.active && o.slot == slot { o.release() }
        let tied = part.legato && (v.held || v.sustained)
        if !tied { for i in 0..<v.layerCount { v.layers[i].retrigger(vel) } }
        v.moveTo(note, from: part.glide == 0 || (part.legato && !tied) ? note : v.pitch)
        v.key = key
        v.arp = k.parts[slot].arpOn
        v.held = true
        v.sustained = false
        v.age = k.clock
        k.clock += 1
        return true
    }

    private func noteOn(_ key: Int, _ vel: Double, _ k: Kernel) {
        guard let s = snap else { return }
        for i in 0..<s.partCount {
            let slot = s.order[i]
            let part = s.parts[slot]
            if !part.enabled || key < part.lo || key > part.hi { continue }
            let ps = k.parts[slot]
            ps.arp.press(key, vel, latch: ps.arpOn && part.arp.latch)
            if !ps.arpOn { playNote(slot, key, vel, s, k) }
        }
    }

    /// End a note the arpeggiator started.
    private func stopArpNote(_ slot: Int, _ key: Int, _ k: Kernel) {
        k.parts[slot].removeKey(key)
        for v in k.voices where v.active && v.arp && v.held && v.slot == slot && v.key == key && !fallBack(v, k) { v.release() }
    }

    private func playNote(_ slot: Int, _ key: Int, _ vel: Double, _ s: DSPSnapshot, _ k: Kernel) {
        let part = s.parts[slot]
        let ps = k.parts[slot]
        let note = clamp(Double(key + part.transpose), 0, 127)
        let from = part.glide == 0 || ps.last < 0 || (part.mono && part.legato) ? note : ps.last
        ps.last = note
        if part.mono {
            ps.pushKey(key)
            if monoNote(slot, part, key, note, vel, k) { return }
        }
        // Retrigger: let any voice of this part already playing the key fade out.
        for o in k.voices where o.active && o.slot == slot && o.key == key && (o.held || o.sustained) { o.release() }
        var v: Voice? = k.voices.first { !$0.active }
        if v == nil {
            // Steal the oldest released voice, or failing that the oldest voice.
            for o in k.voices {
                if let cur = v {
                    if (!o.held && cur.held) || (o.held == cur.held && o.age < cur.age) { v = o }
                } else {
                    v = o
                }
            }
        }
        guard let voice = v else { return }
        voice.key = key
        voice.slot = slot
        voice.active = true
        voice.arp = ps.arpOn
        voice.held = true
        voice.sustained = false
        voice.age = k.clock
        k.clock += 1
        voice.layerCount = part.layerCount
        for j in 0..<part.layerCount {
            voice.layers[j].start(type: s.layers[slot * MAX_LAYERS + j].type, note: note, vel: vel, rng: &k.rng)
        }
        voice.moveTo(note, from: from)
        ps.asleep = false
        ps.quiet = 0
    }

    /// Process host parameter automation.
    public func setParameter(_ address: Int, _ value: Float) {
        guard address >= 0 && address <= MAX_PARTS else { return }
        params[address] = value
        events.push(EngineEvent(kind: .parameter, a: Int32(address), b: value))
    }

    /// Start of a render cycle: pick up new patches and queued notes.
    public func beginCycle() {
        guard let k = kernel else { return }
        if needsApply {
            needsApply = false
            apply(k)
        }
        adoptPending(k)
        while let m = uiMIDI.pop() { handle(m, external: false, k) }
        while let m = extMIDI.pop() { handle(m, external: true, k) }
    }

    /// Render `frames` frames into outL/outR (overwriting them). Splits into BLOCK-sized pieces.
    public func render(_ outL: UnsafeMutablePointer<Float>, _ outR: UnsafeMutablePointer<Float>, _ frames: Int) {
        guard let k = kernel else {
            outL.update(repeating: 0, count: frames)
            outR.update(repeating: 0, count: frames)
            return
        }
        var done = 0
        while done < frames {
            let n = min(BLOCK, frames - done)
            renderBlock(outL + done, outR + done, n, k)
            done += n
        }
    }

    private func renderBlock(_ oL: UnsafeMutablePointer<Float>, _ oR: UnsafeMutablePointer<Float>, _ n: Int, _ k: Kernel) {
        let mL = k.mL, mR = k.mR
        mL.update(repeating: 0, count: n)
        mR.update(repeating: 0, count: n)

        if let s = snap {
            for i in 0..<s.partCount {
                let slot = s.order[i]
                let part = s.parts[slot]
                let ps = k.parts[slot]
                if !part.enabled { continue }
                ps.arp.advance(n, part.arp, bpm: hostTempo > 0 ? hostTempo : part.arp.bpm, hold: part.arp.latch || k.sustain, sr: k.sr,
                               play: { playNote(slot, $0, $1, s, k) }, stop: { stopArpNote(slot, $0, k) })
                if ps.asleep { continue }
                let bL = ps.bL, bR = ps.bR
                bL.update(repeating: 0, count: n)
                bR.update(repeating: 0, count: n)

                var sounding = false
                for v in k.voices where v.active && v.slot == slot {
                    v.glide(n, mode: part.glide, time: part.glideTime, sr: k.sr)
                    var alive = false
                    for j in 0..<v.layerCount {
                        let lp = s.layers + (slot * MAX_LAYERS + j)
                        if lp.pointee.enabled && v.layers[j].render(lp, s.ops + (slot * MAX_LAYERS + j) * FM_OPS, bL, bR, n, k) { alive = true }
                    }
                    if alive { sounding = true } else { v.active = false }
                }

                ps.chorus.process(bL, bR, n, part.chorus, k.sr)
                ps.delay.process(bL, bR, n, part.delay)
                ps.reverb.process(bL, bR, n, part.reverb)

                // Part level and stereo balance (unity gain on both sides at centre).
                let level = Double(i < MAX_PARTS ? params[1 + i] : Float(part.level))
                let g = level * level * part.master
                let a = (clamp(part.pan, -1, 1) + 1) * QPI
                let gl = Float(cos(a) * 2.0.squareRoot() * g)
                let gr = Float(sin(a) * 2.0.squareRoot() * g)
                var peak: Float = 0
                for j in 0..<n {
                    let l = bL[j], r = bR[j]
                    let m = abs(l) + abs(r)
                    if m > peak { peak = m }
                    mL[j] += l * gl
                    mR[j] += r * gr
                }
                // With no voices left and the effect tails gone, stop running the part until its next note.
                // The silence has to outlast the longest delay time, or a late echo would be cut off.
                if sounding || peak >= SILENCE {
                    ps.quiet = 0
                } else {
                    ps.quiet += n
                    if ps.quiet > k.sleepAfter { ps.asleep = true }
                }
            }
        }

        let g = Double(params[0]) * HEADROOM
        for i in 0..<n {
            oL[i] = Float(tanh(Double(mL[i]) * g))
            oR[i] = Float(tanh(Double(mR[i]) * g))
        }

        renderPreview(oL, oR, n, k)

        var w = scopeWrite.load(ordering: .relaxed)
        for i in 0..<n {
            scopeL[w & 2047] = oL[i]
            scopeR[w & 2047] = oR[i]
            w &+= 1
        }
        scopeWrite.store(w, ordering: .releasing)
    }

    /// A sample on its own, dry, at its original pitch.
    private func renderPreview(_ oL: UnsafeMutablePointer<Float>, _ oR: UnsafeMutablePointer<Float>, _ n: Int, _ k: Kernel) {
        guard let s = snap else { return }
        if s.previewToken != k.pvToken {
            k.pvToken = s.previewToken
            k.pvPos = Double(s.previewFrom)
            k.pvFrames = 0
            // A single-cycle wave is over in a few milliseconds: loop it so there is something to hear.
            k.pvLoop = Double(s.previewTo - s.previewFrom) / s.previewSR < 0.25
        }
        guard k.pvToken != 0, let L = s.previewL, let R = s.previewR, k.pvPos >= 0 else { return }
        let rate = s.previewSR / k.sr
        let a = Double(s.previewFrom), b = Double(s.previewTo)
        for i in 0..<n {
            if k.pvPos >= b - 1 {
                if k.pvLoop && k.pvFrames < Int(k.sr) {
                    k.pvPos = a + (k.pvPos - a).truncatingRemainder(dividingBy: max(1, b - a - 1))
                } else {
                    k.pvPos = -1
                    events.push(EngineEvent(kind: .previewEnded, a: Int32(truncatingIfNeeded: k.pvToken), b: 0))
                    return
                }
            }
            let i0 = Int(k.pvPos)
            let fr = Float(k.pvPos - Double(i0))
            let l = L[i0] + (L[i0 + 1] - L[i0]) * fr
            let r = R[i0] + (R[i0 + 1] - R[i0]) * fr
            oL[i] += l * 0.8
            oR[i] += r * 0.8
            k.pvPos += rate
            k.pvFrames += 1
        }
    }
}
