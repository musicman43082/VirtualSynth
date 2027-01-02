// Patch model shared by the UI and the DSP engine. Field names and JSON shape match the
// web app's types.ts, so patch files move freely between the two.
//
// Decoding is deliberately forgiving (the port of library.ts's normalize functions):
// missing fields take their defaults, out-of-range values are clamped, unknown keys are ignored.

import Foundation

public struct EnvParams: Codable, Equatable, Hashable, Sendable {
    public var a: Double // attack, seconds
    public var d: Double // decay, seconds
    public var s: Double // sustain, 0..1
    public var r: Double // release, seconds

    public init(_ a: Double, _ d: Double, _ s: Double, _ r: Double) {
        self.a = a; self.d = d; self.s = s; self.r = r
    }

    /// Decode over a set of defaults, keeping any field the JSON leaves out.
    static func decode(_ c: KeyedDecodingContainer<AnyKey>, _ key: String, default d: EnvParams) -> EnvParams {
        guard let n = try? c.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey(key)) else { return d }
        return EnvParams(n.num("a", d.a), n.num("d", d.d), n.num("s", d.s), n.num("r", d.r))
    }
}

public struct LfoParams: Codable, Equatable, Hashable, Sendable {
    public var rate: Double // Hz
    public var pitch: Double // vibrato depth, cents
    public var filter: Double // 0..1 (±4 octaves at 1)
    public var pan: Double // auto-pan depth, 0..1

    public init(rate: Double = 5, pitch: Double = 0, filter: Double = 0, pan: Double = 0) {
        self.rate = rate; self.pitch = pitch; self.filter = filter; self.pan = pan
    }

    static func decode(_ c: KeyedDecodingContainer<AnyKey>, _ key: String, default d: LfoParams) -> LfoParams {
        guard let n = try? c.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey(key)) else { return d }
        return LfoParams(rate: n.num("rate", d.rate), pitch: n.num("pitch", d.pitch), filter: n.num("filter", d.filter), pan: n.num("pan", d.pan))
    }
}

/// Fields every layer type has.
public struct LayerCommon: Equatable, Hashable, Sendable {
    public var id: String = newId()
    public var enabled = true
    public var level = 0.75 // 0..1
    public var pan = 0.0 // -1 (left) .. 1 (right)
    public var transpose = 0.0 // semitones
    public var fine = 0.0 // cents
    public var velSens = 0.5 // 0..1
    public var amp = EnvParams(0.005, 0.3, 0.8, 0.3)
    public var lfo = LfoParams()

    public init() {}

    init(from c: KeyedDecodingContainer<AnyKey>, defaults d: LayerCommon) {
        id = c.str("id") ?? newId()
        enabled = c.bool("enabled", d.enabled)
        level = c.num("level", d.level)
        pan = c.num("pan", d.pan)
        transpose = c.num("transpose", d.transpose)
        fine = c.num("fine", d.fine)
        velSens = c.num("velSens", d.velSens)
        amp = EnvParams.decode(c, "amp", default: d.amp)
        lfo = LfoParams.decode(c, "lfo", default: d.lfo)
    }

    func encode(_ c: inout KeyedEncodingContainer<AnyKey>) throws {
        try c.encode(id, forKey: AnyKey("id"))
        try c.encode(enabled, forKey: AnyKey("enabled"))
        try c.encode(level, forKey: AnyKey("level"))
        try c.encode(pan, forKey: AnyKey("pan"))
        try c.encode(transpose, forKey: AnyKey("transpose"))
        try c.encode(fine, forKey: AnyKey("fine"))
        try c.encode(velSens, forKey: AnyKey("velSens"))
        try c.encode(amp, forKey: AnyKey("amp"))
        try c.encode(lfo, forKey: AnyKey("lfo"))
    }
}

