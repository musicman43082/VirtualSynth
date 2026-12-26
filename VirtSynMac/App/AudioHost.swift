// Runs the VirtSyn Audio Unit in-process through AVAudioEngine, feeds it CoreMIDI input,
// and captures the microphone for recording.

import AVFoundation
import CoreMIDI
import Observation
import VirtSynKit

@MainActor
@Observable
final class AudioHost {
    private(set) var store: SynthStore?
    private(set) var error = ""
    @ObservationIgnored private let engine = AVAudioEngine()
    @ObservationIgnored private var unit: AVAudioUnit?
    @ObservationIgnored private(set) var midi: MIDIInput?
    @ObservationIgnored private let mic = Microphone()
    @ObservationIgnored private var configObserver: NSObjectProtocol?

    func start() async {
        AUAudioUnit.registerSubclass(VirtSynAudioUnit.self, as: VirtSynComponent.inProcessDescription, name: "MKennedy: VirtSyn (app)", version: 1)
        do {
            let unit = try await AVAudioUnit.instantiate(with: VirtSynComponent.inProcessDescription, options: [])
            guard let au = unit.auAudioUnit as? VirtSynAudioUnit else { throw HostError("The VirtSyn engine didn't load.") }
            self.unit = unit
            engine.attach(unit)
            let out = engine.outputNode.outputFormat(forBus: 0)
            let fmt = AVAudioFormat(standardFormatWithSampleRate: out.sampleRate > 0 ? out.sampleRate : 48000, channels: 2)
            engine.connect(unit, to: engine.mainMixerNode, format: fmt)
            engine.prepare()
            try engine.start()

            let store = au.store
            store.recorder = mic
            let midi = MIDIInput(core: au.core)
            self.midi = midi
            store.midiInputs = midi
            if !midi.ok { store.midiStatus = "CoreMIDI couldn't start" }
            self.store = store

            // Output device or its sample rate changed: reconnect at the new rate.
            configObserver = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.restart() }
            }
        } catch {
            self.error = "Audio failed to start: \(error.localizedDescription)"
        }
    }

    private func restart() {
        guard let unit else { return }
        engine.stop()
        engine.disconnectNodeOutput(unit)
        let out = engine.outputNode.outputFormat(forBus: 0)
        let fmt = AVAudioFormat(standardFormatWithSampleRate: out.sampleRate > 0 ? out.sampleRate : 48000, channels: 2)
        engine.connect(unit, to: engine.mainMixerNode, format: fmt)
        do {
            try engine.start()
        } catch {
            self.error = "Audio stopped: \(error.localizedDescription)"
        }
    }
}

struct HostError: LocalizedError {
    let message: String
    init(_ m: String) { message = m }
    var errorDescription: String? { message }
}

// ---------------------------------------------------------------- CoreMIDI

/// Listens to every MIDI source (or one chosen source), filters by channel, and passes messages
/// straight to the engine's lock-free external MIDI ring.
@MainActor
@Observable
final class MIDIInput: MIDIInputs {
    private(set) var inputs: [(id: Int, name: String)] = []
    var selectedInput = 0 {
        didSet { filter.withLock { $0.source = selectedInput } }
    }
    var channel = 0 {
        didSet { filter.withLock { $0.channel = channel } }
    }
    private(set) var ok = false

    @ObservationIgnored private var client = MIDIClientRef()
    @ObservationIgnored private var port = MIDIPortRef()
    @ObservationIgnored private let filter = OSAllocatedUnfairLockBox()
    @ObservationIgnored private let core: SynthEngineCore

    struct Filter {
        var source = 0
        var channel = 0
    }

    init(core: SynthEngineCore) {
        self.core = core
        var c = MIDIClientRef()
        let status = MIDIClientCreateWithBlock("VirtSyn" as CFString, &c) { [weak self] note in
            if note.pointee.messageID == .msgSetupChanged {
                DispatchQueue.main.async { self?.refresh() }
            }
        }
        guard status == noErr else { return }
        client = c
        let filter = self.filter
        var p = MIDIPortRef()
        let st = MIDIInputPortCreateWithProtocol(client, "VirtSyn In" as CFString, ._1_0, &p) { list, srcRef in
            let f = filter.withLock { $0 }
            let src = Int(bitPattern: srcRef)
            if f.source != 0 && src != f.source { return }
            list.unsafeSequence().forEach { packet in
                for word in packet.words() {
                    // MIDI 1.0 channel voice messages in a Universal MIDI Packet (message type 2).
                    guard word >> 28 == 0x2 else { continue }
                    let status = UInt8((word >> 16) & 0xFF)
                    if f.channel != 0 && Int(status & 0x0F) != f.channel - 1 { continue }
                    core.extMIDI.push(MIDIMessage(status, UInt8((word >> 8) & 0x7F), UInt8(word & 0x7F)))
                }
            }
        }
        guard st == noErr else { return }
        port = p
        ok = true
        refresh()
    }

