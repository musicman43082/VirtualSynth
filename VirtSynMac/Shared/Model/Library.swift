// Factory bank, the user's saved patches and performances, and JSON import/export.
// Port of library.ts and presets.ts. The user's library lives in the App Group container,
// so the standalone app and the Audio Unit see the same patches and samples.

import Foundation

public enum Factory {
    private struct Bundle: Decodable {
        let patches: [Patch]
        let performances: [Performance]
        let categories: [String]
    }

    private static let bank: Bundle = {
        let b = Foundation.Bundle(for: BundleToken.self)
        guard let url = b.url(forResource: "FactoryPresets", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let bank = try? JSONDecoder().decode(Bundle.self, from: data)
        else { return Bundle(patches: [Patch(name: "Init", layers: [.make(.analog)])], performances: [], categories: ["Other"]) }
        return bank
    }()

    public static var patches: [Patch] { bank.patches }
    public static var performances: [Performance] { bank.performances }
    public static var categories: [String] { bank.categories }

    /// What a patch is made of. Mono patches get their own group whatever they are built from.
    private static func type(of p: Patch) -> String {
        if p.play.mono { return "Mono" }
        let types = Set(p.layers.map(\.type))
        guard types.count == 1, let t = types.first else { return "Hybrid" }
        return t.label
    }

    private static let types = ["Analog", "Mono", "FM", "Sample", "Hybrid"]

    /// The User set for the patch menu, by type. Items are indices into the list.
    public static func userGroups(_ list: [Patch]) -> [(label: String, items: [Int])] {
        let typed = list.map(type(of:))
        return types.map { t in (label: "User · \(t)", items: list.indices.filter { typed[$0] == t }) }.filter { !$0.items.isEmpty }
    }

    /// The factory bank as the patch menu shows it: by type, then category. Items are indices into `patches`.
    public static let groups: [(label: String, items: [Int])] = {
        let typed = patches.map(type(of:))
        return types.flatMap { t in
            categories.map { cat in
                (label: "Factory · \(t) · \(cat)", items: patches.indices.filter { typed[$0] == t && patches[$0].category == cat })
            }
        }.filter { !$0.items.isEmpty }
    }()
}

final class BundleToken {}

public enum LibraryFile {
    static let format = "virtsyn-patch"
    static let version = 2

    private struct Single: Encodable {
        let format = LibraryFile.format
        let version = LibraryFile.version
        let patch: Patch
    }

    private struct Bank: Encodable {
        let format = LibraryFile.format
        let version = LibraryFile.version
        let patches: [Patch]
    }

    static func encoder() -> JSONEncoder {
        let e = JSONEncoder()
        e.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return e
    }

    public static func exportPatch(_ p: Patch) throws -> Data { try encoder().encode(Single(patch: p)) }
    public static func exportBank(_ list: [Patch]) throws -> Data { try encoder().encode(Bank(patches: list)) }

    /// File name the web app would give the download.
    public static func safeName(_ s: String) -> String {
        let kept = s.unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) || $0 == "_" || $0 == "-" || $0 == " " }
        let t = String(String.UnicodeScalarView(kept)).trimmingCharacters(in: .whitespaces)
            .split(whereSeparator: { $0.isWhitespace }).joined(separator: "-")
        return t.isEmpty ? "patch" : t
    }

    /// Read a single-patch or bank file. Throws if nothing in it is a patch.
    public static func importPatches(_ data: Data) throws -> [Patch] {
        // Accepts: [patch…], { patches: [...] }, { patch: {...} }, or a bare patch.
        struct Wrapper: Decodable {
            let list: [Patch]
            init(from decoder: Decoder) throws {
                if var arr = try? decoder.unkeyedContainer() {
                    list = Wrapper.lenient(&arr)
                    return
                }
                let c = try decoder.container(keyedBy: AnyKey.self)
                if var arr = try? c.nestedUnkeyedContainer(forKey: AnyKey("patches")) {
                    list = Wrapper.lenient(&arr)
                } else if let pc = try? c.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("patch")), let p = Patch.normalize(pc) {
                    list = [p]
                } else if let p = Patch.normalize(c) {
                    list = [p]
                } else {
                    list = []
                }
            }

            static func lenient(_ arr: inout UnkeyedDecodingContainer) -> [Patch] {
                var out: [Patch] = []
                while !arr.isAtEnd {
                    if let pc = try? arr.nestedContainer(keyedBy: AnyKey.self) {
                        if let p = Patch.normalize(pc) { out.append(p) }
                    } else {
                        _ = try? arr.decode(AnyDecodable.self)
                    }
                }
                return out
            }
        }
        let list = try JSONDecoder().decode(Wrapper.self, from: data).list
        if list.isEmpty { throw CocoaError(.fileReadCorruptFile) }
        return list
    }
}

