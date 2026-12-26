// One layer of the stack: its mix strip, its engine's controls, amp envelope and LFO (LayerCard.tsx).

import SwiftUI
import UniformTypeIdentifiers

struct LayerCard: View {
    @Bindable var store: SynthStore
    let layerId: String
    let index: Int

    private var layer: Binding<Layer> {
        Binding(get: { store.layer(layerId) ?? .make(.analog) }, set: { store.setLayer(layerId, $0) })
    }

    private var common: Binding<LayerCommon> {
        Binding(get: { layer.wrappedValue.common }, set: { layer.wrappedValue.common = $0 })
    }

    var body: some View {
        let l = layer.wrappedValue
        let accent = Theme.color(for: l.type)
        VStack(spacing: 0) {
            HStack(spacing: 16) {
                Text("\(index + 1) · \(l.type.label)".uppercased())
                    .font(.system(size: 13, weight: .bold)).tracking(0.8)
                    .foregroundStyle(accent)
                    .frame(minWidth: 96, alignment: .leading)
                CheckToggle(label: "On", isOn: common.enabled)
                HStack(spacing: 16) {
                    SynthSlider(label: "Level", value: common.level, min: 0, max: 1)
                    SynthSlider(label: "Pan", value: common.pan, min: -1, max: 1, format: Fmt.pan)
                }
                .frame(minWidth: 220, maxWidth: 420)
                Spacer()
                Button("Remove") { store.removeLayer(layerId) }.synthButton(.ghost)
                    .accessibilityLabel("Remove layer \(index + 1)")
            }
            .padding(.vertical, 8)
            .padding(.horizontal, 12)
            Divider().overlay(Theme.line)

            VStack(spacing: 10) {
                switch l.type {
                case .fm: FMWide(layer: layer)
                case .sample: SampleWide(store: store, layer: layer, layerId: layerId)
                case .analog: EmptyView()
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 190), spacing: 10, alignment: .top)], alignment: .leading, spacing: 10) {
                    switch l.type {
                    case .analog: AnalogGroups(layer: layer)
                    case .sample: SampleToneGroup(layer: layer)
                    case .fm: EmptyView()
                    }
                    SynthGroup(title: "Amp envelope") {
                        EnvSliders(value: common.amp)
                        SynthSlider(label: "Velocity", value: common.velSens, min: 0, max: 1)
                    }
                    SynthGroup(title: "Pitch & LFO") {
                        SynthSlider(label: "Transpose", value: common.transpose, min: -24, max: 24, step: 1, format: Fmt.semi)
                        SynthSlider(label: "Fine", value: common.fine, min: -50, max: 50, step: 1, format: Fmt.cents)
                        SynthSlider(label: "LFO rate", value: common.lfo.rate, min: 0.05, max: 20, exp: true, format: Fmt.hz)
                        SynthSlider(label: "→ Pitch", value: common.lfo.pitch, min: 0, max: 100, step: 1, format: Fmt.cents)
                        if l.type != .fm {
                            SynthSlider(label: "→ Filter", value: common.lfo.filter, min: 0, max: 1)
                        }
                        SynthSlider(label: "→ Pan", value: common.lfo.pan, min: 0, max: 1)
                    }
                }
            }
            .padding(12)
            .opacity(l.common.enabled ? 1 : 0.4)
        }
        .background(RoundedRectangle(cornerRadius: 8).fill(Theme.panel))
        .overlay(alignment: .leading) {
            UnevenRoundedRectangle(topLeadingRadius: 8, bottomLeadingRadius: 8).fill(accent).frame(width: 4)
        }
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.line))
        .synthAccent(accent)
    }
}

// ---------------------------------------------------------------- analog

private struct AnalogGroups: View {
    @Binding var layer: Layer

    private var a: Binding<AnalogLayer> {
        Binding(get: { if case let .analog(x) = layer { x } else { AnalogLayer() } }, set: { layer = .analog($0) })
    }

