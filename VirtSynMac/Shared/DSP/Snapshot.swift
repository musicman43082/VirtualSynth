// An immutable, flattened copy of the performance for the render thread.
//
// The main thread builds a new snapshot whenever anything about the sound changes and hands it
// to the kernel through an atomic pointer. Everything in it is plain memory (no Swift arrays or
// strings), so the render thread can read it without allocating or touching reference counts.
// Sample audio is referenced by raw pointer; the snapshot keeps the owning buffers alive.

import Foundation

/// Sample audio in raw memory, safe to read from the render thread while any snapshot holds it.
public final class SampleBuffer: @unchecked Sendable {
    let l: UnsafeMutablePointer<Float>
    let r: UnsafeMutablePointer<Float>
    let length: Int
    let sr: Double

    init(_ s: SampleData) {
        let n = max(1, s.length)
        length = n
        sr = s.sr
        func copy(_ c: [Float]) -> UnsafeMutablePointer<Float> {
            let p = UnsafeMutablePointer<Float>.allocate(capacity: n)
            p.initialize(repeating: 0, count: n)
            c.withUnsafeBufferPointer { if let b = $0.baseAddress { p.update(from: b, count: min(n, $0.count)) } }
            return p
        }
        let left = copy(s.channels[0])
        l = left
        r = s.channels.count > 1 ? copy(s.channels[1]) : left
    }

    deinit {
        if r != l { r.deallocate() }
        l.deallocate()
    }
}

struct LayerParams {
    var type: Int = 0 // 0 analog, 1 fm, 2 sample
    var enabled = false
    var level = 0.0, pan = 0.0, transpose = 0.0, fine = 0.0, velSens = 0.0
    var amp = EnvParams(0, 0, 0, 0)
    var lfoRate = 0.0, lfoPitch = 0.0, lfoFilter = 0.0, lfoPan = 0.0
    // analog (cutoff, res, detune and spread are shared with the other types)
    var wave = 0, pw = 0.5, osc = 1.0, unison = 1
    var detune = 0.0, spread = 0.0, sub = 0.0, noise = 0.0
    var filterType = 0, cutoff = 20000.0, res = 0.0, envAmt = 0.0, keyTrack = 0.0
    var fenv = EnvParams(0, 0, 0, 0)
    // fm
    var algorithm = 0, feedback = 0.0
    // sample
    var smpL: UnsafeMutablePointer<Float>?
    var smpR: UnsafeMutablePointer<Float>?
    var smpLen = 0, smpSR = 44100.0, smpRoot = 60.0
    var loop = false, loopStart = 0.0, loopEnd = 1.0, start = 0.0, width = 1.0
}

struct PartParams {
    var present = false
    var enabled = false
    var level = 0.0, pan = 0.0
    var transpose = 0, lo = 0, hi = 127
    var master = 0.8 // the patch's own volume
    var mono = false, legato = false
    var glide = 0 // 0 off, 1 portamento, 2 glissando
    var glideTime = 0.1 // seconds
    var arp = ArpParams()
    var chorus = ChorusParams()
    var delay = DelayParams()
    var reverb = ReverbParams()
    var layerCount = 0
    /// Changes when a different part takes over this slot: effect tails and voices are reset.
    var gen = 0
    /// Changes when the layer stack changes shape (or the part is off): sounding voices are dropped.
    var shape = 0
}

public final class DSPSnapshot: @unchecked Sendable {
    /// Indexed by slot, not by position in the performance.
    let parts: UnsafeMutablePointer<PartParams>
    /// Slots in performance order; position i is "part i+1" (and AU parameter part level i).
    let order: UnsafeMutablePointer<Int>
    var partCount = 0
    /// [slot * MAX_LAYERS + layer]
    let layers: UnsafeMutablePointer<LayerParams>
    /// [(slot * MAX_LAYERS + layer) * FM_OPS + op]
    let ops: UnsafeMutablePointer<FMOp>
    var master = 1.0

    // Dry audition of one sample.
    var previewToken = 0
    var previewL: UnsafeMutablePointer<Float>?
    var previewR: UnsafeMutablePointer<Float>?
    var previewSR = 44100.0
    var previewFrom = 0, previewTo = 0

    /// Owners of all the sample memory the pointers above refer to.
    var keepAlive: [SampleBuffer] = []

    init() {
        parts = .allocate(capacity: MAX_PARTS)
        parts.initialize(repeating: PartParams(), count: MAX_PARTS)
        order = .allocate(capacity: MAX_PARTS)
        order.initialize(repeating: 0, count: MAX_PARTS)
        layers = .allocate(capacity: MAX_PARTS * MAX_LAYERS)
        layers.initialize(repeating: LayerParams(), count: MAX_PARTS * MAX_LAYERS)
        ops = .allocate(capacity: MAX_PARTS * MAX_LAYERS * FM_OPS)
        ops.initialize(repeating: .silent, count: MAX_PARTS * MAX_LAYERS * FM_OPS)
    }

    deinit {
        parts.deallocate()
        order.deallocate()
        layers.deallocate()
        ops.deallocate()
    }
}