public struct AnalogLayer: Equatable, Hashable, Sendable {
    public var common = LayerCommon()
    public var wave = 0 // 0 saw, 1 pulse, 2 triangle, 3 sine
    public var pw = 0.5 // pulse width 0.05..0.95
    public var osc = 1.0 // main oscillator level (0 leaves only sub/noise)
    public var unison = 3 // 1..7 oscillators
    public var detune = 16.0 // unison detune, cents
    public var spread = 0.8 // unison stereo spread 0..1
    public var sub = 0.0
    public var noise = 0.0
    public var filterType = 0 // 0 low-pass, 1 band-pass, 2 high-pass
    public var cutoff = 2400.0 // Hz
    public var res = 0.2 // 0..1
    public var envAmt = 0.35 // -1..1 (±7 octaves)
    public var keyTrack = 0.5 // 0..1
    public var fenv = EnvParams(0.005, 0.4, 0.3, 0.4)

    public init() {}

    init(from c: KeyedDecodingContainer<AnyKey>) {
        let d = AnalogLayer()
        common = LayerCommon(from: c, defaults: d.common)
        wave = c.int("wave", d.wave)
        pw = c.num("pw", d.pw)
        osc = c.num("osc", d.osc)
        unison = c.int("unison", d.unison)
        detune = c.num("detune", d.detune)
        spread = c.num("spread", d.spread)
        sub = c.num("sub", d.sub)
        noise = c.num("noise", d.noise)
        filterType = c.int("filterType", d.filterType)
        cutoff = c.num("cutoff", d.cutoff)
        res = c.num("res", d.res)
        envAmt = c.num("envAmt", d.envAmt)
        keyTrack = c.num("keyTrack", d.keyTrack)
        fenv = EnvParams.decode(c, "fenv", default: d.fenv)
    }

    func encode(_ c: inout KeyedEncodingContainer<AnyKey>) throws {
        try common.encode(&c)
        for (k, v) in [("wave", Double(wave)), ("pw", pw), ("osc", osc), ("unison", Double(unison)), ("detune", detune), ("spread", spread),
                       ("sub", sub), ("noise", noise), ("filterType", Double(filterType)), ("cutoff", cutoff), ("res", res),
                       ("envAmt", envAmt), ("keyTrack", keyTrack)] {
            try c.encodeNumber(v, forKey: AnyKey(k))
        }
        try c.encode(fenv, forKey: AnyKey("fenv"))
    }
}

public struct FMOp: Codable, Equatable, Hashable, Sendable {
    public var ratio: Double
    public var level: Double
    public var env: EnvParams

    public init(ratio: Double, level: Double, env: EnvParams) {
        self.ratio = ratio; self.level = level; self.env = env
    }

    static let silent = FMOp(ratio: 1, level: 0, env: EnvParams(0.002, 0.3, 0, 0.3))
}

public struct FMLayer: Equatable, Hashable, Sendable {
    public var common: LayerCommon = {
        var c = LayerCommon()
        c.amp = EnvParams(0.002, 0.3, 1, 0.35)
        return c
    }()
    public var algorithm = 3 // index into FM_ALGOS
    public var feedback = 0.15 // self-feedback of the algorithm's feedback operator, 0..1
    public var detune = 5.0 // cents between the left and right operator stacks (0 = mono)
    public var spread = 0.7 // stereo spread of the two stacks 0..1
    public var ops: [FMOp] = [ // always FM_OPS (6)
        FMOp(ratio: 1, level: 0.9, env: EnvParams(0.002, 1.8, 0, 0.3)),
        FMOp(ratio: 14, level: 0.4, env: EnvParams(0.002, 0.1, 0, 0.2)),
        FMOp(ratio: 1, level: 0.8, env: EnvParams(0.002, 2.4, 0, 0.3)),
        FMOp(ratio: 1, level: 0.5, env: EnvParams(0.002, 1.2, 0, 0.3)),
        FMOp(ratio: 1, level: 0.75, env: EnvParams(0.002, 2.0, 0, 0.3)),
        FMOp(ratio: 1, level: 0.45, env: EnvParams(0.002, 0.8, 0, 0.3)),
    ]

    public init() {}

    // Closest six-operator algorithm for each of the original four-operator ones.
    private static let legacyAlgo = [2, 5, 4, 3, 9, 12, 7, 13]

