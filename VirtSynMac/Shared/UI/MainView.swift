// The whole instrument window (App.tsx's layout): header with the patch library, master and
// scope; the performance and layer stack; the effects column; and the keyboard footer.

import AppKit
import SwiftUI

/// Computer keyboard: A–; row plays, Z/X shift octave.
private let KEY_NOTES: [String: Int] = [
    "a": 0, "w": 1, "s": 2, "e": 3, "d": 4, "f": 5, "t": 6, "g": 7, "y": 8, "h": 9, "u": 10, "j": 11, "k": 12, "o": 13, "l": 14, "p": 15, ";": 16,
]

public struct VirtSynView: View {
    @Bindable var store: SynthStore

    public init(store: SynthStore) {
        self.store = store
    }

    public var body: some View {
        VStack(spacing: 0) {
            Header(store: store)
            ScrollView {
                HStack(alignment: .top, spacing: 14) {
                    LayerStack(store: store)
                    EffectsColumn(store: store).frame(width: 250)
                }
                .padding(.vertical, 14)
                .padding(.horizontal, 16)
            }
            .scrollIndicators(.visible)
            KeysFooter(store: store)
        }
        .font(.system(size: 13))
        .foregroundStyle(Theme.text)
        .tint(Theme.scope)
        .background(Theme.bg)
        .environment(\.colorScheme, .dark)
        .background(ComputerKeyboard(store: store))
        .onAppear { store.reloadLibraries() }
    }
}

// ---------------------------------------------------------------- header

private struct Header: View {
    @Bindable var store: SynthStore
    @State private var confirmDelete = false
    @State private var confirmReset = false

    var body: some View {
        let idx = store.currentPatchIndex
        let all = store.allPatches
        FlowRow(spacing: 20) {
            VStack(alignment: .leading, spacing: 0) {
                Text("VirtSyn").font(.system(size: 20, weight: .bold)).tracking(0.8)
                Text("Stacked stereo synthesizer").font(.system(size: 12)).foregroundStyle(Theme.muted)
            }

            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Button("◀") { store.stepPatch(-1) }.synthButton().accessibilityLabel("Previous patch")
                    SynthMenu(label: "Load patch", current: idx < 0 ? "(unsaved patch)" : all[idx].name, sections: patchSections, onPick: { store.loadPatchAt($0) }, width: 220)
                    Button("▶") { store.stepPatch(1) }.synthButton().accessibilityLabel("Next patch")
                    Text("\(all.count) patches").foregroundStyle(Theme.muted)
                }
                HStack(spacing: 6) {
                    TextField("Patch name", text: Binding(get: { store.patch.name }, set: { store.patch.name = String($0.prefix(60)) }))
                        .synthField(width: 180)
                        .disabled(store.readOnly)
                        .onSubmit { store.savePatch() }
                    Button("Save") { store.savePatch() }.synthButton().disabled(store.readOnly)
                    Button("Delete") { confirmDelete = true }.synthButton().disabled(!store.isUserPatch(idx))
                        .confirmationDialog("Delete your patch “\(store.patch.name)”?", isPresented: $confirmDelete) {
                            Button("Delete", role: .destructive) { store.deleteCurrentPatch() }
                        } message: { Text("This can't be undone.") }
                    Button("Import…") { FileCommands.importPatches(store) }.synthButton()
                    Button("Export") { FileCommands.exportPatch(store) }.synthButton()
                    Button("Export all") { FileCommands.exportBank(store) }.synthButton().disabled(store.userPatches.isEmpty)
                        .help("Save all of your saved patches as one file")
                }
                HStack(spacing: 6) {
                    Text(store.readOnly ? "Factory · read only" : "User · editable")
                        .foregroundStyle(store.readOnly ? Theme.muted : Theme.scope)
                        .frame(width: 122, alignment: .leading)
                    Button("Copy to User") { store.copyToUser() }.synthButton().disabled(!store.readOnly)
                        .help("Put this patch, with any changes you've made, in your User set")
                    Button("Copy all") { store.copyAllToUser() }.synthButton()
                        .help("Add every factory patch your User set doesn't have yet")
                    Button("Reset User to factory…") { confirmReset = true }.synthButton()
                        .help("Put the factory patches in your User set back to their original sound")
                        .confirmationDialog("Reset the User set to factory?", isPresented: $confirmReset) {
                            Button("Reset", role: .destructive) { store.resetUserToFactory() }
                        } message: {
                            let c = store.resetCounts
                            Text("\(c.back) User patches with a factory name go back to the original sound, losing your changes. \(c.added) missing factory patches are added. \(c.kept) patches of your own stay as they are. This can't be undone.")
                        }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(store.perf.parts.count > 1 ? "Patch library for part \(store.partIndex + 1)" : "Patch library")

            SynthSlider(label: "Master", value: $store.perf.master, min: 0, max: 1).frame(width: 160).padding(.top, 8)

            ScopeView(core: store.core)

            VStack(alignment: .trailing, spacing: 0) {
                if store.sampleRate > 0 {
                    Text("Audio on").fontWeight(.semibold).foregroundStyle(Theme.scope)
                    Text(String(format: "%.1f kHz · stereo", store.sampleRate / 1000)).foregroundStyle(Theme.muted)
                } else {
                    Text("Starting…").fontWeight(.semibold)
                }
                if store.host == .plugin {
                    Text("Audio Unit").foregroundStyle(Theme.muted)
                }
            }
            .font(.system(size: 12))
        }
        .padding(.vertical, 10)
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.panel)
        .overlay(alignment: .bottom) { Theme.line.frame(height: 1) }
    }

    private var patchSections: [(title: String?, items: [(Int, String)])] {
        var s: [(title: String?, items: [(Int, String)])] = []
        let u = store.userPatches.count
        for g in Factory.userGroups(store.userPatches) { s.append((g.label, g.items.map { ($0, store.userPatches[$0].name) })) }
        for g in Factory.groups {
            s.append((g.label, g.items.map { (u + $0, Factory.patches[$0].name) }))
        }
        return s
    }
}