public struct PreviewRequest {
    public var token: Int
    public var buffer: SampleBuffer
    public var from: Int
    public var to: Int
}

/// Builds snapshots on the main thread, keeping each part in the same engine slot (and so the
/// same effect tails) for as long as it exists.
final class SnapshotBuilder {
    private var slotOf: [String: Int] = [:]
    private var gen = [Int](repeating: 0, count: MAX_PARTS)
    private var shapeGen = [Int](repeating: 0, count: MAX_PARTS)
    private var lastShape = [String](repeating: "", count: MAX_PARTS)

    func build(_ perf: Performance, samples: (String) -> (SampleBuffer, Double)?, preview: PreviewRequest?) -> DSPSnapshot {
        let snap = DSPSnapshot()
        snap.master = perf.master
        var keep: [ObjectIdentifier: SampleBuffer] = [:]

        // Keep each surviving part in its slot; new parts take a free one.
        let parts = Array(perf.parts.prefix(MAX_PARTS))
        var next: [String: Int] = [:]
        var used = Set<Int>()
        for p in parts {
            if let s = slotOf[p.id], !used.contains(s) {
                next[p.id] = s
                used.insert(s)
            }
        }
        for p in parts where next[p.id] == nil {
            let s = (0..<MAX_PARTS).first { !used.contains($0) }!
            used.insert(s)
            next[p.id] = s
            gen[s] += 1
            lastShape[s] = ""
        }
        slotOf = next

        snap.partCount = parts.count
        for (i, part) in parts.enumerated() {
            let s = next[part.id]!
            snap.order[i] = s
            let shape = part.patch.layers.map { $0.id + $0.type.rawValue }.joined(separator: "|")
            if shape != lastShape[s] || !part.enabled {
                shapeGen[s] += 1
                lastShape[s] = shape
            }
            let fx = part.patch.fx
            let play = part.patch.play
            snap.parts[s] = PartParams(
                present: true, enabled: part.enabled, level: part.level, pan: part.pan,
                transpose: part.transpose, lo: part.lo, hi: part.hi, master: part.patch.master,
                mono: play.mono, legato: play.legato, glide: play.glide == .off ? 0 : play.glide == .portamento ? 1 : 2, glideTime: play.time, arp: part.patch.arp,
                chorus: fx.chorus, delay: fx.delay, reverb: fx.reverb,
                layerCount: min(MAX_LAYERS, part.patch.layers.count), gen: gen[s], shape: shapeGen[s],
            )
            for (j, layer) in part.patch.layers.prefix(MAX_LAYERS).enumerated() {
                var lp = LayerParams()
                let c = layer.common
                lp.enabled = c.enabled
                lp.level = c.level; lp.pan = c.pan; lp.transpose = c.transpose; lp.fine = c.fine; lp.velSens = c.velSens
                lp.amp = c.amp
                lp.lfoRate = c.lfo.rate; lp.lfoPitch = c.lfo.pitch; lp.lfoFilter = c.lfo.filter; lp.lfoPan = c.lfo.pan
                switch layer {
                case let .analog(a):
                    lp.type = 0
                    lp.wave = a.wave; lp.pw = a.pw; lp.osc = a.osc; lp.unison = a.unison
                    lp.detune = a.detune; lp.spread = a.spread; lp.sub = a.sub; lp.noise = a.noise
                    lp.filterType = a.filterType; lp.cutoff = a.cutoff; lp.res = a.res; lp.envAmt = a.envAmt; lp.keyTrack = a.keyTrack
                    lp.fenv = a.fenv
                case let .fm(f):
                    lp.type = 1
                    lp.algorithm = (0..<FM_ALGOS.count).contains(f.algorithm) ? f.algorithm : 0
                    lp.feedback = f.feedback; lp.detune = f.detune; lp.spread = f.spread
                    for k in 0..<FM_OPS {
                        snap.ops[(s * MAX_LAYERS + j) * FM_OPS + k] = k < f.ops.count ? f.ops[k] : .silent
                    }
                case let .sample(sm):
                    lp.type = 2
                    lp.loop = sm.loop; lp.loopStart = sm.loopStart; lp.loopEnd = sm.loopEnd; lp.start = sm.start
                    lp.width = sm.width; lp.cutoff = sm.cutoff; lp.res = sm.res
                    if let (buf, root) = samples(sm.sampleId) {
                        keep[ObjectIdentifier(buf)] = buf
                        lp.smpL = buf.l; lp.smpR = buf.r; lp.smpLen = buf.length; lp.smpSR = buf.sr; lp.smpRoot = root
                    }
                }
                snap.layers[s * MAX_LAYERS + j] = lp
            }
        }

        if let pv = preview {
            keep[ObjectIdentifier(pv.buffer)] = pv.buffer
            snap.previewToken = pv.token
            snap.previewL = pv.buffer.l
            snap.previewR = pv.buffer.r
            snap.previewSR = pv.buffer.sr
            snap.previewFrom = max(0, min(pv.buffer.length - 1, pv.from))
            snap.previewTo = max(snap.previewFrom + 1, min(pv.buffer.length, pv.to))
        }
        snap.keepAlive = Array(keep.values)
        return snap
    }
}
