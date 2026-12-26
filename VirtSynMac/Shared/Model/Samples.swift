// Sample audio: the built-in "digital" samples (synthesised at load, so the app ships no audio
// files), the user's own samples on disk, decoding audio files, cleaning up microphone takes,
// pitch detection and destructive edits. Port of samples.ts, sampleStore.ts, recording.ts and sampleEdit.ts.

import AVFoundation
import Foundation

public final class SampleData: @unchecked Sendable {
    public let id: String
    public var name: String
    /// 1 (mono) or 2 (stereo) channels of equal length.
    public var channels: [[Float]]
    public let sr: Double
    /// MIDI note the sample sounds at when played at its own rate (may be fractional).
    public var root: Double
    /// Sensible default for the layer's loop switch.
    public let loop: Bool
    public let builtin: Bool

    public init(id: String, name: String, channels: [[Float]], sr: Double, root: Double, loop: Bool, builtin: Bool) {
        self.id = id; self.name = name; self.channels = channels; self.sr = sr; self.root = root; self.loop = loop; self.builtin = builtin
    }

    public var length: Int { channels.first?.count ?? 0 }
    public var seconds: Double { Double(length) / sr }
}

// ---------------------------------------------------------------- built-ins

private let TAU = Double.pi * 2
func hzToNote(_ f: Double) -> Double { 69 + 12 * log2(f / 440) }

/// mulberry32, the same seeded generator the web app uses, so the built-ins sound identical.
private struct Rng {
    var a: UInt32
    init(_ seed: UInt32) { a = seed }
    mutating func next() -> Double {
        a = a &+ 0x6D2B_79F5
        var t = a
        t = (t ^ (t >> 15)) &* (t | 1)
        t ^= t &+ ((t ^ (t >> 7)) &* (t | 61))
        return Double(t ^ (t >> 14)) / 4_294_967_296
    }
}

private func normalize(_ chs: inout [[Float]], peak: Float = 0.9) {
    var mx: Float = 0
    for c in chs { for v in c { mx = max(mx, abs(v)) } }
    guard mx > 0 else { return }
    let g = peak / mx
    for i in chs.indices { for j in chs[i].indices { chs[i][j] *= g } }
}

private func fadeOut(_ chs: inout [[Float]], _ samples: Int) {
    for c in chs.indices {
        let n = chs[c].count
        for i in 0..<min(samples, n) { chs[c][n - 1 - i] *= Float(i) / Float(samples) }
    }
}

/// Seamlessly looping pad: every partial sits on an exact FFT bin of the buffer, smeared over
/// neighbouring bins with random phases. Left and right get independent phases.
private func pad(_ id: String, _ name: String, _ seed: UInt32, _ amp: (Int, Double) -> Double) -> SampleData {
    let N = 32768
    let sr = 44100.0
    let k0 = 82 // fundamental bin → ~110.4 Hz
    let f0 = Double(k0) * sr / Double(N)
    var rand = Rng(seed)
    let smear = [0.25, 0.6, 1, 0.6, 0.25]
    var channels = [[Float]](repeating: [Float](repeating: 0, count: N), count: 2)
    var buf = [Double](repeating: 0, count: N)
    for ch in 0..<2 {
        for i in 0..<N { buf[i] = 0 }
        var h = 1
        while Double(h) * f0 < 10000 {
            let a = amp(h, Double(h) * f0)
            if a >= 0.002 {
                for dk in -2...2 {
                    let w = TAU * Double(k0 * h + dk) / Double(N)
                    let cw = cos(w), sw = sin(w)
                    let ph = rand.next() * TAU
                    var c = cos(ph) * a * smear[dk + 2]
                    var s = sin(ph) * a * smear[dk + 2]
                    buf.withUnsafeMutableBufferPointer { b in
                        for i in 0..<N {
                            b[i] += s
                            let nc = c * cw - s * sw
                            s = s * cw + c * sw
                            c = nc
                        }
                    }
                }
            }
            h += 1
        }
        channels[ch] = buf.map { Float($0) }
    }
    normalize(&channels)
    return SampleData(id: id, name: name, channels: channels, sr: sr, root: hzToNote(f0), loop: true, builtin: true)
}