// ---------------------------------------------------------------- layer stack

private struct LayerStack: View {
    @Bindable var store: SynthStore

    var body: some View {
        let patch = store.patch
        let full = patch.layers.count >= MAX_LAYERS
        let pi = store.partIndex
        VStack(alignment: .leading, spacing: 12) {
            if !store.notice.isEmpty {
                HStack(alignment: .top) {
                    Text(store.notice).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    Spacer()
                    Button { store.notice = "" } label: { Image(systemName: "xmark").foregroundStyle(Theme.muted) }.buttonStyle(.plain)
                        .accessibilityLabel("Dismiss")
                }
                .padding(.vertical, 8)
                .padding(.horizontal, 12)
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(Theme.line))
                .overlay(alignment: .leading) { Theme.scope.frame(width: 3).clipShape(UnevenRoundedRectangle(topLeadingRadius: 6, bottomLeadingRadius: 6)) }
            }
            PerformancePanel(store: store)
            if store.perf.parts.count > 1 {
                let color = Theme.partColors[pi % Theme.partColors.count]
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text("Part \(pi + 1) · \(patch.name.isEmpty ? "Untitled" : patch.name)").font(.system(size: 15, weight: .semibold)).foregroundStyle(color)
                    Text("The patch menu, layers and effects edit this part.").foregroundStyle(Theme.muted)
                }
            }
            ForEach(Array(patch.layers.enumerated()), id: \.element.id) { i, layer in
                LayerCard(store: store, layerId: layer.id, index: i)
            }
            if patch.layers.isEmpty {
                Text("The stack is empty. Add a layer to make sound.")
                    .foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity)
                    .padding(28)
                    .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.line, style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
            }
            FlowRow(spacing: 8) {
                Text("Add layer").foregroundStyle(Theme.muted).padding(.top, 5)
                ForEach(LayerType.allCases, id: \.self) { t in
                    Button(t.label) { store.addLayer(t) }
                        .synthButton(.pressed)
                        .synthAccent(Theme.color(for: t))
                        .disabled(full)
                }
                if full { Text("Maximum of \(MAX_LAYERS) layers").foregroundStyle(Theme.muted).padding(.top, 5) }
                if store.recorder != nil {
                    Text("or").foregroundStyle(Theme.muted).padding(.top, 5)
                    RecordButton(store: store, label: "Record mic → new sample patch") { store.recordedPatch($0) }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .topLeading)
    }
}