    init(from c: KeyedDecodingContainer<AnyKey>) {
        let d = FMLayer()
        common = LayerCommon(from: c, defaults: d.common)
        feedback = c.num("feedback", d.feedback)
        detune = c.num("detune", d.detune)
        spread = c.num("spread", d.spread)
        var rawCount = 0
        var list: [FMOp] = []
        if var arr = try? c.nestedUnkeyedContainer(forKey: AnyKey("ops")) {
            rawCount = arr.count ?? 0
            while !arr.isAtEnd && list.count < FM_OPS {
                let s = FMOp.silent
                if let o = try? arr.nestedContainer(keyedBy: AnyKey.self) {
                    list.append(FMOp(ratio: o.num("ratio", s.ratio), level: o.num("level", s.level), env: EnvParams.decode(o, "env", default: s.env)))
                } else {
                    _ = try? arr.decode(AnyDecodable.self)
                    list.append(s)
                }
            }
        }
        while list.count < FM_OPS { list.append(.silent) }
        ops = list
        var alg = c.int("algorithm", d.algorithm)
        if rawCount == 4 { alg = (0..<Self.legacyAlgo.count).contains(alg) ? Self.legacyAlgo[alg] : 3 }
        if !(0..<FM_ALGOS.count).contains(alg) { alg = 0 }
        algorithm = alg
    }

    func encode(_ c: inout KeyedEncodingContainer<AnyKey>) throws {
        try common.encode(&c)
        try c.encodeNumber(Double(algorithm), forKey: AnyKey("algorithm"))
        try c.encode(feedback, forKey: AnyKey("feedback"))
        try c.encode(detune, forKey: AnyKey("detune"))
        try c.encode(spread, forKey: AnyKey("spread"))
        try c.encode(ops, forKey: AnyKey("ops"))
    }
}

public struct SampleLayer: Equatable, Hashable, Sendable {
    public var common: LayerCommon = {
        var c = LayerCommon()
        c.amp = EnvParams(0.08, 0.3, 1, 0.6)
        return c
    }()
    public var sampleId = "choir"
    public var loop = true
    public var loopStart = 0.0 // 0..1 of sample length
    public var loopEnd = 1.0 // 0..1 of sample length
    public var start = 0.0 // 0..1 of sample length
    public var width = 1.0 // stereo width, 0 mono .. 1 as recorded .. 2 extra wide
    public var cutoff = 20000.0 // Hz, low-pass
    public var res = 0.0

    public init() {}

    init(from c: KeyedDecodingContainer<AnyKey>) {
        let d = SampleLayer()
        common = LayerCommon(from: c, defaults: d.common)
        sampleId = c.str("sampleId") ?? d.sampleId
        loop = c.bool("loop", d.loop)
        loopStart = c.num("loopStart", d.loopStart)
        loopEnd = c.num("loopEnd", d.loopEnd)
        start = c.num("start", d.start)
        width = c.num("width", d.width)
        cutoff = c.num("cutoff", d.cutoff)
        res = c.num("res", d.res)
    }

    func encode(_ c: inout KeyedEncodingContainer<AnyKey>) throws {
        try common.encode(&c)
        try c.encode(sampleId, forKey: AnyKey("sampleId"))
        try c.encode(loop, forKey: AnyKey("loop"))
        for (k, v) in [("loopStart", loopStart), ("loopEnd", loopEnd), ("start", start), ("width", width), ("cutoff", cutoff), ("res", res)] {
            try c.encode(v, forKey: AnyKey(k))
        }
    }
}

public enum LayerType: String, CaseIterable, Sendable {
    case analog, fm, sample

    public var label: String {
        switch self {
        case .analog: "Analog"
        case .fm: "FM"
        case .sample: "Sample"
        }
    }
}

public enum Layer: Codable, Equatable, Hashable, Sendable, Identifiable {
    case analog(AnalogLayer)
    case fm(FMLayer)
    case sample(SampleLayer)

    public var type: LayerType {
        switch self {
        case .analog: .analog
        case .fm: .fm
        case .sample: .sample
        }
    }