/// Where the shared library lives: the App Group container when it is available, otherwise
/// the process's own Application Support folder (patches then just aren't shared).
public enum LibraryLocation {
    /// macOS-style (team-prefixed) group: unlike "group.…" ids it needs no provisioning profile.
    public static let appGroup = "PATW8HJXA4.com.michaelkennedy.VirtSyn"

    public static let root: URL = {
        let fm = FileManager.default
        let base = fm.containerURL(forSecurityApplicationGroupIdentifier: appGroup)?
            .appendingPathComponent("Library/Application Support", isDirectory: true)
            ?? fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let dir = base.appendingPathComponent("VirtSyn", isDirectory: true)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }()

    static var patchesFile: URL { root.appendingPathComponent("patches.json") }
    static var performancesFile: URL { root.appendingPathComponent("performances.json") }
    public static var samplesDir: URL {
        let d = root.appendingPathComponent("samples", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }
}

public enum UserLibrary {
    public static func loadPatches() -> [Patch] { load(LibraryLocation.patchesFile) }
    public static func loadPerformances() -> [Performance] { load(LibraryLocation.performancesFile) }

    /// Returns false if the write failed (disk full, permissions).
    @discardableResult
    public static func store(_ list: [Patch]) -> Bool { write(list, LibraryLocation.patchesFile) }

    @discardableResult
    public static func store(_ list: [Performance]) -> Bool { write(list, LibraryLocation.performancesFile) }

    /// Insert or replace by name, keeping the list sorted.
    public static func upsert(_ list: [Patch], _ patch: Patch) -> [Patch] {
        var p = patch.cloned()
        p.category = "User"
        return (list.filter { $0.name != p.name } + [p]).sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
    }

    /// The name itself, or with a number added if the User set already has it.
    public static func freeName(_ list: [Patch], _ name: String) -> String {
        let taken = Set(list.map(\.name))
        if !taken.contains(name) { return name }
        var n = 2
        while taken.contains("\(name.prefix(56)) \(n)") { n += 1 }
        return "\(name.prefix(56)) \(n)"
    }

    /// Add every factory patch the User set doesn't have yet. Nothing already there changes.
    public static func copyMissing(_ list: [Patch], _ factory: [Patch]) -> [Patch] {
        let have = Set(list.map(\.name))
        return factory.filter { !have.contains($0.name) }.reduce(list) { upsert($0, $1) }
    }

    /// Put every factory patch back to its original in the User set. Patches under other names stay.
    public static func resetToFactory(_ list: [Patch], _ factory: [Patch]) -> [Patch] {
        factory.reduce(list) { upsert($0, $1) }
    }

    public static func upsert(_ list: [Performance], _ perf: Performance) -> [Performance] {
        var p = perf.cloned()
        p.category = "User"
        return (list.filter { $0.name != p.name } + [p]).sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
    }

    private struct Lenient<T: Decodable>: Decodable {
        var items: [T] = []
        init(from decoder: Decoder) throws {
            var arr = try decoder.unkeyedContainer()
            while !arr.isAtEnd {
                if let v = try? arr.decode(T.self) { items.append(v) } else { _ = try? arr.decode(AnyDecodable.self) }
            }
        }
    }

    private static func load<T: Decodable>(_ url: URL) -> [T] {
        // Unreadable library: start empty rather than fail.
        guard let data = try? Data(contentsOf: url), let l = try? JSONDecoder().decode(Lenient<T>.self, from: data) else { return [] }
        return l.items
    }

    private static func write<T: Encodable>(_ v: T, _ url: URL) -> Bool {
        do {
            try JSONEncoder().encode(v).write(to: url, options: .atomic)
            return true
        } catch {
            return false
        }
    }
}
