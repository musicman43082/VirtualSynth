// Everything the interface shows and does: the current performance, the patch and performance
// libraries, the sample manager, and the glue to the real-time engine. Port of App.tsx's state
// and actions plus the main-thread half of engine.ts. Lives on the main thread.

import AppKit
import Foundation
import Observation

public struct SampleInfo: Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let builtin: Bool
    /// Goes up each time the audio or root note changes, so views know to redraw.
    public let rev: Int
    public let canUndo: Bool
}

public enum HostKind: Sendable {
    case standalone
    case plugin
}

/// Microphone capture, provided by the standalone app (plugins can't count on mic access).
@MainActor
public protocol MicRecorder: AnyObject {
    /// Start capturing. onLevel gets the peak of each chunk and the seconds captured so far.
    func start(onLevel: @escaping @MainActor (Float, Double) -> Void) async throws
    /// Stop and return the raw mono take with its sample rate.
    func stop() async -> (data: [Float], sr: Double)?
    func cancel()
}

/// External MIDI input, provided by the standalone app (in a plugin the host routes MIDI).
@MainActor
public protocol MIDIInputs: AnyObject {
    var inputs: [(id: Int, name: String)] { get }
    var selectedInput: Int { get set } // 0 = all
    var channel: Int { get set } // 0 = omni, 1...16
}

public struct Recorded {
    public let sample: SampleData
    public let seconds: Double
    /// Name of the detected note, or nil if the take had no clear pitch.
    public let pitch: String?
}

@MainActor
@Observable
public final class SynthStore {
    // ------------------------------------------------------------ state

    public var perf: Performance {
        didSet { perfChanged(oldValue) }
    }
    public var selectedPartId = ""
    public private(set) var userPatches: [Patch] = UserLibrary.loadPatches()
    public private(set) var userPerfs: [Performance] = UserLibrary.loadPerformances()
    public private(set) var sampleList: [SampleInfo] = []
    public private(set) var previewId: String?
    public private(set) var active: Set<Int> = []
    public var octave = 2
    public var notice = ""
    /// Keep the arpeggiator's settings when changing patches.
    public var arpHold = UserDefaults.standard.bool(forKey: SynthStore.arpHoldKey) {
        didSet { UserDefaults.standard.set(arpHold, forKey: Self.arpHoldKey) }
    }
    public private(set) var midiBlink = 0 // bumps on external MIDI activity
    public private(set) var sampleRate: Double = 0
    public let host: HostKind

    /// Set by the standalone app.
    public var recorder: MicRecorder?
    public var midiInputs: MIDIInputs?
    public var midiStatus = ""

    @ObservationIgnored public let core: SynthEngineCore
    @ObservationIgnored private weak var audioUnit: VirtSynAudioUnit?
    @ObservationIgnored private var samples: [String: SampleData] = [:]
    @ObservationIgnored private var sampleOrder: [String] = []
    @ObservationIgnored private var revs: [String: Int] = [:]
    @ObservationIgnored private var undo: [String: [[[Float]]]] = [:]
    @ObservationIgnored private var buffers: [String: (rev: Int, buf: SampleBuffer)] = [:]
    @ObservationIgnored private let builder = SnapshotBuilder()
    @ObservationIgnored private var previewToken = 0
    @ObservationIgnored private var preview: PreviewRequest?
    @ObservationIgnored private var timer: Timer?
    @ObservationIgnored private var saveWork: DispatchWorkItem?
    @ObservationIgnored private var sampleSaveWork: [String: DispatchWorkItem] = [:]
    @ObservationIgnored private var restoring = false
    @ObservationIgnored private var applyingParameter = false

    static let undoBytes = 96 * 1024 * 1024
    public static let maxRecordSeconds = 12.0
    static let arpHoldKey = "arpHold"
    static let currentFile = "current-performance.json"