    var body: some View {
        SynthGroup(title: "Oscillators") {
            Segmented(label: "Waveform", value: a.wave, options: [(0, "Saw"), (1, "Pulse"), (2, "Tri"), (3, "Sine")])
            if a.wrappedValue.wave == 1 {
                SynthSlider(label: "Pulse width", value: a.pw, min: 0.05, max: 0.95)
            }
            SynthSlider(label: "Osc level", value: a.osc, min: 0, max: 1)
            SynthSlider(label: "Unison", int: a.unison, min: 1, max: 7)
            SynthSlider(label: "Detune", value: a.detune, min: 0, max: 60, step: 0.5, format: Fmt.cents)
            SynthSlider(label: "Stereo spread", value: a.spread, min: 0, max: 1)
            SynthSlider(label: "Sub", value: a.sub, min: 0, max: 1)
            SynthSlider(label: "Noise", value: a.noise, min: 0, max: 1)
        }
        SynthGroup(title: "Filter") {
            Segmented(label: "Filter type", value: a.filterType, options: [(0, "Low"), (1, "Band"), (2, "High")])
            SynthSlider(label: "Cutoff", value: a.cutoff, min: 30, max: 18000, exp: true, format: Fmt.hz)
            SynthSlider(label: "Resonance", value: a.res, min: 0, max: 1)
            SynthSlider(label: "Env amount", value: a.envAmt, min: -1, max: 1, format: Fmt.bipolar)
            SynthSlider(label: "Key track", value: a.keyTrack, min: 0, max: 1)
        }
        SynthGroup(title: "Filter envelope") {
            EnvSliders(value: a.fenv)
        }
    }
}

// ---------------------------------------------------------------- FM

private struct AlgoDiagram: View {
    let algo: FMAlgo
    let color: Color

    var body: some View {
        Canvas { g, size in
            let s = size.width / 78
            let cols = algo.pos.map(\.0).max() ?? 0
            let rows = algo.pos.map(\.1).max() ?? 0
            func x(_ c: Double) -> Double { (39 + (c - cols / 2) * 12.5) * s }
            func y(_ r: Double) -> Double { (39 - (r - rows / 2) * 12.5) * s }
            for (target, mods) in algo.mods.enumerated() {
                for m in mods {
                    var p = Path()
                    p.move(to: CGPoint(x: x(algo.pos[m].0), y: y(algo.pos[m].1)))
                    p.addLine(to: CGPoint(x: x(algo.pos[target].0), y: y(algo.pos[target].1)))
                    g.stroke(p, with: .color(color.opacity(0.6)), lineWidth: 1.5)
                }
            }
            for (i, (c, r)) in algo.pos.enumerated() {
                let carrier = algo.carriers.contains(i)
                let rect = CGRect(x: x(c) - 5 * s, y: y(r) - 5 * s, width: 10 * s, height: 10 * s)
                let box = Path(roundedRect: rect, cornerRadius: 2 * s)
                g.fill(box, with: .color(carrier ? color : Theme.panel))
                g.stroke(box, with: .color(color), lineWidth: 1.2)
                g.draw(Text("\(i + 1)").font(.system(size: 7.5 * s, weight: .bold)).foregroundStyle(carrier ? Theme.panel : color),
                       at: CGPoint(x: x(c), y: y(r)))
            }
        }
        .frame(width: 74, height: 74)
    }
}

private struct FMWide: View {
    @Binding var layer: Layer
    @Environment(\.synthAccent) private var accent

    private var f: Binding<FMLayer> {
        Binding(get: { if case let .fm(x) = layer { x } else { FMLayer() } }, set: { layer = .fm($0) })
    }