    public var common: LayerCommon {
        get {
            switch self {
            case let .analog(l): l.common
            case let .fm(l): l.common
            case let .sample(l): l.common
            }
        }
        set {
            switch self {
            case var .analog(l): l.common = newValue; self = .analog(l)
            case var .fm(l): l.common = newValue; self = .fm(l)
            case var .sample(l): l.common = newValue; self = .sample(l)
            }
        }
    }

    public var id: String { common.id }

    public static func make(_ type: LayerType) -> Layer {
        switch type {
        case .analog: .analog(AnalogLayer())
        case .fm: .fm(FMLayer())
        case .sample: .sample(SampleLayer())
        }
    }

    /// Returns nil for anything that isn't a recognisable layer (the caller drops it).
    static func normalize(_ c: KeyedDecodingContainer<AnyKey>) -> Layer? {
        switch c.str("type") {
        case "analog": .analog(AnalogLayer(from: c))
        case "fm": .fm(FMLayer(from: c))
        case "sample": .sample(SampleLayer(from: c))
        default: nil
        }
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyKey.self)
        guard let l = Layer.normalize(c) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "not a layer"))
        }
        self = l
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: AnyKey.self)
        try c.encode(type.rawValue, forKey: AnyKey("type"))
        switch self {
        case let .analog(l): try l.encode(&c)
        case let .fm(l): try l.encode(&c)
        case let .sample(l): try l.encode(&c)
        }
    }
}

public struct ChorusParams: Codable, Equatable, Hashable, Sendable {
    public var mix = 0.0, rate = 0.6, depth = 0.5
}

public struct DelayParams: Codable, Equatable, Hashable, Sendable {
    public var mix = 0.0, time = 0.36, feedback = 0.4
    public var pingPong = true
}

public struct ReverbParams: Codable, Equatable, Hashable, Sendable {
    public var mix = 0.2, size = 0.6, damp = 0.4
}

public struct Fx: Codable, Equatable, Hashable, Sendable {
    public var chorus = ChorusParams()
    public var delay = DelayParams()
    public var reverb = ReverbParams()

    public init() {}

    static func decode(_ c: KeyedDecodingContainer<AnyKey>) -> Fx {
        var fx = Fx()
        if let n = try? c.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("chorus")) {
            fx.chorus = ChorusParams(mix: n.num("mix", 0), rate: n.num("rate", 0.6), depth: n.num("depth", 0.5))
        }
        if let n = try? c.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("delay")) {
            fx.delay = DelayParams(mix: n.num("mix", 0), time: n.num("time", 0.36), feedback: n.num("feedback", 0.4), pingPong: n.bool("pingPong", true))
        }
        if let n = try? c.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("reverb")) {
            fx.reverb = ReverbParams(mix: n.num("mix", 0.2), size: n.num("size", 0.6), damp: n.num("damp", 0.4))
        }
        return fx
    }
}

public enum Glide: String, Codable, Sendable {
    case off, portamento, glissando
}

/// How a patch responds to the keys.
public struct PlayParams: Codable, Equatable, Hashable, Sendable {
    public var mono = false // one note at a time, last key pressed wins
    public var legato = false // mono only: overlapping notes don't restart the envelopes, and only they glide
    public var glide = Glide.off // portamento slides smoothly, glissando steps through the semitones
    public var time = 0.1 // seconds to travel between two notes, whatever the distance

    public init() {}

    /// Patches saved before mono and glide existed have no play settings: they stay polyphonic.
    static func decode(_ c: KeyedDecodingContainer<AnyKey>) -> PlayParams {
        var p = PlayParams()
        guard let n = try? c.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("play")) else { return p }
        p.mono = n.bool("mono", false)
        p.legato = n.bool("legato", false)
        p.glide = n.str("glide").flatMap(Glide.init(rawValue:)) ?? .off
        p.time = clampNum(n.num("time", p.time), 0.01, 2)
        return p
    }
}

