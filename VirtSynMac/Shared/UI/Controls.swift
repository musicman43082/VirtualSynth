// The look of the web app (styles.css) and its small controls (controls.tsx), in SwiftUI.

import SwiftUI

public enum Theme {
    static let bg = Color(hex: 0x121418)
    static let panel = Color(hex: 0x1B1E24)
    static let panel2 = Color(hex: 0x23272F)
    static let line = Color(hex: 0x343A45)
    static let text = Color(hex: 0xE8E5DE)
    static let muted = Color(hex: 0x9AA0AB)
    static let analog = Color(hex: 0xF0A63C)
    static let fm = Color(hex: 0x4FC8BF)
    static let sample = Color(hex: 0xB594F6)
    static let scope = Color(hex: 0x7FD9A2)
    static let hot = Color(hex: 0xF0655A)

    /// One colour per part, shared with the zone strip above the keyboard.
    static let partColors = [analog, fm, sample, scope]

    static func color(for type: LayerType) -> Color {
        switch type {
        case .analog: analog
        case .fm: fm
        case .sample: sample
        }
    }
}

extension Color {
    init(hex: UInt32) {
        self.init(.sRGB, red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}

private struct AccentKey: EnvironmentKey {
    static let defaultValue = Theme.scope
}

extension EnvironmentValues {
    /// The colour of whatever section a control sits in (layer type or part).
    var synthAccent: Color {
        get { self[AccentKey.self] }
        set { self[AccentKey.self] = newValue }
    }
}

extension View {
    func synthAccent(_ c: Color) -> some View { environment(\.synthAccent, c) }
}

public enum Fmt {
    static func pct(_ v: Double) -> String { "\(Int((v * 100).rounded()))%" }
    static func hz(_ v: Double) -> String {
        v >= 1000 ? String(format: v >= 10000 ? "%.1f kHz" : "%.2f kHz", v / 1000) : (v < 10 ? String(format: "%.2f Hz", v) : "\(Int(v.rounded())) Hz")
    }
    public static func time(_ v: Double) -> String { v >= 1 ? String(format: "%.2f s", v) : "\(Int((v * 1000).rounded())) ms" }
    static func pan(_ v: Double) -> String { abs(v) < 0.005 ? "C" : "\(v < 0 ? "L" : "R")\(Int((abs(v) * 100).rounded()))" }
    static func semi(_ v: Double) -> String { "\(v > 0 ? "+" : "")\(Int(v.rounded())) st" }
    static func cents(_ v: Double) -> String { "\(v > 0 ? "+" : "")\(Int(v.rounded())) ¢" }
    static func bipolar(_ v: Double) -> String { "\(v > 0 ? "+" : "")\(Int((v * 100).rounded()))%" }
    static func int(_ v: Double) -> String { "\(Int(v.rounded()))" }
    static func ratio(_ v: Double) -> String { String(format: "×%.2f", v) }
    static func note(_ v: Double) -> String { noteName(v) }
}

// ---------------------------------------------------------------- slider

/// Label and value above a thin track, like the web app's range inputs.
struct SynthSlider: View {
    let label: String
    @Binding var value: Double
    let min: Double
    let max: Double
    var step: Double? = nil
    /// Exponential mapping, for frequencies and times (min must be > 0).
    var exp = false
    var format: (Double) -> String = Fmt.pct

    @Environment(\.synthAccent) private var accent
    @State private var dragStart: Double?

    private var position: Double {
        let v = Swift.min(max, Swift.max(min, value))
        if exp { return log(v / min) / log(max / min) }
        return max == min ? 0 : (v - min) / (max - min)
    }

    private func valueAt(_ pos: Double) -> Double {
        let p = Swift.min(1, Swift.max(0, pos))
        if exp { return min * pow(max / min, (p * 1000).rounded() / 1000) }
        var v = min + p * (max - min)
        if let step { v = (v / step).rounded() * step }
        return Swift.min(max, Swift.max(min, v))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                Text(label).foregroundStyle(Theme.muted).lineLimit(1)
                Spacer(minLength: 4)
                Text(format(value)).foregroundStyle(Theme.text).lineLimit(1).monospacedDigit()
            }
            .font(.system(size: 12))
            GeometryReader { geo in
                let w = geo.size.width
                ZStack(alignment: .leading) {
                    Capsule().fill(Theme.line).frame(height: 4)
                    Capsule().fill(accent).frame(width: Swift.max(4, w * position), height: 4)
                    Circle().fill(accent).frame(width: 12, height: 12)
                        .offset(x: Swift.max(0, Swift.min(w - 12, w * position - 6)))
                }
                .frame(height: 14)
                .contentShape(Rectangle())
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .onChanged { g in
                            // Fine adjustment with Option held, like most audio software.
                            let moved = g.translation.width / Swift.max(1, w)
                            if NSEvent.modifierFlags.contains(.option) {
                                // Anchor so the knob doesn't jump when Option goes down mid-drag.
                                if dragStart == nil { dragStart = position - moved * 0.1 }
                                value = valueAt(dragStart! + moved * 0.1)
                            } else {
                                dragStart = nil
                                value = valueAt(g.location.x / Swift.max(1, w))
                            }
                        }
                        .onEnded { _ in dragStart = nil },
                )
            }
            .frame(height: 14)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityValue(format(value))
        .accessibilityAdjustableAction { dir in
            let delta = 0.01
            value = valueAt(position + (dir == .increment ? delta : -delta))
        }
    }
}

