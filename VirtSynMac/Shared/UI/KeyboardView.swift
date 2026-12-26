// Three-octave on-screen keyboard with the parts' key zones drawn above it (Keyboard.tsx),
// and the stereo vectorscope with L/R meters (Scope.tsx).

import SwiftUI

struct Zone {
    let lo: Int
    let hi: Int
    let color: Color
    let label: String
}

private let OCTAVES = 3
private let BLACK: Set<Int> = [1, 3, 6, 8, 10]
private let NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"]

struct KeyboardView: View {
    let octave: Int // octave of the lowest key
    let active: Set<Int>
    let zones: [Zone]
    let onNoteOn: (Int, Double) -> Void
    let onNoteOff: (Int) -> Void

    @State private var held: Int?

    private var low: Int { (octave + 1) * 12 }
    private var high: Int { low + OCTAVES * 12 }
    private var notes: [Int] { Array(low...high) }
    private var whites: [Int] { notes.filter { !BLACK.contains($0 % 12) } }

    /// Left edge of a key, as a fraction of the keyboard width.
    private func edge(_ n: Int) -> Double {
        if n <= low { return 0 }
        if n > high { return 1 }
        let ww = 1 / Double(whites.count)
        let below = Double(whites.filter { $0 < n }.count)
        return BLACK.contains(n % 12) ? below * ww - ww * 0.3 : below * ww
    }

    /// Note and velocity under a point: lower on the key plays harder.
    private func hit(_ p: CGPoint, _ size: CGSize) -> (Int, Double)? {
        guard p.x >= 0, p.x < size.width, p.y >= 0, p.y < size.height else { return nil }
        let ww = size.width / Double(whites.count)
        let blackH = size.height * 0.62
        if p.y < blackH {
            for n in notes where BLACK.contains(n % 12) {
                let x = edge(n) * size.width
                if p.x >= x && p.x < x + ww * 0.6 { return (n, 0.35 + 0.65 * min(1, max(0, p.y / blackH))) }
            }
        }
        let i = min(whites.count - 1, Int(p.x / ww))
        return (whites[i], 0.35 + 0.65 * min(1, max(0, p.y / size.height)))
    }

    var body: some View {
        VStack(spacing: 2) {
            if !zones.isEmpty {
                GeometryReader { geo in
                    VStack(spacing: 2) {
                        ForEach(Array(zones.enumerated()), id: \.offset) { _, z in
                            ZStack(alignment: .leading) {
                                Color.clear
                                if z.hi >= low && z.lo <= high {
                                    let l = edge(z.lo), r = edge(z.hi + 1)
                                    RoundedRectangle(cornerRadius: 2).fill(z.color)
                                        .frame(width: max(0.006, r - l) * geo.size.width, height: 4)
                                        .offset(x: l * geo.size.width)
                                        .help(z.label)
                                }
                            }
                            .frame(height: 4)
                            .accessibilityLabel(z.label)
                        }
                    }
                }
                .frame(height: CGFloat(zones.count) * 6)
            }
            GeometryReader { geo in
                let size = geo.size
                let ww = size.width / Double(whites.count)
                ZStack(alignment: .topLeading) {
                    ForEach(Array(whites.enumerated()), id: \.element) { i, n in
                        let down = active.contains(n)
                        ZStack(alignment: .bottom) {
                            UnevenRoundedRectangle(bottomLeadingRadius: 4, bottomTrailingRadius: 4)
                                .fill(down ? Theme.scope : Theme.text)
                            UnevenRoundedRectangle(bottomLeadingRadius: 4, bottomTrailingRadius: 4)
                                .stroke(Theme.bg, lineWidth: 1)
                            if n % 12 == 0 {
                                Text("C\(n / 12 - 1)").font(.system(size: 10)).foregroundStyle(Color(hex: 0x555A63)).padding(.bottom, 5)
                            }
                        }
                        .frame(width: ww, height: size.height)
                        .offset(x: Double(i) * ww)
                    }
                    ForEach(notes.filter { BLACK.contains($0 % 12) }, id: \.self) { n in
                        let down = active.contains(n)
                        UnevenRoundedRectangle(bottomLeadingRadius: 3, bottomTrailingRadius: 3)
                            .fill(down ? Theme.scope : Color(hex: 0x1A1C21))
                            .overlay(UnevenRoundedRectangle(bottomLeadingRadius: 3, bottomTrailingRadius: 3).stroke(Theme.bg))
                            .frame(width: ww * 0.6, height: size.height * 0.62)
                            .offset(x: edge(n) * size.width)
                            .help(NAMES[n % 12])
                    }
                }
                // The keys are placed with offsets, which don't size the stack: give it the full
                // keyboard frame so the hit area below covers every key, not just the first.
                .frame(width: size.width, height: size.height, alignment: .topLeading)
                .contentShape(Rectangle())
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .onChanged { g in
                            let h = hit(g.location, size)
                            if h?.0 == held { return }
                            if let prev = held { onNoteOff(prev) }
                            if let h {
                                held = h.0
                                onNoteOn(h.0, h.1)
                            } else {
                                held = nil
                            }
                        }
                        .onEnded { _ in
                            if let prev = held { onNoteOff(prev) }
                            held = nil
                        },
                )
            }
            .frame(minHeight: 90, idealHeight: 120, maxHeight: 140)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Keyboard, C\(octave) to C\(octave + 3)")
    }
}