public enum ArpMode: String, Codable, CaseIterable, Sendable {
    case up, down, upDown, downUp, upDownRepeat, downUpRepeat, converge, diverge, conDiverge
    case pinkyUp, thumbUp, played, chord, random, shuffle, walk

    public var label: String {
        switch self {
        case .up: "Up"
        case .down: "Down"
        case .upDown: "Up-down"
        case .downUp: "Down-up"
        case .upDownRepeat: "Up-down, repeat ends"
        case .downUpRepeat: "Down-up, repeat ends"
        case .converge: "Outside in"
        case .diverge: "Inside out"
        case .conDiverge: "Outside in and back"
        case .pinkyUp: "Pinky (top note between)"
        case .thumbUp: "Thumb (low note between)"
        case .played: "As played"
        case .chord: "Chord"
        case .random: "Random"
        case .shuffle: "Random, each note once"
        case .walk: "Random walk"
        }
    }
}

public enum ArpRate: String, Codable, CaseIterable, Sendable {
    case half = "1/2", quarter = "1/4", quarterT = "1/4T", eighth = "1/8", eighthT = "1/8T"
    case sixteenth = "1/16", sixteenthT = "1/16T", thirtySecond = "1/32"

    /// Length of a step in quarter notes.
    public var beats: Double {
        switch self {
        case .half: 2
        case .quarter: 1
        case .quarterT: 2.0 / 3
        case .eighth: 0.5
        case .eighthT: 1.0 / 3
        case .sixteenth: 0.25
        case .sixteenthT: 1.0 / 6
        case .thirtySecond: 0.125
        }
    }

    public var label: String { rawValue.replacingOccurrences(of: "T", with: " triplet") }
}

public struct ArpParams: Codable, Equatable, Hashable, Sendable {
    public var on = false
    public var mode = ArpMode.up
    public var rate = ArpRate.sixteenth
    public var octaves = 1 // 1...4
    public var bpm = 120.0 // 40...240; the Audio Unit follows its host's tempo instead
    public var gate = 0.6 // 0.05...1, how much of each step sounds
    public var swing = 0.5 // 0.5 (straight) ... 0.75, the first step's share of each pair
    public var latch = false // keep playing after the keys are released

    public init() {}

    static func decode(_ c: KeyedDecodingContainer<AnyKey>) -> ArpParams {
        var p = ArpParams()
        guard let n = try? c.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("arp")) else { return p }
        p.on = n.bool("on", false)
        p.mode = n.str("mode").flatMap(ArpMode.init(rawValue:)) ?? p.mode
        p.rate = n.str("rate").flatMap(ArpRate.init(rawValue:)) ?? p.rate
        p.octaves = Int(clampNum(n.num("octaves", 1), 1, 4).rounded())
        p.bpm = clampNum(n.num("bpm", p.bpm), 40, 240)
        p.gate = clampNum(n.num("gate", p.gate), 0.05, 1)
        p.swing = clampNum(n.num("swing", p.swing), 0.5, 0.75)
        p.latch = n.bool("latch", false)
        return p
    }
}

public struct Patch: Codable, Equatable, Hashable, Sendable {
    public var name: String
    public var category: String?
    public var master: Double
    public var play: PlayParams
    public var arp: ArpParams
    public var layers: [Layer]
    public var fx: Fx

    public init(name: String, category: String? = nil, master: Double = 0.8, play: PlayParams = PlayParams(), arp: ArpParams = ArpParams(), layers: [Layer], fx: Fx = Fx()) {
        self.name = name; self.category = category; self.master = master; self.play = play; self.arp = arp; self.layers = layers; self.fx = fx
    }