private func choir() -> SampleData {
    let formants: [(Double, Double, Double)] = [(600, 90, 1), (1040, 110, 0.45), (2250, 160, 0.35), (2750, 200, 0.2)]
    return pad("choir", "Choir Pad", 11) { h, f in
        var g = 0.01
        for (fc, bw, gain) in formants { g += gain * exp(-pow((f - fc) / bw, 2)) }
        return g / sqrt(Double(h))
    }
}

private func glass() -> SampleData {
    pad("glass", "Glass Pad", 29) { h, f in
        let odd = h % 2 == 1 ? 1.0 : 0.2
        return (odd / pow(Double(h), 1.1)) * (1 + 2.5 * exp(-pow((f - 3200) / 1300, 2)))
    }
}

private func bell() -> SampleData {
    let sr = 44100.0
    let n = Int(sr * 3.2)
    let f0 = 440.0
    let ratios = [0.5, 1, 1.183, 1.506, 2, 2.514, 2.662, 3.011, 4.166, 5.433, 6.796]
    var rand = Rng(7)
    var L = [Double](repeating: 0, count: n)
    var R = [Double](repeating: 0, count: n)
    for (idx, ratio) in ratios.enumerated() {
        let w = TAU * f0 * ratio / sr
        let decay = exp(-1 / ((2.6 / pow(ratio, 0.9)) * sr * 0.3))
        let a = 1 / pow(Double(idx + 1), 0.6)
        let pan = idx < 2 ? 0 : rand.next() * 1.6 - 0.8
        let gl = cos((pan + 1) * .pi / 4)
        let gr = sin((pan + 1) * .pi / 4)
        let ph = rand.next() * TAU
        var e = a
        for i in 0..<n {
            let x = sin(w * Double(i) + ph) * e * min(1, Double(i) / 40)
            L[i] += x * gl
            R[i] += x * gr
            e *= decay
        }
    }
    var channels = [L.map { Float($0) }, R.map { Float($0) }]
    normalize(&channels)
    fadeOut(&channels, 2000)
    return SampleData(id: "bell", name: "Digital Bell", channels: channels, sr: sr, root: 69, loop: false, builtin: true)
}

private func pluck() -> SampleData {
    // Karplus-Strong string, one independently excited string per channel.
    let sr = 44100.0
    let n = Int(sr * 2.5)
    let period = 200
    var channels: [[Float]] = [3, 5].map { (seed: UInt32) in
        var rand = Rng(seed)
        var line = [Double](repeating: 0, count: period)
        var lp = 0.0
        for i in 0..<period {
            lp += (rand.next() * 2 - 1 - lp) * 0.5
            line[i] = lp
        }
        var out = [Float](repeating: 0, count: n)
        var idx = 0
        for i in 0..<n {
            let next = idx + 1 == period ? 0 : idx + 1
            let y = line[idx]
            line[idx] = (y + line[next]) * 0.5 * 0.997
            out[i] = Float(y)
            idx = next
        }
        return out
    }
    normalize(&channels)
    fadeOut(&channels, 2000)
    return SampleData(id: "pluck", name: "Plucked String", channels: channels, sr: sr, root: hzToNote(sr / (Double(period) + 0.5)), loop: false, builtin: true)
}

private func eightBit() -> SampleData {
    // One 256-sample cycle quantised to 16 levels; sr is declared so it sounds at middle C.
    let N = 256
    var buf = [Float](repeating: 0, count: N)
    for i in 0..<N {
        let t = Double(i) / Double(N)
        let x = (2 * t - 1) * 0.55 + (t < 0.25 ? 0.45 : -0.45)
        buf[i] = Float(((x * 7.5).rounded() / 7.5) * 0.8)
    }
    return SampleData(id: "8bit", name: "8-Bit Wave", channels: [buf], sr: 261.6256 * Double(N), root: 60, loop: true, builtin: true)
}

