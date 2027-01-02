// The VirtSyn instrument as an Audio Unit. The standalone app hosts this same class in-process
// through AVAudioEngine, and the AUv3 extension vends it to Logic, GarageBand and other hosts.

import AudioToolbox
import AVFoundation
import CoreAudioKit
import os

public enum VirtSynComponent {
    /// aumu / VSyn / MKen: the description the AUv3 extension registers system-wide.
    public static let description = AudioComponentDescription(
        componentType: kAudioUnitType_MusicDevice,
        componentSubType: fourCC("VSyn"),
        componentManufacturer: fourCC("MKen"),
        componentFlags: 0,
        componentFlagsMask: 0,
    )

    /// The standalone app registers the class in-process under its own subtype, so it always gets
    /// its own copy rather than whichever version of the extension the system has registered.
    /// It must be flagged sandbox-safe, or the sandboxed app isn't allowed to instantiate it.
    public static let inProcessDescription = AudioComponentDescription(
        componentType: kAudioUnitType_MusicDevice,
        componentSubType: fourCC("VSyi"),
        componentManufacturer: fourCC("MKen"),
        componentFlags: AudioComponentFlags.sandboxSafe.rawValue,
        componentFlagsMask: 0,
    )

    static func fourCC(_ s: String) -> FourCharCode {
        s.utf8.reduce(0) { ($0 << 8) | FourCharCode($1) }
    }
}

public final class VirtSynAudioUnit: AUAudioUnit, @unchecked Sendable {
    public let core = SynthEngineCore()
    private let outputBus: AUAudioUnitBus
    private var _outputBusses: AUAudioUnitBusArray!
    private var _parameterTree: AUParameterTree!
    private var renderL: UnsafeMutablePointer<Float>?
    private var renderR: UnsafeMutablePointer<Float>?
    private var renderCapacity = 0

    /// Saved state the host asks for (fullState may be read on any thread).
    private let stateLock = OSAllocatedUnfairLock<Data?>(initialState: nil)
    private var _currentPreset: AUAudioUnitPreset?

    /// The UI and library model. Created on the main thread the first time anything asks for it.
    @MainActor public private(set) lazy var store: SynthStore = SynthStore(audioUnit: self)