    var body: some View {
        let algo = FM_ALGOS[(0..<FM_ALGOS.count).contains(f.wrappedValue.algorithm) ? f.wrappedValue.algorithm : 0]
        SynthGroup(title: "Algorithm") {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 80, maximum: 80), spacing: 6)], alignment: .leading, spacing: 6) {
                ForEach(0..<FM_ALGOS.count, id: \.self) { i in
                    let on = i == f.wrappedValue.algorithm
                    Button { f.wrappedValue.algorithm = i } label: {
                        AlgoDiagram(algo: FM_ALGOS[i], color: on ? accent : Theme.muted)
                            .padding(2)
                            .background(RoundedRectangle(cornerRadius: 6).fill(on ? accent.opacity(0.18) : Theme.panel2))
                            .overlay(RoundedRectangle(cornerRadius: 6).stroke(on ? accent : Theme.line))
                    }
                    .buttonStyle(.plain)
                    .help("Algorithm \(i + 1) — filled boxes are carriers")
                    .accessibilityLabel("Algorithm \(i + 1)")
                }
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 16)], spacing: 8) {
                SynthSlider(label: "Op \(algo.fb + 1) feedback", value: f.feedback, min: 0, max: 1)
                SynthSlider(label: "Stereo detune", value: f.detune, min: 0, max: 30, step: 0.5, format: { $0 == 0 ? "mono" : Fmt.cents($0) })
                SynthSlider(label: "Stereo spread", value: f.spread, min: 0, max: 1)
            }
        }
        SynthGroup(title: "Operators") {
            ForEach(0..<FM_OPS, id: \.self) { i in
                let carrier = algo.carriers.contains(i)
                HStack(alignment: .center, spacing: 12) {
                    Text("\(i + 1)").font(.system(size: 13, weight: .bold))
                        .foregroundStyle(carrier ? Theme.panel : accent)
                        .frame(width: 24, height: 24)
                        .background(RoundedRectangle(cornerRadius: 5).fill(carrier ? accent : .clear))
                        .overlay(RoundedRectangle(cornerRadius: 5).stroke(accent, lineWidth: 1.5))
                        .help(carrier ? "Carrier" : "Modulator")
                    SynthSlider(label: "Ratio", value: f.ops[i].ratio, min: 0.25, max: 16, step: 0.01, format: Fmt.ratio)
                    SynthSlider(label: "Level", value: f.ops[i].level, min: 0, max: 1)
                    EnvSliders(value: f.ops[i].env)
                }
            }
        }
    }
}

// ---------------------------------------------------------------- sample

private struct SampleToneGroup: View {
    @Binding var layer: Layer

    private var s: Binding<SampleLayer> {
        Binding(get: { if case let .sample(x) = layer { x } else { SampleLayer() } }, set: { layer = .sample($0) })
    }

    var body: some View {
        SynthGroup(title: "Tone & width") {
            SynthSlider(label: "Stereo width", value: s.width, min: 0, max: 2, format: { $0 == 0 ? "mono" : Fmt.pct($0) })
            SynthSlider(label: "Low-pass", value: s.cutoff, min: 100, max: 20000, exp: true, format: { $0 >= 19000 ? "open" : Fmt.hz($0) })
            SynthSlider(label: "Resonance", value: s.res, min: 0, max: 1)
        }
    }
}

private struct SampleWide: View {
    @Bindable var store: SynthStore
    @Binding var layer: Layer
    let layerId: String
    @State private var editing = false
    @State private var sel: (Double, Double) = (0, 1)
    @State private var confirmDelete = false

    private var s: Binding<SampleLayer> {
        Binding(get: { if case let .sample(x) = layer { x } else { SampleLayer() } }, set: { layer = .sample($0) })
    }