    /// Port of normalizePatch: validate an untrusted patch object and fill in anything missing.
    static func normalize(_ c: KeyedDecodingContainer<AnyKey>) -> Patch? {
        guard var arr = try? c.nestedUnkeyedContainer(forKey: AnyKey("layers")) else { return nil }
        var layers: [Layer] = []
        while !arr.isAtEnd {
            if let lc = try? arr.nestedContainer(keyedBy: AnyKey.self) {
                if let l = Layer.normalize(lc), layers.count < MAX_LAYERS { layers.append(l) }
            } else {
                _ = try? arr.decode(AnyDecodable.self)
            }
        }
        let fx = (try? c.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("fx"))).map(Fx.decode) ?? Fx()
        return Patch(
            name: cleanName(c.str("name")),
            category: c.str("category"),
            master: c.has("master") ? min(1, max(0, c.num("master", 0.8))) : 0.8,
            play: PlayParams.decode(c),
            arp: ArpParams.decode(c),
            layers: layers,
            fx: fx,
        )
    }

    public init(from decoder: Decoder) throws {
        guard let p = Patch.normalize(try decoder.container(keyedBy: AnyKey.self)) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "not a patch"))
        }
        self = p
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: AnyKey.self)
        try c.encode(name, forKey: AnyKey("name"))
        try c.encodeIfPresent(category, forKey: AnyKey("category"))
        try c.encode(master, forKey: AnyKey("master"))
        try c.encode(play, forKey: AnyKey("play"))
        try c.encode(arp, forKey: AnyKey("arp"))
        try c.encode(layers, forKey: AnyKey("layers"))
        try c.encode(fx, forKey: AnyKey("fx"))
    }

    /// Deep copy with fresh layer ids, so a loaded patch never shares identity with the library copy.
    public func cloned() -> Patch {
        var c = self
        for i in c.layers.indices { c.layers[i].common.id = newId() }
        return c
    }
}

/// One patch inside a performance, with its own mix position and keyboard zone.
public struct Part: Codable, Equatable, Hashable, Sendable, Identifiable {
    public var id: String = newId()
    public var enabled = true
    public var level = 0.8 // 0..1
    public var pan = 0.0 // -1..1, a stereo balance applied after the patch's effects
    public var transpose = 0 // semitones
    public var lo = 0 // lowest MIDI note that plays this part
    public var hi = 127 // highest MIDI note that plays this part
    public var patch: Patch

    public init(patch: Patch) {
        self.patch = patch
    }

    static func normalize(_ c: KeyedDecodingContainer<AnyKey>) -> Part? {
        guard let pc = try? c.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("patch")), let patch = Patch.normalize(pc) else { return nil }
        var p = Part(patch: patch)
        p.id = c.str("id") ?? newId()
        p.enabled = c.bool("enabled", true)
        p.level = clampNum(c.num("level", 0.8), 0, 1)
        p.pan = clampNum(c.num("pan", 0), -1, 1)
        p.transpose = Int(clampNum(c.num("transpose", 0), -36, 36).rounded())
        p.lo = Int(clampNum(c.num("lo", 0), 0, 127).rounded())
        p.hi = max(p.lo, Int(clampNum(c.num("hi", 127), 0, 127).rounded()))
        return p
    }

    public init(from decoder: Decoder) throws {
        guard let p = Part.normalize(try decoder.container(keyedBy: AnyKey.self)) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "not a part"))
        }
        self = p
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: AnyKey.self)
        try c.encode(id, forKey: AnyKey("id"))
        try c.encode(enabled, forKey: AnyKey("enabled"))
        try c.encode(level, forKey: AnyKey("level"))
        try c.encode(pan, forKey: AnyKey("pan"))
        try c.encode(transpose, forKey: AnyKey("transpose"))
        try c.encode(lo, forKey: AnyKey("lo"))
        try c.encode(hi, forKey: AnyKey("hi"))
        try c.encode(patch, forKey: AnyKey("patch"))
    }
}

/// A group of patches played together: layered where their zones overlap, split where they don't.
public struct Performance: Codable, Equatable, Hashable, Sendable {
    public var name: String
    public var category: String?
    public var master: Double
    public var parts: [Part]

    public init(name: String, category: String? = nil, master: Double = 1, parts: [Part]) {
        self.name = name; self.category = category; self.master = master; self.parts = parts
    }

    /// A performance that plays one patch across the whole keyboard.
    public static func single(_ patch: Patch) -> Performance {
        Performance(name: patch.name, master: 1, parts: [Part(patch: patch)])
    }