public func makeBuiltinSamples() -> [SampleData] {
    // The pads take a moment each; build them side by side.
    var out = [SampleData?](repeating: nil, count: 5)
    let makers: [() -> SampleData] = [choir, glass, bell, pluck, eightBit]
    let lock = NSLock()
    DispatchQueue.concurrentPerform(iterations: makers.count) { i in
        let s = makers[i]()
        lock.lock()
        out[i] = s
        lock.unlock()
    }
    return out.compactMap { $0 }
}

// ---------------------------------------------------------------- storage

/// The user's samples, one metadata JSON plus raw little-endian Float32 audio per sample.
public enum SampleStore {
    private struct Meta: Codable {
        var id: String
        var name: String
        var sr: Double
        var root: Double
        var loop: Bool
        var channels: Int
        var length: Int
    }

    private static func metaURL(_ id: String) -> URL { LibraryLocation.samplesDir.appendingPathComponent("\(id).json") }
    private static func audioURL(_ id: String) -> URL { LibraryLocation.samplesDir.appendingPathComponent("\(id).f32") }

    public static func loadAll() -> [SampleData] {
        let fm = FileManager.default
        guard let files = try? fm.contentsOfDirectory(at: LibraryLocation.samplesDir, includingPropertiesForKeys: nil) else { return [] }
        var out: [SampleData] = []
        for url in files where url.pathExtension == "json" {
            guard let m = try? JSONDecoder().decode(Meta.self, from: Data(contentsOf: url)),
                  let raw = try? Data(contentsOf: audioURL(m.id)),
                  m.channels >= 1, m.channels <= 2, raw.count == m.channels * m.length * 4
            else { continue }
            var chans: [[Float]] = []
            raw.withUnsafeBytes { (p: UnsafeRawBufferPointer) in
                let f = p.bindMemory(to: Float.self)
                for c in 0..<m.channels { chans.append(Array(f[(c * m.length)..<((c + 1) * m.length)])) }
            }
            out.append(SampleData(id: m.id, name: m.name, channels: chans, sr: m.sr, root: m.root, loop: m.loop, builtin: false))
        }
        return out.sorted { $0.id < $1.id }
    }

    public static func store(_ s: SampleData) {
        guard !s.builtin else { return }
        let m = Meta(id: s.id, name: s.name, sr: s.sr, root: s.root, loop: s.loop, channels: s.channels.count, length: s.length)
        var raw = Data(capacity: m.channels * m.length * 4)
        for c in s.channels { c.withUnsafeBytes { raw.append(contentsOf: $0) } }
        try? raw.write(to: audioURL(s.id), options: .atomic)
        try? JSONEncoder().encode(m).write(to: metaURL(s.id), options: .atomic)
    }

    public static func delete(_ id: String) {
        try? FileManager.default.removeItem(at: metaURL(id))
        try? FileManager.default.removeItem(at: audioURL(id))
    }
}

/// Decode an audio file (kept in stereo if it has two or more channels).
public func decodeAudioFile(_ url: URL) throws -> SampleData {
    let file = try AVAudioFile(forReading: url)
    let fmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: file.fileFormat.sampleRate,
                            channels: min(2, max(1, file.fileFormat.channelCount)), interleaved: false)!
    let frames = AVAudioFrameCount(file.length)
    guard frames > 0, let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: frames) else { throw CocoaError(.fileReadCorruptFile) }
    // Reading through a processing format with fewer channels keeps the first two.
    let reader = try AVAudioFile(forReading: url, commonFormat: .pcmFormatFloat32, interleaved: false)
    if reader.processingFormat.channelCount == fmt.channelCount {
        try reader.read(into: buf)
    } else {
        guard let full = AVAudioPCMBuffer(pcmFormat: reader.processingFormat, frameCapacity: frames) else { throw CocoaError(.fileReadCorruptFile) }
        try reader.read(into: full)
        buf.frameLength = full.frameLength
        for c in 0..<Int(fmt.channelCount) {
            memcpy(buf.floatChannelData![c], full.floatChannelData![c], Int(full.frameLength) * 4)
        }
    }
    let n = Int(buf.frameLength)
    var chans: [[Float]] = []
    for c in 0..<Int(fmt.channelCount) { chans.append(Array(UnsafeBufferPointer(start: buf.floatChannelData![c], count: n))) }
    return SampleData(id: "user-\(String(Int(Date().timeIntervalSince1970 * 1000), radix: 36))",
                      name: url.deletingPathExtension().lastPathComponent, channels: chans, sr: fmt.sampleRate, root: 60, loop: false, builtin: false)
}