// ---------------------------------------------------------------- effects

private struct EffectsColumn: View {
    @Bindable var store: SynthStore

    var body: some View {
        let multi = store.perf.parts.count > 1
        let fx = Binding(get: { store.patch.fx }, set: { store.patch.fx = $0 })
        let arp = Binding(get: { store.patch.arp }, set: { store.patch.arp = $0 })
        let play = Binding(get: { store.patch.play }, set: { store.patch.play = $0 })
        VStack(alignment: .leading, spacing: 10) {
            Text(multi ? "Part \(store.partIndex + 1) effects" : "Stereo effects").font(.system(size: 15, weight: .semibold))
            SynthSlider(label: "Patch volume", value: Binding(get: { store.patch.master }, set: { store.patch.master = $0 }), min: 0, max: 1)
            SynthGroup(title: "Voice") {
                Segmented(label: "Voices", value: play.mono, options: [(false, "Poly"), (true, "Mono")])
                Segmented(label: "Glide", value: play.glide, options: [(.off, "Off"), (.portamento, "Porta"), (.glissando, "Gliss")])
                if store.patch.play.glide != .off {
                    SynthSlider(label: "Glide time", value: play.time, min: 0.01, max: 2, exp: true, format: Fmt.time)
                }
                if store.patch.play.mono {
                    CheckToggle(label: "Legato (only overlaps glide)", isOn: play.legato)
                }
            }
            SynthGroup(title: "Arpeggiator") {
                CheckToggle(label: "On", isOn: arp.on)
                ArpPicker(label: "Mode", value: arp.mode, options: ArpMode.allCases.map { ($0, $0.label) })
                ArpPicker(label: "Rate", value: arp.rate, options: ArpRate.allCases.map { ($0, $0.label) })
                SynthSlider(label: "Tempo", value: arp.bpm, min: 40, max: 240, step: 1, format: { "\(Int($0.rounded())) BPM" })
                if store.host == .plugin {
                    Text("Your DAW's tempo is used when it provides one.").font(.system(size: 11)).foregroundStyle(Theme.muted)
                }
                SynthSlider(label: "Octaves", int: arp.octaves, min: 1, max: 4)
                SynthSlider(label: "Gate", value: arp.gate, min: 0.05, max: 1, step: 0.05)
                SynthSlider(label: "Swing", value: arp.swing, min: 0.5, max: 0.75, step: 0.01)
                CheckToggle(label: "Latch (play on after release)", isOn: arp.latch)
                CheckToggle(label: "Hold (keep on patch change)", isOn: $store.arpHold)
            }
            SynthGroup(title: "Chorus") {
                SynthSlider(label: "Mix", value: fx.chorus.mix, min: 0, max: 1)
                SynthSlider(label: "Rate", value: fx.chorus.rate, min: 0.05, max: 6, exp: true, format: Fmt.hz)
                SynthSlider(label: "Depth", value: fx.chorus.depth, min: 0, max: 1)
            }
            SynthGroup(title: "Delay") {
                SynthSlider(label: "Mix", value: fx.delay.mix, min: 0, max: 1)
                SynthSlider(label: "Time", value: fx.delay.time, min: 0.03, max: 1.5, exp: true, format: Fmt.time)
                SynthSlider(label: "Feedback", value: fx.delay.feedback, min: 0, max: 0.95)
                CheckToggle(label: "Ping-pong (left ↔ right)", isOn: fx.delay.pingPong)
            }
            SynthGroup(title: "Reverb") {
                SynthSlider(label: "Mix", value: fx.reverb.mix, min: 0, max: 1)
                SynthSlider(label: "Size", value: fx.reverb.size, min: 0, max: 1)
                SynthSlider(label: "Damping", value: fx.reverb.damp, min: 0, max: 1)
            }
            Button("All notes off") { store.panic() }.synthButton(.ghost)
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 8).fill(Theme.panel))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.line))
    }
}