    init(audioUnit: VirtSynAudioUnit) {
        self.audioUnit = audioUnit
        core = audioUnit.core
        host = Bundle.main.bundleURL.pathExtension == "appex" ? .plugin : .standalone
        perf = .single(Factory.patches.first?.cloned() ?? Patch(name: "Init", layers: [.make(.analog)]))

        for s in makeBuiltinSamples() + SampleStore.loadAll() where samples[s.id] == nil {
            samples[s.id] = s
            sampleOrder.append(s.id)
        }
        refreshSamples()

        // The app remembers what was on screen; a plugin gets its state from the host instead.
        if host == .standalone, let d = try? Data(contentsOf: LibraryLocation.root.appendingPathComponent(Self.currentFile)),
           let p = try? JSONDecoder().decode(Performance.self, from: d) {
            perf = p
        }
        selectedPartId = perf.parts.first?.id ?? ""
        pushToEngine()
        syncParams()
        cacheState()

        timer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.poll() }
        }
    }

    // ------------------------------------------------------------ engine glue

    private func perfChanged(_ old: Performance) {
        guard perf != old else { return }
        pushToEngine()
        // A change that came from the host is already in the parameters; writing back would undo newer ones.
        if !applyingParameter, perf.master != old.master || perf.parts.map(\.level) != old.parts.map(\.level) { syncParams() }
        if !perf.parts.contains(where: { $0.id == selectedPartId }) { selectedPartId = perf.parts.first?.id ?? "" }
        cacheState()
        if host == .standalone { saveCurrentSoon() }
    }

    private func pushToEngine() {
        let snap = builder.build(perf, samples: { [self] id in
            guard let s = samples[id] else { return nil }
            return (buffer(for: s), s.root)
        }, preview: preview)
        core.send(snap)
    }

    private func buffer(for s: SampleData) -> SampleBuffer {
        let rev = revs[s.id] ?? 0
        if let b = buffers[s.id], b.rev == rev { return b.buf }
        let b = SampleBuffer(s)
        buffers[s.id] = (rev, b)
        return b
    }

    /// Mirror master and part levels into the Audio Unit's parameters (what the render thread uses).
    private func syncParams() {
        audioUnit?.setParameterFromUI(VirtSynAudioUnit.masterAddress, Float(perf.master))
        for i in 0..<MAX_PARTS {
            audioUnit?.setParameterFromUI(VirtSynAudioUnit.partLevelAddress(i), Float(i < perf.parts.count ? perf.parts[i].level : 0.8))
        }
    }

    private func cacheState() {
        if let d = try? JSONEncoder().encode(perf) { audioUnit?.cacheState(d) }
    }

    func restoreState(_ d: Data) {
        guard let p = try? JSONDecoder().decode(Performance.self, from: d) else { return }
        panic()
        perf = p
        selectedPartId = p.parts.first?.id ?? ""
    }

    func audioStarted(sampleRate: Double) {
        self.sampleRate = sampleRate
    }

    private func saveCurrentSoon() {
        saveWork?.cancel()
        let p = perf
        let w = DispatchWorkItem {
            if let d = try? JSONEncoder().encode(p) {
                try? d.write(to: LibraryLocation.root.appendingPathComponent(Self.currentFile), options: .atomic)
            }
        }
        saveWork = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: w)
    }

    /// Drain what the render thread has to say, and free snapshots it has finished with.
    private func poll() {
        core.collectGarbage()
        var notes = active
        var blink = false
        while let e = core.events.pop() {
            switch e.kind {
            case .noteOn: notes.insert(Int(e.a))
            case .noteOff: notes.remove(Int(e.a))
            case .panic: notes.removeAll()
            case .midiActivity: blink = true
            case .program:
                let n = Int(e.a)
                if n < allPatches.count { loadPatchAt(n) }
            case .previewEnded:
                if Int(e.a) == previewToken { endPreview() }
            case .parameter:
                applyParameter(Int(e.a), Double(e.b))
            }
        }
        if notes != active { active = notes }
        if blink { midiBlink &+= 1 }
    }

    /// Host automation or a generic plugin view moved a parameter.
    private func applyParameter(_ address: Int, _ v: Double) {
        applyingParameter = true
        defer { applyingParameter = false }
        if address == 0 {
            if abs(perf.master - v) > 1e-6 { perf.master = v }
        } else if address - 1 < perf.parts.count {
            let i = address - 1
            if abs(perf.parts[i].level - v) > 1e-6 { perf.parts[i].level = v }
        }
    }

    // ------------------------------------------------------------ playing

    public func noteOn(_ note: Int, _ vel: Double) {
        guard (0...127).contains(note) else { return }
        core.uiMIDI.push(MIDIMessage(0x90, UInt8(note), UInt8(max(1, min(127, (vel * 127).rounded())))))
        active.insert(note)
    }

    public func noteOff(_ note: Int) {
        guard (0...127).contains(note) else { return }
        core.uiMIDI.push(MIDIMessage(0x80, UInt8(note), 0))
        active.remove(note)
    }

    public func panic() {
        core.uiMIDI.push(MIDIMessage(0xB0, 123, 0))
        active = []
    }

    // ------------------------------------------------------------ the part being edited

    public var partIndex: Int { perf.parts.firstIndex { $0.id == selectedPartId } ?? 0 }
    public var part: Part { perf.parts[partIndex] }
    public var patch: Patch {
        get { perf.parts[partIndex].patch }
        set { perf.parts[partIndex].patch = newValue }
    }

    public func setLayer(_ id: String, _ layer: Layer) {
        let pi = partIndex
        guard let li = perf.parts[pi].patch.layers.firstIndex(where: { $0.id == id }) else { return }
        perf.parts[pi].patch.layers[li] = layer
    }

    public func layer(_ id: String) -> Layer? { patch.layers.first { $0.id == id } }

    public func addLayer(_ type: LayerType) {
        guard patch.layers.count < MAX_LAYERS else { return }
        patch.layers.append(.make(type))
    }

    public func removeLayer(_ id: String) {
        patch.layers.removeAll { $0.id == id }
    }

    // ------------------------------------------------------------ patch library

    /// Every patch by number (what MIDI program changes use): the user's own first, then the factory bank.
    public var allPatches: [Patch] { userPatches + Factory.patches }

    public var currentPatchIndex: Int {
        let p = patch
        let u = userPatches.firstIndex { $0.name == p.name }
        if p.category == "User" { return u ?? -1 }
        if let f = Factory.patches.firstIndex(where: { $0.name == p.name }) { return userPatches.count + f }
        return u ?? -1
    }

    public func isUserPatch(_ i: Int) -> Bool { i >= 0 && i < userPatches.count }

    public func loadPatchAt(_ i: Int) {
        let all = allPatches
        guard !all.isEmpty else { return }
        let p = all[((i % all.count) + all.count) % all.count]
        var next = p.cloned()
        // A held arpeggio that is running plays on through the change; anything else stops.
        if !(arpHold && patch.arp.on) { panic() }
        if arpHold { next.arp = patch.arp }
        patch = next
        notice = ""
    }

    /// Previous or next patch in the order of the menu, which groups the factory bank by type.
    public func stepPatch(_ by: Int) {
        let u = userPatches.count
        let order = Factory.userGroups(userPatches).flatMap(\.items) + Factory.groups.flatMap { $0.items.map { u + $0 } }
        guard !order.isEmpty else { return }
        let cur = currentPatchIndex
        if let at = order.firstIndex(of: cur) {
            loadPatchAt(order[(at + by + order.count) % order.count])
        } else {
            loadPatchAt(by > 0 ? order[0] : order[order.count - 1])
        }
    }

    func loadFactoryPatch(_ n: Int) { loadPatchAt(userPatches.count + n) }

    private func commitLibrary(_ list: [Patch], _ message: String) {
        userPatches = list
        notice = UserLibrary.store(list) ? message : "The patch library couldn't be saved (disk full or no permission)."
    }

    /// Pick up anything the app or another plugin instance saved meanwhile.
    public func reloadLibraries() {
        userPatches = UserLibrary.loadPatches()
        userPerfs = UserLibrary.loadPerformances()
        for s in SampleStore.loadAll() where samples[s.id] == nil {
            samples[s.id] = s
            sampleOrder.append(s.id)
        }
        refreshSamples()
        pushToEngine()
    }

    /// A factory patch can be tweaked while playing, but only a copy of it in the User set can be saved.
    public var readOnly: Bool { patch.category != "User" && currentPatchIndex >= userPatches.count }

    public func copyToUser() {
        let fresh = UserLibrary.loadPatches()
        let name = patch.name.trimmingCharacters(in: .whitespaces)
        var copy = patch
        copy.name = UserLibrary.freeName(fresh, name.isEmpty ? "Untitled" : name)
        copy.category = "User"
        patch = copy
        commitLibrary(UserLibrary.upsert(fresh, copy), "Copied to your User set as “\(copy.name)”. You can edit and save this one.")
    }

    public func copyAllToUser() {
        let fresh = UserLibrary.loadPatches()
        let list = UserLibrary.copyMissing(fresh, Factory.patches)
        let added = list.count - fresh.count
        commitLibrary(list, added > 0 ? "Copied \(added) factory patches to your User set. Patches you already had weren't changed." : "Your User set already has every factory patch.")
    }

    /// What a reset would do: User patches that go back to the original, factory patches added, and your own kept.
    public var resetCounts: (back: Int, added: Int, kept: Int) {
        let names = Set(Factory.patches.map(\.name))
        let back = userPatches.filter { names.contains($0.name) }.count
        return (back, Factory.patches.count - back, userPatches.count - back)
    }

    public func resetUserToFactory() {
        let list = UserLibrary.resetToFactory(UserLibrary.loadPatches(), Factory.patches)
        if patch.category == "User", let original = Factory.patches.first(where: { $0.name == patch.name }) {
            panic()
            var p = original.cloned()
            p.category = "User"
            patch = p
        }
        commitLibrary(list, "The User set is back to factory. \(list.count - Factory.patches.count) patches of your own were kept.")
    }

    public func savePatch() {
        guard !readOnly else {
            notice = "Factory patches are read only. Use “Copy to User” to keep your version."
            return
        }
        let name = patch.name.trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty else {
            notice = "Give the patch a name before saving."
            return
        }
        let fresh = UserLibrary.loadPatches()
        let existed = fresh.contains { $0.name == name }
        var named = patch
        named.name = name
        named.category = "User"
        patch = named
        commitLibrary(UserLibrary.upsert(fresh, named), existed ? "Updated “\(name)”." : "Saved “\(name)” to your patches.")
    }

    public func deleteCurrentPatch() {
        let i = currentPatchIndex
        guard isUserPatch(i) else { return }
        let name = userPatches[i].name
        commitLibrary(UserLibrary.loadPatches().filter { $0.name != name }, "Deleted “\(name)”.")
    }

    public func importPatches(_ urls: [URL]) {
        var list = UserLibrary.loadPatches()
        let before = list.count
        var first: Patch?
        var failed: [String] = []
        for url in urls {
            let ok = url.startAccessingSecurityScopedResource()
            defer { if ok { url.stopAccessingSecurityScopedResource() } }
            if let data = try? Data(contentsOf: url), let ps = try? LibraryFile.importPatches(data) {
                for p in ps {
                    list = UserLibrary.upsert(list, p)
                    if first == nil { first = p }
                }
            } else {
                failed.append(url.lastPathComponent)
            }
        }
        if let first {
            panic()
            var p = first.cloned()
            p.category = "User"
            patch = p
        }
        let msg = first != nil ? "Imported into your patches (\(list.count - before) new)." : ""
        let fail = failed.isEmpty ? "" : "Not a VirtSyn patch file: \(failed.joined(separator: ", "))."
        commitLibrary(list, [msg, fail].filter { !$0.isEmpty }.joined(separator: " "))
    }

    public func exportPatchData() -> (name: String, data: Data)? {
        guard let d = try? LibraryFile.exportPatch(patch) else { return nil }
        return ("\(LibraryFile.safeName(patch.name)).virtsyn.json", d)
    }

    public func exportBankData() -> (name: String, data: Data)? {
        guard !userPatches.isEmpty, let d = try? LibraryFile.exportBank(userPatches) else { return nil }
        return ("virtsyn-bank.virtsyn.json", d)
    }

    // ------------------------------------------------------------ performances

    public var allPerfs: [Performance] { userPerfs + Factory.performances }

    public var perfIndex: Int {
        if let u = userPerfs.firstIndex(where: { $0.name == perf.name }), perf.category == "User" { return u }
        if let f = Factory.performances.firstIndex(where: { $0.name == perf.name }), perf.category == "Factory" { return userPerfs.count + f }
        return -1
    }

    public func loadPerfAt(_ i: Int) {
        let all = allPerfs
        guard !all.isEmpty else { return }
        let p = all[((i % all.count) + all.count) % all.count]
        panic()
        let next = p.cloned()
        perf = next
        selectedPartId = next.parts[0].id
        notice = ""
    }

    private func commitPerfs(_ list: [Performance], _ message: String) {
        userPerfs = list
        notice = UserLibrary.store(list) ? message : "The performance couldn't be saved (disk full or no permission)."
    }

    public func savePerf() {
        let name = perf.name.trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty else {
            notice = "Give the performance a name before saving."
            return
        }
        let fresh = UserLibrary.loadPerformances()
        let existed = fresh.contains { $0.name == name }
        var named = perf
        named.name = name
        named.category = "User"
        perf = named
        commitPerfs(UserLibrary.upsert(fresh, named), existed ? "Updated the performance “\(name)”." : "Saved the performance “\(name)”.")
    }

    public var canDeletePerf: Bool { perfIndex >= 0 && perfIndex < userPerfs.count }

    public func deleteCurrentPerf() {
        guard canDeletePerf else { return }
        let name = userPerfs[perfIndex].name
        commitPerfs(UserLibrary.loadPerformances().filter { $0.name != name }, "Deleted the performance “\(name)”.")
    }

    public func setPart(_ id: String, _ change: (inout Part) -> Void) {
        guard let i = perf.parts.firstIndex(where: { $0.id == id }) else { return }
        change(&perf.parts[i])
    }

    /// A new part starts as a copy of the one being edited; the patch menu then swaps in something else.
    public func addPart() {
        guard perf.parts.count < MAX_PARTS else { return }
        let added = Part(patch: patch.cloned())
        perf.parts.append(added)
        selectedPartId = added.id
        notice = "Part \(perf.parts.count) added and selected. Pick its patch from the patch menu."
    }

    public func removePart(_ id: String) {
        guard perf.parts.count > 1 else { return }
        perf.parts.removeAll { $0.id == id }
    }

    /// Split the keyboard between the first two parts (adding the second if there is only one).
    public func split(at note: Int) {
        var parts = perf.parts
        var added: Part?
        if parts.count < 2 {
            added = Part(patch: patch.cloned())
            parts.append(added!)
        }
        parts[0].lo = 0
        parts[0].hi = note - 1
        parts[1].lo = note
        parts[1].hi = 127
        perf.parts = parts
        if let added { selectedPartId = added.id }
        notice = "Split at \(noteName(note)): part 1 plays below it, part 2 from \(noteName(note)) up." +
            (added != nil ? " Part 2 is new and selected. Pick its patch from the patch menu." : "")
    }

    public func layerAll() {
        for i in perf.parts.indices {
            perf.parts[i].lo = 0
            perf.parts[i].hi = 127
        }
    }

    // ------------------------------------------------------------ samples

    private func refreshSamples() {
        sampleList = sampleOrder.compactMap { id in
            guard let s = samples[id] else { return nil }
            return SampleInfo(id: s.id, name: s.name, builtin: s.builtin, rev: revs[s.id] ?? 0, canUndo: !(undo[s.id]?.isEmpty ?? true))
        }
    }

    public func sample(_ id: String) -> SampleData? { samples[id] }

    private func addSample(_ s: SampleData) {
        samples[s.id] = s
        sampleOrder.append(s.id)
        refreshSamples()
        pushToEngine()
        let copy = s
        DispatchQueue.global(qos: .utility).async { SampleStore.store(copy) }
    }

    private func bump(_ id: String) { revs[id, default: 0] += 1 }

    private func storeSampleSoon(_ id: String) {
        sampleSaveWork[id]?.cancel()
        let w = DispatchWorkItem { [weak self] in
            guard let self, let s = self.samples[id], !s.builtin else { return }
            DispatchQueue.global(qos: .utility).async { SampleStore.store(s) }
        }
        sampleSaveWork[id] = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4, execute: w)
    }

    /// Forget one of the user's samples. Layers that still point at it fall silent.
    public func removeSample(_ id: String) {
        guard let s = samples[id], !s.builtin else { return }
        if previewId == id { stopPreview() }
        sampleSaveWork[id]?.cancel()
        undo[id] = nil
        samples[id] = nil
        buffers[id] = nil
        sampleOrder.removeAll { $0 == id }
        refreshSamples()
        pushToEngine()
        DispatchQueue.global(qos: .utility).async { SampleStore.delete(id) }
    }

    private func newSampleId(_ prefix: String) -> String {
        var id = "\(prefix)-\(String(Int(Date().timeIntervalSince1970 * 1000), radix: 36))"
        while samples[id] != nil { id += "x" }
        return id
    }

    /// An editable copy of any sample (the built-in ones can't be changed directly).
    public func copySample(_ id: String) -> SampleData? {
        guard let s = samples[id] else { return nil }
        let names = Set(samples.values.map(\.name))
        var name = "\(s.name) copy"
        var i = 2
        while names.contains(name) {
            name = "\(s.name) copy \(i)"
            i += 1
        }
        let copy = SampleData(id: newSampleId("user"), name: name, channels: s.channels, sr: s.sr, root: s.root, loop: s.loop, builtin: false)
        addSample(copy)
        return copy
    }

    /// Apply an edit to one of the user's samples. Throws SampleEditError if it can't be done.
    public func editSample(_ id: String, _ op: SampleEditOp, from: Double, to: Double) throws {
        guard let s = samples[id], !s.builtin else { return }
        let next = try applyEdit(s.channels, op: op, from: from, to: to)
        let size = s.channels.count * s.length * 4
        var stack = undo[id] ?? []
        stack.append(s.channels)
        while !stack.isEmpty && stack.count * size > Self.undoBytes { stack.removeFirst() }
        undo[id] = stack
        replaceAudio(s, next)
    }

    public func undoSample(_ id: String) {
        guard let s = samples[id], let prev = undo[id]?.popLast() else { return }
        replaceAudio(s, prev)
    }

    private func replaceAudio(_ s: SampleData, _ channels: [[Float]]) {
        if previewId == s.id { stopPreview() }
        s.channels = channels
        bump(s.id)
        refreshSamples()
        pushToEngine()
        storeSampleSoon(s.id)
    }

    public func renameSample(_ id: String, _ name: String) {
        guard let s = samples[id], !s.builtin else { return }
        s.name = String(name.prefix(60))
        refreshSamples()
        storeSampleSoon(id)
    }

    /// Set the note the sample sounds at when played at its own rate.
    public func setSampleRoot(_ id: String, _ root: Double) {
        guard let s = samples[id], !s.builtin else { return }
        s.root = root
        bump(id)
        refreshSamples()
        pushToEngine()
        storeSampleSoon(id)
    }

    /// Play a sample on its own, dry, at its original pitch. from/to are fractions of its length.
    public func previewSample(_ id: String, from: Double = 0, to: Double = 1) {
        stopPreview()
        guard let s = samples[id] else { return }
        let len = s.length
        let a = max(0, min(len - 1, Int(floor(min(from, to) * Double(len)))))
        let b = max(a + 1, min(len, Int(ceil(max(from, to) * Double(len)))))
        previewToken += 1
        preview = PreviewRequest(token: previewToken, buffer: buffer(for: s), from: a, to: b)
        previewId = id
        pushToEngine()
    }

    public func stopPreview() {
        guard preview != nil || previewId != nil else { return }
        endPreview()
    }

    private func endPreview() {
        preview = nil
        previewId = nil
        pushToEngine()
    }

    /// Decode an audio file into a new sample.
    public func loadAudioFile(_ url: URL) throws -> SampleData {
        let ok = url.startAccessingSecurityScopedResource()
        defer { if ok { url.stopAccessingSecurityScopedResource() } }
        let d = try decodeAudioFile(url)
        let s = SampleData(id: newSampleId("user"), name: d.name, channels: d.channels, sr: d.sr, root: 60, loop: false, builtin: false)
        addSample(s)
        return s
    }

    /// Load an audio file into a sample layer.
    public func upload(layerId: String, url: URL) {
        do {
            let s = try loadAudioFile(url)
            if case var .sample(l)? = layer(layerId) {
                l.sampleId = s.id
                l.loop = false
                l.loopStart = 0
                l.loopEnd = 1
                l.start = 0
                setLayer(layerId, .sample(l))
            }
            notice = ""
        } catch {
            notice = "Couldn't decode “\(url.lastPathComponent)” as audio."
        }
    }

    // ------------------------------------------------------------ recording

    /// Turn a raw take into a sample: silence trimmed, level normalised, root set from its pitch.
    public func finishRecording(_ raw: (data: [Float], sr: Double)) throws -> Recorded {
        let take = try processTake(raw.data, sr: raw.sr)
        let f = DateFormatter()
        f.dateFormat = "HH:mm:ss"
        let s = SampleData(id: newSampleId("mic"), name: "Mic \(f.string(from: Date()))", channels: [take.data], sr: raw.sr,
                           root: take.root ?? 60, loop: false, builtin: false)
        addSample(s)
        return Recorded(sample: s, seconds: Double(take.data.count) / raw.sr, pitch: take.root.map { noteName($0) })
    }

    /// A microphone take becomes a one-layer sample patch, kept in the user's patches.
    public func recordedPatch(_ r: Recorded) {
        var l = SampleLayer()
        l.sampleId = r.sample.id
        l.loop = false
        l.common.velSens = 0.6
        l.common.amp = EnvParams(0.003, 0.3, 1, 0.25)
        var fx = Fx()
        fx.reverb = ReverbParams(mix: 0.15, size: 0.5, damp: 0.4)
        let p = Patch(name: r.sample.name, category: "User", master: 0.8, layers: [.sample(l)], fx: fx)
        panic()
        patch = p
        let tuning = r.pitch.map { "It was tuned from its detected pitch (\($0)), so it plays in tune across the keys." }
            ?? "No clear pitch was found, so middle C plays it as recorded."
        commitLibrary(UserLibrary.upsert(UserLibrary.loadPatches(), p), "Recorded \(Fmt.time(r.seconds)) and saved it as the patch “\(p.name)”. \(tuning)")
    }
}