// ---------------------------------------------------------------- recording clean-up and pitch

private let NOTE_NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"]

public func noteName(_ n: Double) -> String {
    let r = Int(n.rounded())
    return "\(NOTE_NAMES[((r % 12) + 12) % 12])\(Int(floor(Double(r) / 12)) - 1)"
}

public func noteName(_ n: Int) -> String { noteName(Double(n)) }

public struct RecordingError: LocalizedError {
    public let message: String
    public init(_ m: String) { message = m }
    public var errorDescription: String? { message }
}

/// Fundamental frequency by normalised autocorrelation (McLeod's NSDF): the first strong peak after
/// the zero-lag lobe. Returns nil for noise, speech-like or silent material.
public func detectPitch(_ x: ArraySlice<Float>, sr: Double) -> Double? {
    let x = Array(x)
    let minLag = Int(sr / 1500)
    let maxLag = min(Int(sr / 55), x.count / 2)
    if maxLag <= minLag + 2 { return nil }
    let W = min(x.count - maxLag, 4096)
    if W < 256 { return nil }

    var nsdf = [Double](repeating: 0, count: maxLag + 1)
    x.withUnsafeBufferPointer { p in
        for lag in (minLag - 1)...maxLag {
            var ac = 0.0, m = 0.0
            for i in 0..<W {
                let a = Double(p[i]), b = Double(p[i + lag])
                ac += a * b
                m += a * a + b * b
            }
            nsdf[lag] = m > 0 ? 2 * ac / m : 0
        }
    }

    var lag = minLag
    while lag < maxLag && nsdf[lag] > 0 { lag += 1 }
    var peaks: [Int] = []
    var best = 0.0
    while lag < maxLag {
        while lag < maxLag && nsdf[lag] <= 0 { lag += 1 }
        var top = lag
        while lag < maxLag && nsdf[lag] > 0 {
            if nsdf[lag] > nsdf[top] { top = lag }
            lag += 1
        }
        if top > minLag && top < maxLag && nsdf[top] > 0 {
            peaks.append(top)
            best = max(best, nsdf[top])
        }
    }
    if best < 0.75 { return nil }
    guard let pick = peaks.first(where: { nsdf[$0] >= best * 0.9 }) else { return nil }

    let a = nsdf[pick - 1], b = nsdf[pick], c = nsdf[pick + 1]
    let denom = a - 2 * b + c
    let shift = denom < 0 ? 0.5 * (a - c) / denom : 0
    return sr / (Double(pick) + shift)
}

public struct Take {
    public let data: [Float]
    /// MIDI note the take sounds at (fractional), or nil if no clear pitch was found.
    public let root: Double?
}