    static func normalize(_ c: KeyedDecodingContainer<AnyKey>) -> Performance? {
        guard var arr = try? c.nestedUnkeyedContainer(forKey: AnyKey("parts")) else { return nil }
        var parts: [Part] = []
        var seen = 0
        while !arr.isAtEnd && seen < MAX_PARTS {
            seen += 1
            if let pc = try? arr.nestedContainer(keyedBy: AnyKey.self) {
                if let p = Part.normalize(pc) { parts.append(p) }
            } else {
                _ = try? arr.decode(AnyDecodable.self)
            }
        }
        guard !parts.isEmpty else { return nil }
        return Performance(name: cleanName(c.str("name")), category: c.str("category"), master: clampNum(c.num("master", 1), 0, 1), parts: parts)
    }

    public init(from decoder: Decoder) throws {
        guard let p = Performance.normalize(try decoder.container(keyedBy: AnyKey.self)) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "not a performance"))
        }
        self = p
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: AnyKey.self)
        try c.encode(name, forKey: AnyKey("name"))
        try c.encodeIfPresent(category, forKey: AnyKey("category"))
        try c.encode(master, forKey: AnyKey("master"))
        try c.encode(parts, forKey: AnyKey("parts"))
    }

    /// Deep copy with fresh part and layer ids.
    public func cloned() -> Performance {
        var c = self
        for i in c.parts.indices {
            c.parts[i].id = newId()
            c.parts[i].patch = c.parts[i].patch.cloned()
        }
        return c
    }
}

public let MAX_PARTS = 4
public let MAX_LAYERS = 8
public let FM_OPS = 6

/// FM algorithms. Operators are indexed 0..5 (shown as 1..6 in the UI).
/// mods[i] lists the operators that phase-modulate operator i; a modulator always has a
/// higher index than its target, so the engine evaluates 5 → 0. fb is the operator with the
/// self-feedback loop. pos is the [column, row] of each operator in the diagram (row 0 = carriers).
public struct FMAlgo: Sendable {
    public let mods: [[Int]]
    public let carriers: [Int]
    public let fb: Int
    public let pos: [(Double, Double)]
}

public let FM_ALGOS: [FMAlgo] = [
    FMAlgo(mods: [[1], [2], [3], [4], [5], []], carriers: [0], fb: 5, pos: [(0, 0), (0, 1), (0, 2), (0, 3), (0, 4), (0, 5)]),
    FMAlgo(mods: [[1], [], [3], [4], [5], []], carriers: [0, 2], fb: 5, pos: [(0, 0), (0, 1), (1, 0), (1, 1), (1, 2), (1, 3)]),
    FMAlgo(mods: [[1], [2], [], [4], [5], []], carriers: [0, 3], fb: 5, pos: [(0, 0), (0, 1), (0, 2), (1, 0), (1, 1), (1, 2)]),
    FMAlgo(mods: [[1], [], [3], [], [5], []], carriers: [0, 2, 4], fb: 5, pos: [(0, 0), (0, 1), (1, 0), (1, 1), (2, 0), (2, 1)]),
    FMAlgo(mods: [[1], [], [3, 4], [], [5], []], carriers: [0, 2], fb: 5, pos: [(0, 0), (0, 1), (1.5, 0), (1, 1), (2, 1), (2, 2)]),
    FMAlgo(mods: [[1], [], [3], [4, 5], [], []], carriers: [0, 2], fb: 5, pos: [(0, 0), (0, 1), (1.5, 0), (1.5, 1), (1, 2), (2, 2)]),
    FMAlgo(mods: [[1, 2, 4], [], [3], [], [5], []], carriers: [0], fb: 5, pos: [(1, 0), (0, 1), (1, 1), (1, 2), (2, 1), (2, 2)]),
    FMAlgo(mods: [[1, 2, 3], [], [], [4], [5], []], carriers: [0], fb: 5, pos: [(1, 0), (0, 1), (1, 1), (2, 1), (2, 2), (2, 3)]),
    FMAlgo(mods: [[1], [2], [], [5], [5], []], carriers: [0, 3, 4], fb: 5, pos: [(0, 0), (0, 1), (0, 2), (1, 0), (2, 0), (1.5, 1)]),
    FMAlgo(mods: [[1], [], [5], [5], [5], []], carriers: [0, 2, 3, 4], fb: 5, pos: [(0, 0), (0, 1), (1, 0), (2, 0), (3, 0), (2, 1)]),
    FMAlgo(mods: [[], [2], [], [5], [5], []], carriers: [0, 1, 3, 4], fb: 5, pos: [(0, 0), (1, 0), (1, 1), (2, 0), (3, 0), (2.5, 1)]),
    FMAlgo(mods: [[1], [], [3], [4], [], []], carriers: [0, 2, 5], fb: 4, pos: [(0, 0), (0, 1), (1, 0), (1, 1), (1, 2), (2, 0)]),
    FMAlgo(mods: [[], [], [3], [], [5], []], carriers: [0, 1, 2, 4], fb: 5, pos: [(0, 0), (1, 0), (2, 0), (2, 1), (3, 0), (3, 1)]),
    FMAlgo(mods: [[], [], [], [], [5], []], carriers: [0, 1, 2, 3, 4], fb: 5, pos: [(0, 0), (1, 0), (2, 0), (3, 0), (4, 0), (4, 1)]),
    FMAlgo(mods: [[1, 2, 3, 4, 5], [], [], [], [], []], carriers: [0], fb: 5, pos: [(2, 0), (0, 1), (1, 1), (2, 1), (3, 1), (4, 1)]),
    FMAlgo(mods: [[], [], [], [], [], []], carriers: [0, 1, 2, 3, 4, 5], fb: 5, pos: [(0, 0), (1, 0), (2, 0), (3, 0), (4, 0), (5, 0)]),
]

