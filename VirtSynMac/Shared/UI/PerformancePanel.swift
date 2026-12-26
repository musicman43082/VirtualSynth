// Performance browser, keyboard split and the part strips (PerformancePanel.tsx), and the
// microphone record button (RecordButton.tsx).

import SwiftUI

struct PerformancePanel: View {
    @Bindable var store: SynthStore
    @State private var splitAt = 60
    @State private var confirmDelete = false

    var body: some View {
        let perf = store.perf
        let idx = store.perfIndex
        let total = store.allPerfs.count
        let allFull = perf.parts.allSatisfy { $0.lo == 0 && $0.hi == 127 }

        VStack(alignment: .leading, spacing: 10) {
            FlowRow(spacing: 8) {
                Text("PERFORMANCE").font(.system(size: 12, weight: .semibold)).tracking(0.9).foregroundStyle(Theme.muted).padding(.top, 6)
                Button("◀") { store.loadPerfAt((idx - 1 + total) % total) }.synthButton().accessibilityLabel("Previous performance")
                SynthMenu(label: "Load performance", current: idx < 0 ? "(unsaved performance)" : store.allPerfs[idx].name, sections: perfSections, onPick: { store.loadPerfAt($0) }, width: 200)
                Button("▶") { store.loadPerfAt((idx + 1) % max(1, total)) }.synthButton().accessibilityLabel("Next performance")
                TextField("Performance name", text: $store.perf.name).synthField(width: 170).onSubmit { store.savePerf() }
                Button("Save") { store.savePerf() }.synthButton()
                Button("Delete") { confirmDelete = true }.synthButton().disabled(!store.canDeletePerf)
                    .confirmationDialog("Delete your performance “\(perf.name)”?", isPresented: $confirmDelete) {
                        Button("Delete", role: .destructive) { store.deleteCurrentPerf() }
                    } message: { Text("This can't be undone.") }
                HStack(spacing: 6) {
                    Text("Split at").foregroundStyle(Theme.muted)
                    SynthMenu(label: "Split point", current: noteName(splitAt), sections: [(nil, (36...96).map { ($0, noteName($0)) })], onPick: { splitAt = $0 }, width: 70)
                    Button("Split") { store.split(at: splitAt) }.synthButton().help("Part 1 plays below the split point, part 2 from it upward")
                    Button("Layer all") { store.layerAll() }.synthButton().disabled(allFull).help("Give every part the whole keyboard, so they all sound together")
                }
                .padding(.leading, 8)
            }

            LazyVGrid(columns: [GridItem(.adaptive(minimum: 200), spacing: 10, alignment: .top)], alignment: .leading, spacing: 10) {
                ForEach(Array(perf.parts.enumerated()), id: \.element.id) { i, part in
                    PartStrip(store: store, partId: part.id, index: i)
                }
                if perf.parts.count < MAX_PARTS {
                    Button { store.addPart() } label: {
                        VStack(spacing: 2) {
                            Text("+ Add part").foregroundStyle(Theme.text)
                            Text("layer another patch").font(.system(size: 12)).foregroundStyle(Theme.muted)
                        }
                        .frame(maxWidth: .infinity, minHeight: 120)
                        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.line, style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 8).fill(Theme.panel))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.line))
    }

    private var perfSections: [(title: String?, items: [(Int, String)])] {
        var s: [(title: String?, items: [(Int, String)])] = []
        if !store.userPerfs.isEmpty { s.append(("Your performances", store.userPerfs.enumerated().map { ($0.offset, $0.element.name) })) }
        s.append(("Factory", Factory.performances.enumerated().map { (store.userPerfs.count + $0.offset, $0.element.name) }))
        return s
    }
}

private struct PartStrip: View {
    @Bindable var store: SynthStore
    let partId: String
    let index: Int

    private func bind<T>(_ kp: WritableKeyPath<Part, T>) -> Binding<T> {
        Binding(get: { store.perf.parts.first { $0.id == partId }?[keyPath: kp] ?? Part(patch: Patch(name: "", layers: []))[keyPath: kp] },
                set: { v in store.setPart(partId) { $0[keyPath: kp] = v } })
    }