    /// Connect to every source and list them.
    func refresh() {
        var list: [(id: Int, name: String)] = []
        for i in 0..<MIDIGetNumberOfSources() {
            let src = MIDIGetSource(i)
            var name: Unmanaged<CFString>?
            MIDIObjectGetStringProperty(src, kMIDIPropertyDisplayName, &name)
            let n = (name?.takeRetainedValue() as String?) ?? "MIDI input"
            // The source ref doubles as the connection's refCon, so the callback knows where a packet came from.
            MIDIPortConnectSource(port, src, UnsafeMutableRawPointer(bitPattern: Int(src)))
            list.append((Int(src), n))
        }
        inputs = list
        // If the chosen keyboard was unplugged, fall back to listening to everything.
        if selectedInput != 0 && !list.contains(where: { $0.id == selectedInput }) { selectedInput = 0 }
    }
}

/// A tiny lock-protected value shared with the CoreMIDI thread.
final class OSAllocatedUnfairLockBox: @unchecked Sendable {
    private let lock = NSLock()
    private var value = MIDIInput.Filter()

    func withLock<T>(_ f: (inout MIDIInput.Filter) -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return f(&value)
    }
}

// ---------------------------------------------------------------- microphone

/// Captures the default input on its own engine, so recording never disturbs the synth's output.
@MainActor
final class Microphone: MicRecorder {
    private var engine: AVAudioEngine?
    private var chunks: [[Float]] = []
    private var length = 0
    private var sr = 48000.0
    private var onLevel: (@MainActor (Float, Double) -> Void)?

    func start(onLevel: @escaping @MainActor (Float, Double) -> Void) async throws {
        guard engine == nil else { throw RecordingError("Already recording.") }
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized:
            break
        case .notDetermined:
            if !(await AVCaptureDevice.requestAccess(for: .audio)) {
                throw RecordingError("Microphone access was blocked. Allow VirtSyn in System Settings › Privacy & Security › Microphone, then try again.")
            }
        default:
            throw RecordingError("Microphone access was blocked. Allow VirtSyn in System Settings › Privacy & Security › Microphone, then try again.")
        }
        let e = AVAudioEngine()
        let input = e.inputNode
        // Voice processing would gate, duck and filter an instrument or a sung note.
        try? input.setVoiceProcessingEnabled(false)
        let fmt = input.outputFormat(forBus: 0)
        guard fmt.channelCount > 0, fmt.sampleRate > 0 else { throw RecordingError("No microphone was found.") }
        sr = fmt.sampleRate
        chunks = []
        length = 0
        self.onLevel = onLevel
        input.installTap(onBus: 0, bufferSize: 2048, format: fmt) { [weak self] buf, _ in
            // Mix to mono on the tap's thread, then hand the chunk to the main thread.
            let n = Int(buf.frameLength)
            let chs = Int(buf.format.channelCount)
            guard n > 0, let data = buf.floatChannelData else { return }
            var mono = [Float](repeating: 0, count: n)
            for c in 0..<chs {
                let p = data[c]
                for i in 0..<n { mono[i] += p[i] / Float(chs) }
            }
            var peak: Float = 0
            for v in mono { peak = max(peak, abs(v)) }
            DispatchQueue.main.async { self?.append(mono, peak) }
        }
        do {
            try e.start()
        } catch {
            input.removeTap(onBus: 0)
            throw RecordingError("The microphone could not be opened (\(error.localizedDescription)).")
        }
        engine = e
    }

    private func append(_ chunk: [Float], _ peak: Float) {
        guard engine != nil else { return }
        chunks.append(chunk)
        length += chunk.count
        onLevel?(peak, Double(length) / sr)
    }

    func stop() async -> (data: [Float], sr: Double)? {
        guard let e = engine else { return nil }
        e.inputNode.removeTap(onBus: 0)
        e.stop()
        engine = nil
        // Let the last chunk the tap queued arrive.
        try? await Task.sleep(for: .milliseconds(60))
        var data = [Float]()
        data.reserveCapacity(length)
        for c in chunks { data.append(contentsOf: c) }
        chunks = []
        return (data, sr)
    }

    func cancel() {
        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop()
        engine = nil
        chunks = []
    }
}