/// Clean up a mono take. Throws RecordingError if there is nothing usable in it.
public func processTake(_ raw: [Float], sr: Double) throws -> Take {
    var mean: Float = 0
    for v in raw { mean += v }
    mean /= Float(max(1, raw.count))
    var peak: Float = 0
    for v in raw { peak = max(peak, abs(v - mean)) }
    if peak < 0.004 { throw RecordingError("The recording was silent. Check the microphone and its input level.") }

    let thr = max(peak * 0.03, 0.002)
    var first = 0
    while first < raw.count && abs(raw[first] - mean) < thr { first += 1 }
    var last = raw.count - 1
    while last > first && abs(raw[last] - mean) < thr { last -= 1 }
    first = max(0, first - Int(sr * 0.004))
    last = min(raw.count - 1, last + Int(sr * 0.08))
    let n = last - first + 1
    if Double(n) < sr * 0.05 { throw RecordingError("The recording was too short to use.") }

    var data = [Float](repeating: 0, count: n)
    let gain = 0.9 / peak
    for i in 0..<n { data[i] = (raw[first + i] - mean) * gain }
    let fIn = min(n >> 1, Int(sr * 0.002))
    let fOut = min(n >> 1, Int(sr * 0.015))
    for i in 0..<fIn { data[i] *= Float(i) / Float(fIn) }
    for i in 0..<fOut { data[n - 1 - i] *= Float(i) / Float(fOut) }

    let hz = pitchAfterPeak(data, sr: sr)
    return Take(data: data, root: hz.map(hzToNote))
}

/// Pitch read a little after the loudest point, past the attack transient.
private func pitchAfterPeak(_ mono: [Float], sr: Double) -> Double? {
    let n = mono.count
    var at = 0
    for i in 0..<n where abs(mono[i]) > abs(mono[at]) { at = i }
    let win = min(n, Int(sr * 0.14))
    let start = max(0, min(at + Int(sr * 0.03), n - win))
    return detectPitch(mono[start..<(start + win)], sr: sr)
}

/// MIDI note (fractional) the sample sounds at, or nil if it has no clear pitch.
public func detectRoot(_ s: SampleData) -> Double? {
    let len = s.length
    var mono = [Float](repeating: 0, count: len)
    let k = Float(s.channels.count)
    for c in s.channels { for i in 0..<len { mono[i] += c[i] / k } }
    return pitchAfterPeak(mono, sr: s.sr).map(hzToNote)
}

// ---------------------------------------------------------------- destructive edits

public enum SampleEditOp: String, Sendable {
    case trim, cut, fadeIn, fadeOut, reverse, silence, normalize
}

public struct SampleEditError: LocalizedError {
    public let message: String
    init(_ m: String) { message = m }
    public var errorDescription: String? { message }
}

/// Each edit returns new channel arrays and leaves the input untouched, so the caller can keep
/// the old ones for undo. from/to are fractions of the sample length.
public func applyEdit(_ channels: [[Float]], op: SampleEditOp, from: Double, to: Double) throws -> [[Float]] {
    let minLength = 16
    let len = channels[0].count
    let a = max(0, min(len, Int((min(from, to) * Double(len)).rounded())))
    let b = max(a, min(len, Int((max(from, to) * Double(len)).rounded())))
    let n = b - a

    switch op {
    case .trim:
        if n < minLength { throw SampleEditError("The selection is too short to keep.") }
        return channels.map { Array($0[a..<b]) }
    case .cut:
        if len - n < minLength { throw SampleEditError("That would remove the whole sample. Select a smaller part.") }
        // A short crossfade over the join avoids a click.
        let x = min(64, a, len - b)
        return channels.map { c in
            var out = Array(c[0..<a]) + Array(c[b...])
            for i in 0..<x {
                let t = Float(i + 1) / Float(x + 1)
                out[a - x + i] = c[a - x + i] * (1 - t) + c[b - x + i] * t
            }
            return out
        }
    case .normalize:
        var peak: Float = 0
        for c in channels { for v in c { peak = max(peak, abs(v)) } }
        if peak < 1e-6 { throw SampleEditError("The sample is silent, so there is nothing to normalise.") }
        let g = 0.9 / peak
        return channels.map { $0.map { $0 * g } }
    default:
        break
    }

    if n < 1 { throw SampleEditError("Nothing is selected.") }
    return channels.map { src in
        var c = src
        switch op {
        case .fadeIn: for i in 0..<n { c[a + i] *= Float(i) / Float(n) }
        case .fadeOut: for i in 0..<n { c[a + i] *= 1 - Float(i + 1) / Float(n) }
        case .reverse: c[a..<b].reverse()
        case .silence: for i in a..<b { c[i] = 0 }
        default: break
        }
        return c
    }
}