    var body: some View {
        let sl = s.wrappedValue
        let id = sl.sampleId
        let current = store.sampleList.first { $0.id == id }
        let missing = current == nil
        let playing = store.previewId == id
        let whole = sel.0 <= 0 && sel.1 >= 1
        let editable = current.map { !$0.builtin } ?? false
        let data = store.sample(id)

        SynthGroup(title: "Sample") {
            HStack(spacing: 12) {
                SynthMenu(label: "Sample", current: current?.name ?? "(missing sample)",
                          sections: [(nil, store.sampleList.map { ($0.id, $0.name) })],
                          onPick: { newId in
                              let d = store.sample(newId)
                              var n = sl
                              n.sampleId = newId
                              n.loop = d?.loop ?? false
                              n.loopStart = 0
                              n.loopEnd = 1
                              n.start = 0
                              s.wrappedValue = n
                          }, width: 200)
                Button("Load audio file…") { pickAudio() }.synthButton()
                if store.host == .standalone, store.recorder != nil {
                    RecordButton(store: store, label: "Record mic") { r in
                        var n = s.wrappedValue
                        n.sampleId = r.sample.id
                        n.loop = false
                        n.loopStart = 0
                        n.loopEnd = 1
                        n.start = 0
                        s.wrappedValue = n
                        store.notice = "Recorded \(Fmt.time(r.seconds))" + (r.pitch.map { ", tuned from its detected pitch (\($0))" } ?? "") + "."
                    }
                }
                CheckToggle(label: "Loop", isOn: s.loop)
                Spacer(minLength: 0)
            }
            HStack(spacing: 12) {
                Button(playing ? "■ Stop" : editing && !whole ? "▶ Play selection" : "▶ Play sample") {
                    if playing { store.stopPreview() } else { store.previewSample(id, from: editing ? sel.0 : 0, to: editing ? sel.1 : 1) }
                }
                .synthButton(playing ? .pressed : .normal)
                .disabled(missing)
                .help("Plays the sample on its own at its original pitch, without the layer's envelope, filter or effects")
                Button("Edit sample") { editing.toggle() }
                    .synthButton(editing ? .pressed : .normal)
                    .disabled(missing)
                if editable, let current {
                    Button("Delete sample") { confirmDelete = true }
                        .synthButton(.ghost)
                        .confirmationDialog("Delete the sample “\(current.name)”?", isPresented: $confirmDelete) {
                            Button("Delete", role: .destructive) {
                                store.removeSample(current.id)
                                editing = false
                            }
                        } message: {
                            Text("Any patch that uses it will fall silent. This can't be undone.")
                        }
                }
                Spacer(minLength: 0)
            }
            WaveformView(sample: data, rev: current?.rev ?? -1, layer: sl, sel: $sel, selecting: editing && editable)
            if editing, let current, !editable {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Built-in samples can't be changed or deleted. Make a copy to edit; this layer will switch to it.").foregroundStyle(Theme.muted)
                    Button("Make an editable copy") {
                        if let copy = store.copySample(current.id) { s.wrappedValue.sampleId = copy.id }
                    }
                    .synthButton()
                }
            }
            if editing, editable, let current {
                SampleEditor(store: store, sample: current, sel: $sel, whole: whole) {
                    sel = (0, 1)
                    var n = s.wrappedValue
                    n.start = 0
                    n.loopStart = 0
                    n.loopEnd = 1
                    s.wrappedValue = n
                }
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 16)], spacing: 8) {
                SynthSlider(label: "Start", value: s.start, min: 0, max: 0.95)
                if sl.loop {
                    SynthSlider(label: "Loop start", value: Binding(get: { sl.loopStart }, set: { s.wrappedValue.loopStart = min($0, s.wrappedValue.loopEnd - 0.001) }),
                                min: 0, max: 1, step: 0.001, format: { String(format: "%.1f%%", $0 * 100) })
                    SynthSlider(label: "Loop end", value: Binding(get: { sl.loopEnd }, set: { s.wrappedValue.loopEnd = max($0, s.wrappedValue.loopStart + 0.001) }),
                                min: 0, max: 1, step: 0.001, format: { String(format: "%.1f%%", $0 * 100) })
                }
            }
        }
        // The selection belongs to one sample: start over when the layer switches to another.
        .onChange(of: id) { sel = (0, 1) }
    }

    private func pickAudio() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.audio]
        panel.allowsMultipleSelection = false
        panel.message = "Choose an audio file to load into this layer"
        guard panel.runModal() == .OK, let url = panel.url else { return }
        store.upload(layerId: layerId, url: url)
    }
}

private struct SampleEditor: View {
    @Bindable var store: SynthStore
    let sample: SampleInfo
    @Binding var sel: (Double, Double)
    let whole: Bool
    let lengthChanged: () -> Void
    @State private var name = ""