private struct ArpPicker<Value: Hashable>: View {
    let label: String
    @Binding var value: Value
    let options: [(Value, String)]

    var body: some View {
        HStack(spacing: 8) {
            Text(label).font(.system(size: 12)).foregroundStyle(Theme.muted).frame(width: 34, alignment: .leading)
            SynthMenu(label: "Arpeggiator \(label.lowercased())", current: options.first { $0.0 == value }?.1 ?? "",
                      sections: [(nil, options)], onPick: { value = $0 }, width: 160)
        }
    }
}

// ---------------------------------------------------------------- keyboard footer

private struct KeysFooter: View {
    @Bindable var store: SynthStore
    @State private var led = false

    var body: some View {
        let perf = store.perf
        let zones: [Zone] = perf.parts.count > 1 ? perf.parts.enumerated().filter { $0.element.enabled }.map { i, p in
            Zone(lo: p.lo, hi: p.hi, color: Theme.partColors[i % Theme.partColors.count],
                 label: "Part \(i + 1) (\(p.patch.name)): \(noteName(p.lo)) to \(noteName(p.hi))")
        } : []
        VStack(spacing: 8) {
            FlowRow(spacing: 16) {
                HStack(spacing: 8) {
                    Button("−") { store.octave = max(0, store.octave - 1) }.synthButton().accessibilityLabel("Octave down")
                    Text("Octave C\(store.octave)–C\(store.octave + 3)").monospacedDigit()
                    Button("+") { store.octave = min(5, store.octave + 1) }.synthButton().accessibilityLabel("Octave up")
                }
                MIDIStatusView(store: store, led: led)
                Text("Play with the mouse, a MIDI keyboard, or keys A–; (black keys on W E T Y U O P). Z/X shift octave.")
                    .foregroundStyle(Theme.muted).padding(.top, 5)
            }
            KeyboardView(octave: store.octave, active: store.active, zones: zones,
                         onNoteOn: { store.noteOn($0, $1) }, onNoteOff: { store.noteOff($0) })
        }
        .padding(.top, 8)
        .padding(.bottom, 12)
        .padding(.horizontal, 16)
        .background(Theme.panel)
        .overlay(alignment: .top) { Theme.line.frame(height: 1) }
        .onChange(of: store.midiBlink) {
            led = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { led = false }
        }
    }
}

private struct MIDIStatusView: View {
    @Bindable var store: SynthStore
    let led: Bool

    var body: some View {
        HStack(spacing: 8) {
            Circle().fill(led ? Theme.scope : Theme.line).frame(width: 8, height: 8)
            Text("MIDI").fontWeight(.semibold)
            if store.host == .plugin {
                Text("from the host").foregroundStyle(Theme.muted)
            } else if let m = store.midiInputs {
                if m.inputs.isEmpty {
                    Text(store.midiStatus.isEmpty ? "no keyboard detected — plug one in" : store.midiStatus).foregroundStyle(Theme.muted)
                } else {
                    SynthMenu(label: "MIDI input",
                              current: m.selectedInput == 0 ? "All inputs (\(m.inputs.count))" : (m.inputs.first { $0.id == m.selectedInput }?.name ?? "All inputs"),
                              sections: [(nil, [(0, "All inputs (\(m.inputs.count))")] + m.inputs.map { ($0.id, $0.name) })],
                              onPick: { m.selectedInput = $0 })
                    SynthMenu(label: "MIDI channel", current: m.channel == 0 ? "All channels" : "Channel \(m.channel)",
                              sections: [(nil, [(0, "All channels")] + (1...16).map { ($0, "Channel \($0)") })],
                              onPick: { m.channel = $0 })
                }
            } else {
                Text(store.midiStatus).foregroundStyle(Theme.muted)
            }
        }
    }
}