    public override init(componentDescription: AudioComponentDescription, options: AudioComponentInstantiationOptions = []) throws {
        let format = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 2)!
        outputBus = try AUAudioUnitBus(format: format)
        outputBus.maximumChannelCount = 2
        try super.init(componentDescription: componentDescription, options: options)
        _outputBusses = AUAudioUnitBusArray(audioUnit: self, busType: .output, busses: [outputBus])
        maximumFramesToRender = 4096
        buildParameters()
    }

    deinit {
        renderL?.deallocate()
        renderR?.deallocate()
    }

    // ------------------------------------------------------------ busses and parameters

    public override var outputBusses: AUAudioUnitBusArray { _outputBusses }
    public override var channelCapabilities: [NSNumber]? { [0, 2] }

    /// Stereo out only, as channelCapabilities says.
    public override func shouldChange(to format: AVAudioFormat, for bus: AUAudioUnitBus) -> Bool {
        format.channelCount == 2 && super.shouldChange(to: format, for: bus)
    }
    public override var providesUserInterface: Bool { true }
    public override var supportsUserPresets: Bool { false }

    public override var parameterTree: AUParameterTree? {
        get { _parameterTree }
        set { /* fixed tree */ }
    }

    public static let masterAddress: AUParameterAddress = 0
    public static func partLevelAddress(_ i: Int) -> AUParameterAddress { AUParameterAddress(1 + i) }

    private func buildParameters() {
        let flags: AudioUnitParameterOptions = [.flag_IsReadable, .flag_IsWritable, .flag_CanRamp]
        var list: [AUParameter] = [
            AUParameterTree.createParameter(withIdentifier: "master", name: "Master", address: Self.masterAddress,
                                            min: 0, max: 1, unit: .generic, unitName: nil, flags: flags, valueStrings: nil, dependentParameters: nil),
        ]
        for i in 0..<MAX_PARTS {
            list.append(AUParameterTree.createParameter(withIdentifier: "part\(i + 1)Level", name: "Part \(i + 1) Level",
                                                        address: Self.partLevelAddress(i), min: 0, max: 1, unit: .generic,
                                                        unitName: nil, flags: flags, valueStrings: nil, dependentParameters: nil))
        }
        for p in list { p.value = core.params[Int(p.address)] }
        let tree = AUParameterTree.createTree(withChildren: list)
        let core = self.core
        tree.implementorValueObserver = { param, value in
            let a = Int(param.address)
            guard a >= 0 && a <= MAX_PARTS else { return }
            core.params[a] = value
            core.events.push(EngineEvent(kind: .parameter, a: Int32(a), b: value))
        }
        tree.implementorValueProvider = { param in
            let a = Int(param.address)
            return a >= 0 && a <= MAX_PARTS ? core.params[a] : 0
        }
        tree.implementorStringFromValueCallback = { param, value in
            "\(Int(((value?.pointee ?? param.value) * 100).rounded()))%"
        }
        _parameterTree = tree
    }

    /// Set a parameter from the UI so the host sees the change too.
    func setParameterFromUI(_ address: AUParameterAddress, _ value: Float) {
        core.params[Int(address)] = value
        _parameterTree?.parameter(withAddress: address)?.setValue(value, originator: nil)
    }

    // ------------------------------------------------------------ presets

    public override var factoryPresets: [AUAudioUnitPreset]? {
        Factory.patches.enumerated().map { i, p in
            let preset = AUAudioUnitPreset()
            preset.number = i
            preset.name = p.name
            return preset
        }
    }

    public override var currentPreset: AUAudioUnitPreset? {
        get { _currentPreset }
        set {
            _currentPreset = newValue
            guard let n = newValue?.number, n >= 0 else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self, n < Factory.patches.count else { return }
                self.store.loadFactoryPatch(n)
            }
        }
    }

    // ------------------------------------------------------------ state

    static let stateKey = "virtsyn"

    /// Called by the store whenever the performance changes.
    func cacheState(_ data: Data) {
        stateLock.withLock { $0 = data }
    }

    public override var fullState: [String: Any]? {
        get {
            var s = super.fullState ?? [:]
            if let d = stateLock.withLock({ $0 }) { s[Self.stateKey] = d }
            return s
        }
        set {
            super.fullState = newValue
            guard let d = newValue?[Self.stateKey] as? Data else { return }
            stateLock.withLock { $0 = d }
            DispatchQueue.main.async { [weak self] in self?.store.restoreState(d) }
        }
    }

    // ------------------------------------------------------------ rendering

    public override func allocateRenderResources() throws {
        try super.allocateRenderResources()
        let frames = Int(maximumFramesToRender)
        if frames > renderCapacity {
            renderL?.deallocate()
            renderR?.deallocate()
            renderL = .allocate(capacity: frames)
            renderR = .allocate(capacity: frames)
            renderL!.initialize(repeating: 0, count: frames)
            renderR!.initialize(repeating: 0, count: frames)
            renderCapacity = frames
        }
        core.prepare(sampleRate: outputBus.format.sampleRate)
        let sr = outputBus.format.sampleRate
        DispatchQueue.main.async { [weak self] in self?.store.audioStarted(sampleRate: sr) }
    }

    public override func deallocateRenderResources() {
        super.deallocateRenderResources()
    }

    public override var internalRenderBlock: AUInternalRenderBlock {
        let core = self.core
        let scratchL = { [unowned self] in self.renderL }
        let scratchR = { [unowned self] in self.renderR }
        // In a DAW the arpeggiator follows the host's tempo. The standalone app's own audio engine
        // isn't a host with a tempo worth following, so there the patch's setting counts.
        let hosted = componentDescription.componentSubType != VirtSynComponent.inProcessDescription.componentSubType
        let musicalContext = { [unowned self] in hosted ? self.musicalContextBlock : nil }
        return { _, timestamp, frameCount, _, outputData, eventList, _ in
            let abl = UnsafeMutableAudioBufferListPointer(outputData)
            let frames = Int(frameCount)
            guard abl.count > 0 else { return noErr }
            // Hosts may pass buffers with no memory and expect us to supply it.
            if abl[0].mData == nil, let l = scratchL() { abl[0].mData = UnsafeMutableRawPointer(l) }
            if abl.count > 1, abl[1].mData == nil, let r = scratchR() { abl[1].mData = UnsafeMutableRawPointer(r) }
            for i in 0..<abl.count { abl[i].mDataByteSize = UInt32(frames * MemoryLayout<Float>.size) }
            guard let lRaw = abl[0].mData else { return kAudioUnitErr_InvalidParameter }
            let outL = lRaw.assumingMemoryBound(to: Float.self)
            let outR = abl.count > 1 ? abl[1].mData!.assumingMemoryBound(to: Float.self) : outL

            var tempo = 0.0
            if let ctx = musicalContext(), ctx(&tempo, nil, nil, nil, nil, nil), tempo > 0 { core.hostTempo = tempo }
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
            if outR == outL, abl.count > 1 { /* mono host: nothing more to do */ }
            return noErr
        }
    }

    // ------------------------------------------------------------ UI

    @MainActor
    public func makeViewController() -> NSViewController {
        VirtSynViewController(store: store)
    }

    public override func requestViewController(completionHandler: @escaping (NSViewController?) -> Void) {
        DispatchQueue.main.async { completionHandler(self.makeViewController()) }
    }
}