extension SynthSlider {
    /// Integer-valued slider bound to an Int.
    init(label: String, int: Binding<Int>, min: Int, max: Int, format: @escaping (Double) -> String = Fmt.int) {
        self.init(label: label, value: Binding(get: { Double(int.wrappedValue) }, set: { int.wrappedValue = Int($0.rounded()) }),
                  min: Double(min), max: Double(max), step: 1, format: format)
    }
}

// ---------------------------------------------------------------- group, segmented, toggle

/// A titled box (the web app's fieldset).
struct SynthGroup<Content: View>: View {
    let title: String
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title.uppercased())
                .font(.system(size: 11))
                .tracking(0.9)
                .foregroundStyle(Theme.muted)
            content
        }
        .padding(.horizontal, 10)
        .padding(.top, 6)
        .padding(.bottom, 10)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .overlay(RoundedRectangle(cornerRadius: 6).stroke(Theme.line))
    }
}

struct Segmented<T: Hashable>: View {
    let label: String
    @Binding var value: T
    let options: [(T, String)]
    @Environment(\.synthAccent) private var accent

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Array(options.enumerated()), id: \.offset) { _, o in
                let on = o.0 == value
                Button { value = o.0 } label: {
                    Text(o.1).frame(maxWidth: .infinity).padding(.vertical, 4)
                        .foregroundStyle(on ? accent : Theme.text)
                        .background(on ? accent.opacity(0.18) : Theme.panel2)
                        .overlay(Rectangle().stroke(on ? accent : Theme.line, lineWidth: 1))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .font(.system(size: 13))
        .clipShape(RoundedRectangle(cornerRadius: 6))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(label)
    }
}

struct CheckToggle: View {
    let label: String
    @Binding var isOn: Bool
    @Environment(\.synthAccent) private var accent