/// Stereo vectorscope (mid is vertical, side is horizontal) with L/R peak meters.
struct ScopeView: View {
    let core: SynthEngineCore
    @State private var peaks = PeakState()

    final class PeakState {
        var l: Float = 0
        var r: Float = 0
    }

    private let size: CGFloat = 72
    private let meterW: CGFloat = 26

    var body: some View {
        TimelineView(.animation) { _ in
            Canvas { g, _ in
                let c = size / 2
                var cross = Path()
                cross.move(to: CGPoint(x: c, y: 4))
                cross.addLine(to: CGPoint(x: c, y: size - 4))
                cross.move(to: CGPoint(x: 4, y: c))
                cross.addLine(to: CGPoint(x: size - 4, y: c))
                g.stroke(cross, with: .color(Theme.line), lineWidth: 1)

                let w = core.scopeWrite.load(ordering: .acquiring)
                var trace = Path()
                var pl: Float = 0, pr: Float = 0
                for i in 0..<1024 {
                    let idx = (w &- 1024 &+ i) & 2047
                    let l = CGFloat(core.scopeL[idx]), r = CGFloat(core.scopeR[idx])
                    pl = max(pl, abs(Float(l)))
                    pr = max(pr, abs(Float(r)))
                    let p = CGPoint(x: c + (r - l) * 0.707 * c, y: c - (l + r) * 0.707 * c)
                    if i == 0 { trace.move(to: p) } else { trace.addLine(to: p) }
                }
                g.opacity = 0.75
                g.stroke(trace, with: .color(Theme.scope), lineWidth: 1)
                g.opacity = 1

                peaks.l = max(pl, peaks.l * 0.92)
                peaks.r = max(pr, peaks.r * 0.92)
                for (i, p) in [peaks.l, peaks.r].enumerated() {
                    let x = size + 6 + CGFloat(i) * 10
                    let h = CGFloat(min(1, p)) * (size - 8)
                    g.fill(Path(CGRect(x: x, y: 4, width: 7, height: size - 8)), with: .color(Theme.line))
                    g.fill(Path(CGRect(x: x, y: size - 4 - h, width: 7, height: h)), with: .color(p > 0.95 ? Theme.hot : Theme.scope))
                }
            }
        }
        .frame(width: size + meterW, height: size)
        .background(RoundedRectangle(cornerRadius: 6).fill(Theme.bg))
        .overlay(RoundedRectangle(cornerRadius: 6).stroke(Theme.line))
        .accessibilityLabel("Stereo vectorscope and left/right level meters")
    }
}