// ---------------------------------------------------------------- computer keyboard

/// Plays notes from the A–; row while the window is key and no text field is being edited.
private struct ComputerKeyboard: NSViewRepresentable {
    let store: SynthStore

    func makeNSView(context: Context) -> NSView {
        let v = MonitorView()
        v.store = store
        return v
    }

    func updateNSView(_ nsView: NSView, context: Context) {}

    final class MonitorView: NSView {
        weak var store: SynthStore?
        private var monitor: Any?
        private var held: [String: Int] = [:]

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let m = monitor { NSEvent.removeMonitor(m) }
            monitor = nil
            guard window != nil else {
                releaseAll()
                return
            }
            monitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .keyUp]) { [weak self] e in
                guard let self else { return e }
                return MainActor.assumeIsolated { self.handle(e) ? nil : e }
            }
            NotificationCenter.default.addObserver(self, selector: #selector(resigned), name: NSWindow.didResignKeyNotification, object: window)
        }

        @objc private func resigned() { releaseAll() }

        private func releaseAll() {
            for (_, n) in held { store?.noteOff(n) }
            held.removeAll()
        }

        /// Returns true if the key was used to play.
        private func handle(_ e: NSEvent) -> Bool {
            guard let store, let w = window, e.window === w else { return false }
            if w.firstResponder is NSTextView { return false } // typing in a text field
            let key = (e.charactersIgnoringModifiers ?? "").lowercased()
            if e.type == .keyUp {
                if let n = held.removeValue(forKey: key) {
                    store.noteOff(n)
                    return true
                }
                return false
            }
            if !e.modifierFlags.intersection([.command, .control, .option]).isEmpty { return false }
            if e.isARepeat { return KEY_NOTES[key] != nil || key == "z" || key == "x" }
            if key == "z" {
                store.octave = max(0, store.octave - 1)
                return true
            }
            if key == "x" {
                store.octave = min(5, store.octave + 1)
                return true
            }
            if let off = KEY_NOTES[key], held[key] == nil {
                let note = (store.octave + 2) * 12 + off
                held[key] = note
                store.noteOn(note, 0.8)
                return true
            }
            return false
        }

        deinit {
            if let m = monitor { NSEvent.removeMonitor(m) }
        }
    }
}

// ---------------------------------------------------------------- files

@MainActor
public enum FileCommands {
    public static func importPatches(_ store: SynthStore) {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.json]
        panel.allowsMultipleSelection = true
        panel.message = "Choose VirtSyn patch files (.virtsyn.json) to import"
        guard panel.runModal() == .OK, !panel.urls.isEmpty else { return }
        store.importPatches(panel.urls)
    }

    public static func exportPatch(_ store: SynthStore) {
        guard let (name, data) = store.exportPatchData() else { return }
        save(data, name, store)
    }

    public static func exportBank(_ store: SynthStore) {
        guard let (name, data) = store.exportBankData() else { return }
        save(data, name, store)
    }

    private static func save(_ data: Data, _ name: String, _ store: SynthStore) {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.json]
        panel.nameFieldStringValue = name
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            try data.write(to: url, options: .atomic)
            store.notice = "Saved “\(url.lastPathComponent)”."
        } catch {
            store.notice = "Couldn't save “\(url.lastPathComponent)”: \(error.localizedDescription)"
        }
    }
}

// ---------------------------------------------------------------- hosting

/// The view controller hosts (and the AUv3 extension) show.
public final class VirtSynViewController: NSViewController {
    private let store: SynthStore

    public init(store: SynthStore) {
        self.store = store
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    public override func loadView() {
        let host = NSHostingView(rootView: VirtSynView(store: store))
        host.frame = NSRect(x: 0, y: 0, width: 1180, height: 820)
        view = host
        preferredContentSize = NSSize(width: 1180, height: 820)
    }
}