private let idLock = NSLock()
nonisolated(unsafe) private var idCounter = 0

/// Same shape as the web app's ids: "L" + base-36 milliseconds + a counter.
public func newId() -> String {
    idLock.lock()
    defer { idLock.unlock() }
    idCounter += 1
    let ms = Int(Date().timeIntervalSince1970 * 1000)
    return "L\(String(ms, radix: 36))\(idCounter)"
}

func clampNum(_ v: Double, _ lo: Double, _ hi: Double) -> Double { v.isFinite ? min(hi, max(lo, v)) : lo }

func cleanName(_ s: String?) -> String {
    let t = (s ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    return t.isEmpty ? "Untitled" : String(t.prefix(60))
}

// ---------------------------------------------------------------- lenient decoding helpers

struct AnyKey: CodingKey, Hashable {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ s: String) { stringValue = s }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { nil }
}

/// Swallows one JSON value of any type, to step past junk in an array.
struct AnyDecodable: Decodable {
    init(from decoder: Decoder) throws {}
}

extension KeyedDecodingContainer where K == AnyKey {
    func has(_ k: String) -> Bool { contains(AnyKey(k)) }

    func num(_ k: String, _ d: Double) -> Double {
        if let v = try? decodeIfPresent(Double.self, forKey: AnyKey(k)), v.isFinite { return v }
        return d
    }

    func int(_ k: String, _ d: Int) -> Int {
        if let v = try? decodeIfPresent(Double.self, forKey: AnyKey(k)), v.isFinite { return Int(v.rounded()) }
        return d
    }

    func bool(_ k: String, _ d: Bool) -> Bool {
        (try? decodeIfPresent(Bool.self, forKey: AnyKey(k))) ?? d
    }

    func str(_ k: String) -> String? {
        (try? decodeIfPresent(String.self, forKey: AnyKey(k))) ?? nil
    }
}

extension KeyedEncodingContainer where K == AnyKey {
    /// Integral values are written without a fraction (12, not 12.0), as JavaScript would.
    mutating func encodeNumber(_ v: Double, forKey k: AnyKey) throws {
        if v == v.rounded(), abs(v) < 1e15 { try encode(Int(v), forKey: k) } else { try encode(v, forKey: k) }
    }
}