    var body: some View {
        let part = store.perf.parts.first { $0.id == partId }
        let color = Theme.partColors[index % Theme.partColors.count]
        let selected = store.selectedPartId == partId
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Button { store.selectedPartId = partId } label: {
                    VStack(alignment: .leading, spacing: 0) {
                        Text("PART \(index + 1)").font(.system(size: 11, weight: .bold)).tracking(0.8).foregroundStyle(color)
                        Text(part?.patch.name.isEmpty == false ? part!.patch.name : "Untitled").lineLimit(1)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help("Edit this part's patch below")
                CheckToggle(label: "On", isOn: bind(\.enabled))
                Button("✕") { store.removePart(partId) }.synthButton(.ghost).disabled(store.perf.parts.count < 2)
                    .accessibilityLabel("Remove part \(index + 1)")
            }
            SynthSlider(label: "Level", value: bind(\.level), min: 0, max: 1)
            SynthSlider(label: "Pan", value: bind(\.pan), min: -1, max: 1, format: Fmt.pan)
            SynthSlider(label: "Low key", value: Binding(get: { Double(part?.lo ?? 0) }, set: { v in store.setPart(partId) { $0.lo = min(Int(v.rounded()), $0.hi) } }),
                        min: 0, max: 127, step: 1, format: Fmt.note)
            SynthSlider(label: "High key", value: Binding(get: { Double(part?.hi ?? 127) }, set: { v in store.setPart(partId) { $0.hi = max(Int(v.rounded()), $0.lo) } }),
                        min: 0, max: 127, step: 1, format: Fmt.note)
            SynthSlider(label: "Transpose", int: bind(\.transpose), min: -36, max: 36, format: Fmt.semi)
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 8).fill(selected ? color.opacity(0.1) : Theme.panel2.opacity(0.5)))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(selected ? color : Theme.line, lineWidth: selected ? 1.5 : 1))
        .opacity(part?.enabled == false ? 0.55 : 1)
        .synthAccent(color)
    }
}

/// Records the microphone into a new sample: click to start, click again (or wait for the limit) to stop.
struct RecordButton: View {
    @Bindable var store: SynthStore
    let label: String
    let onRecorded: (Recorded) -> Void

    enum Phase { case idle, arming, recording, saving }
    @State private var phase = Phase.idle
    @State private var seconds = 0.0
    @State private var level: Float = 0

    var body: some View {
        if phase == .recording {
            Button { Task { await stop() } } label: {
                HStack(spacing: 6) {
                    Text("■ Stop · \(String(format: "%.1f", seconds)) s")
                    ZStack(alignment: .leading) {
                        Capsule().fill(Theme.line)
                        Capsule().fill(Theme.hot).frame(width: 40 * CGFloat(min(1, sqrt(level))))
                    }
                    .frame(width: 40, height: 4)
                }
                .foregroundStyle(Theme.hot)
            }
            .synthButton()
            .accessibilityLabel("Stop recording (\(String(format: "%.1f", seconds)) of \(Int(SynthStore.maxRecordSeconds)) seconds)")
        } else {
            Button { Task { await start() } } label: {
                HStack(spacing: 4) {
                    Text("●").foregroundStyle(Theme.hot)
                    Text(phase == .arming ? "Waiting for microphone…" : phase == .saving ? "Saving…" : label)
                }
            }
            .synthButton()
            .disabled(phase != .idle)
        }
    }

    private func start() async {
        guard let rec = store.recorder else { return }
        phase = .arming
        seconds = 0
        do {
            try await rec.start { peak, s in
                level = peak
                seconds = s
                if s >= SynthStore.maxRecordSeconds { Task { await stop() } }
            }
            phase = .recording
        } catch {
            store.notice = error.localizedDescription
            phase = .idle
        }
    }

    private func stop() async {
        guard phase == .recording, let rec = store.recorder else { return }
        phase = .saving
        if let raw = await rec.stop() {
            do {
                onRecorded(try store.finishRecording(raw))
            } catch {
                store.notice = error.localizedDescription
            }
        } else {
            store.notice = "Nothing was being recorded."
        }
        phase = .idle
    }
}