    private func edit(_ op: SampleEditOp) {
        do {
            try store.editSample(sample.id, op, from: sel.0, to: sel.1)
            if op == .trim || op == .cut { lengthChanged() }
            store.notice = ""
        } catch {
            store.notice = (error as? SampleEditError)?.message ?? "That edit could not be applied."
        }
    }

    var body: some View {
        let part = whole ? "the whole sample" : "the selection"
        let root = store.sample(sample.id)?.root ?? 60
        let rootNote = Int(root.rounded())
        let rootCents = Int(((root - Double(rootNote)) * 100).rounded())
        VStack(alignment: .leading, spacing: 8) {
            Text("Drag across the waveform to select part of it; click it to select everything again. Edits change the sample in every patch that uses it.")
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            FlowRow {
                Button("Trim to selection") { edit(.trim) }.disabled(whole).help("Keep only the selection")
                Button("Cut selection") { edit(.cut) }.disabled(whole).help("Remove the selection and close the gap")
                Button("Fade in") { edit(.fadeIn) }.help("Fade in across \(part)")
                Button("Fade out") { edit(.fadeOut) }.help("Fade out across \(part)")
                Button("Reverse") { edit(.reverse) }.help("Reverse \(part)")
                Button("Silence") { edit(.silence) }.disabled(whole).help("Replace the selection with silence")
                Button("Normalise") { edit(.normalize) }.help("Bring the loudest point of the whole sample up to full level")
                Button("Undo") {
                    store.undoSample(sample.id)
                    lengthChanged()
                }
                .synthButton(.ghost)
                .disabled(!sample.canUndo)
            }
            .synthButton()
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 16)], alignment: .leading, spacing: 8) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Name").font(.system(size: 12)).foregroundStyle(Theme.muted)
                    TextField("Name", text: Binding(get: { sample.name }, set: { store.renameSample(sample.id, $0) })).synthField()
                }
                SynthSlider(label: "Root note", value: Binding(get: { Double(rootNote) }, set: { store.setSampleRoot(sample.id, $0.rounded() + Double(rootCents) / 100) }),
                            min: 0, max: 127, step: 1, format: Fmt.note)
                SynthSlider(label: "Root fine", value: Binding(get: { Double(rootCents) }, set: { store.setSampleRoot(sample.id, Double(rootNote) + $0.rounded() / 100) }),
                            min: -50, max: 50, step: 1, format: Fmt.cents)
                Button("Detect pitch") {
                    if let s = store.sample(sample.id), let r = detectRoot(s) {
                        store.setSampleRoot(sample.id, r)
                        store.notice = "Root note set to \(noteName(r)) from the detected pitch."
                    } else {
                        store.notice = "No clear pitch was found in this sample. Set the root note by hand."
                    }
                }
                .synthButton()
                .help("Work out the sample's pitch and set the root note from it, so it plays in tune")
            }
        }
    }
}