    var body: some View {
        Button { isOn.toggle() } label: {
            HStack(spacing: 6) {
                RoundedRectangle(cornerRadius: 3)
                    .fill(isOn ? accent : Color.clear)
                    .overlay(RoundedRectangle(cornerRadius: 3).stroke(isOn ? accent : Theme.muted, lineWidth: 1.2))
                    .overlay(Image(systemName: "checkmark").font(.system(size: 9, weight: .bold)).foregroundStyle(Theme.panel).opacity(isOn ? 1 : 0))
                    .frame(width: 14, height: 14)
                Text(label)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}

struct EnvSliders: View {
    @Binding var value: EnvParams

    var body: some View {
        SynthSlider(label: "Attack", value: $value.a, min: 0.001, max: 8, exp: true, format: Fmt.time)
        SynthSlider(label: "Decay", value: $value.d, min: 0.005, max: 8, exp: true, format: Fmt.time)
        SynthSlider(label: "Sustain", value: $value.s, min: 0, max: 1)
        SynthSlider(label: "Release", value: $value.r, min: 0.005, max: 8, exp: true, format: Fmt.time)
    }
}

// ---------------------------------------------------------------- buttons and fields

struct SynthButtonStyle: ButtonStyle {
    enum Kind { case normal, ghost, primary, pressed }
    var kind: Kind = .normal
    @Environment(\.isEnabled) private var enabled
    @Environment(\.synthAccent) private var accent

    func makeBody(configuration: Configuration) -> some View {
        let fg: Color = switch kind {
        case .ghost: Theme.muted
        case .primary: Color(hex: 0x0D1F14)
        case .pressed: accent
        case .normal: Theme.text
        }
        let bg: Color = switch kind {
        case .ghost: .clear
        case .primary: Theme.scope
        case .pressed: accent.opacity(0.18)
        case .normal: Theme.panel2
        }
        let border: Color = switch kind {
        case .primary: Theme.scope
        case .pressed: accent
        default: Theme.line
        }
        return configuration.label
            .font(.system(size: 13, weight: kind == .primary ? .semibold : .regular))
            .padding(.vertical, 5)
            .padding(.horizontal, 10)
            .foregroundStyle(fg)
            .background(RoundedRectangle(cornerRadius: 6).fill(bg))
            .overlay(RoundedRectangle(cornerRadius: 6).stroke(border))
            .opacity(enabled ? (configuration.isPressed ? 0.75 : 1) : 0.45)
            .contentShape(RoundedRectangle(cornerRadius: 6))
    }
}

extension View {
    func synthButton(_ kind: SynthButtonStyle.Kind = .normal) -> some View { buttonStyle(SynthButtonStyle(kind: kind)) }

    func synthField(width: CGFloat? = nil) -> some View {
        textFieldStyle(.plain)
            .padding(.vertical, 5)
            .padding(.horizontal, 8)
            .frame(width: width)
            .background(RoundedRectangle(cornerRadius: 6).fill(Theme.bg))
            .overlay(RoundedRectangle(cornerRadius: 6).stroke(Theme.line))
    }
}

/// A dropdown with sections, styled like the web app's selects.
struct SynthMenu<Value: Hashable>: View {
    let label: String
    let current: String
    let sections: [(title: String?, items: [(Value, String)])]
    let onPick: (Value) -> Void
    var width: CGFloat? = nil

    var body: some View {
        Menu {
            ForEach(Array(sections.enumerated()), id: \.offset) { _, sec in
                if let t = sec.title {
                    Section(t) { items(sec.items) }
                } else {
                    items(sec.items)
                }
            }
        } label: {
            HStack {
                Text(current).lineLimit(1)
                Spacer(minLength: 4)
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 9)).foregroundStyle(Theme.muted)
            }
            .padding(.vertical, 5)
            .padding(.horizontal, 8)
            .frame(width: width)
            .background(RoundedRectangle(cornerRadius: 6).fill(Theme.panel2))
            .overlay(RoundedRectangle(cornerRadius: 6).stroke(Theme.line))
            .contentShape(Rectangle())
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize(horizontal: width == nil, vertical: true)
        .accessibilityLabel(label)
        .accessibilityValue(current)
    }

    @ViewBuilder
    private func items(_ list: [(Value, String)]) -> some View {
        ForEach(Array(list.enumerated()), id: \.offset) { _, item in
            Button(item.1) { onPick(item.0) }
        }
    }
}