/// Waveform with loop region, start marker and (when editing) a draggable selection.
private struct WaveformView: View {
    let sample: SampleData?
    let rev: Int
    let layer: SampleLayer
    @Binding var sel: (Double, Double)
    let selecting: Bool
    @Environment(\.synthAccent) private var accent
    @State private var anchor: Double?
    @State private var moved = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            GeometryReader { geo in
                Canvas { g, size in draw(g, size) }
                    .id(rev)
                    .contentShape(Rectangle())
                    .gesture(selecting ? DragGesture(minimumDistance: 0)
                        .onChanged { v in
                            let f = min(1, max(0, v.location.x / geo.size.width))
                            if anchor == nil {
                                anchor = min(1, max(0, v.startLocation.x / geo.size.width))
                                moved = false
                            }
                            guard let a = anchor else { return }
                            if !moved && abs(f - a) * geo.size.width < 3 { return }
                            moved = true
                            sel = (min(a, f), max(a, f))
                        }
                        .onEnded { _ in
                            // A plain click (no drag) selects everything again.
                            if !moved { sel = (0, 1) }
                            anchor = nil
                        } : nil)
                    .onHover { inside in
                        if selecting && inside { NSCursor.crosshair.push() } else { NSCursor.pop() }
                    }
            }
            .frame(height: 90)
            .background(RoundedRectangle(cornerRadius: 6).fill(Theme.bg))
            .overlay(RoundedRectangle(cornerRadius: 6).stroke(Theme.line))
            Text(info).font(.system(size: 11)).foregroundStyle(Theme.muted)
        }
    }

    private var info: String {
        guard let s = sample else { return "Sample not loaded" }
        let secs = s.seconds
        var t = "\(s.channels.count == 2 ? "Stereo" : "Mono") · \(Fmt.time(secs))"
        if selecting && (sel.0 > 0 || sel.1 < 1) { t += " · selected \(Fmt.time(sel.0 * secs)) to \(Fmt.time(sel.1 * secs))" }
        return t
    }

    private func draw(_ g: GraphicsContext, _ size: CGSize) {
        guard let s = sample, s.length > 0 else { return }
        let w = size.width, h = size.height
        let n = s.length
        if layer.loop {
            g.fill(Path(CGRect(x: layer.loopStart * w, y: 0, width: max(1, (layer.loopEnd - layer.loopStart) * w), height: h)), with: .color(accent.opacity(0.18)))
        }
        // One lane per channel, min/max per pixel column.
        let lanes = s.channels.count
        for (c, ch) in s.channels.enumerated() {
            let laneH = h / Double(lanes)
            let mid = laneH * (Double(c) + 0.5)
            var p = Path()
            ch.withUnsafeBufferPointer { buf in
                for px in 0..<Int(w) {
                    let a = Int(Double(px) / w * Double(n))
                    let b = max(a + 1, Int(Double(px + 1) / w * Double(n)))
                    let stride = max(1, (b - a) / 64)
                    var lo: Float = 1, hi: Float = -1
                    var i = a
                    while i < min(b, n) {
                        let v = buf[i]
                        if v < lo { lo = v }
                        if v > hi { hi = v }
                        i += stride
                    }
                    if hi < lo { continue }
                    let y0 = mid - Double(hi) * laneH * 0.46
                    let y1 = mid - Double(lo) * laneH * 0.46
                    p.addRect(CGRect(x: Double(px), y: y0, width: 1, height: max(1, y1 - y0)))
                }
            }
            g.fill(p, with: .color(accent))
        }
        g.fill(Path(CGRect(x: min(w - 1, layer.start * w), y: 0, width: 1, height: h)), with: .color(Theme.text))
        if selecting && (sel.0 > 0 || sel.1 < 1) {
            // Dim what lies outside the edit selection and mark its edges.
            g.fill(Path(CGRect(x: 0, y: 0, width: sel.0 * w, height: h)), with: .color(.black.opacity(0.55)))
            g.fill(Path(CGRect(x: sel.1 * w, y: 0, width: w - sel.1 * w, height: h)), with: .color(.black.opacity(0.55)))
            g.fill(Path(CGRect(x: min(w - 2, sel.0 * w), y: 0, width: 2, height: h)), with: .color(Theme.text))
            g.fill(Path(CGRect(x: max(0, sel.1 * w - 2), y: 0, width: 2, height: h)), with: .color(Theme.text))
        }
    }
}

/// Lays children out left to right, wrapping onto new lines as needed.
struct FlowRow: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxW = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, rowH: CGFloat = 0, widest: CGFloat = 0
        for v in subviews {
            let s = v.sizeThatFits(.unspecified)
            if x > 0 && x + s.width > maxW {
                y += rowH + spacing
                x = 0
                rowH = 0
            }
            x += s.width + spacing
            rowH = max(rowH, s.height)
            widest = max(widest, x - spacing)
        }
        return CGSize(width: proposal.width ?? widest, height: y + rowH)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, rowH: CGFloat = 0
        for v in subviews {
            let s = v.sizeThatFits(.unspecified)
            if x > bounds.minX && x + s.width > bounds.maxX {
                y += rowH + spacing
                x = bounds.minX
                rowH = 0
            }
            v.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(s))
            x += s.width + spacing
            rowH = max(rowH, s.height)
        }
    }
}
