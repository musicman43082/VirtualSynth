import SwiftUI
import VirtSynKit

@main
struct VirtSynApp: App {
    @State private var host = AudioHost()

    var body: some Scene {
        Window("VirtSyn", id: "main") {
            Group {
                if let store = host.store {
                    VirtSynView(store: store)
                } else {
                    VStack(spacing: 8) {
                        Text(host.error.isEmpty ? "Starting audio…" : host.error)
                            .foregroundStyle(host.error.isEmpty ? Color.secondary : Color.red)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Color(red: 0.07, green: 0.08, blue: 0.09))
                }
            }
            .frame(minWidth: 900, minHeight: 640)
            .task { await host.start() }
        }
        .defaultSize(width: 1240, height: 880)
        .commands {
            CommandGroup(replacing: .newItem) {}
            CommandGroup(after: .newItem) {
                Button("Import Patches…") { if let s = host.store { FileCommands.importPatches(s) } }
                    .keyboardShortcut("o")
                Button("Export Patch…") { if let s = host.store { FileCommands.exportPatch(s) } }
                    .keyboardShortcut("e")
                Button("Export All Patches…") { if let s = host.store { FileCommands.exportBank(s) } }
                    .keyboardShortcut("e", modifiers: [.command, .shift])
                Divider()
                Button("Save Patch") { host.store?.savePatch() }
                    .keyboardShortcut("s")
                Button("Save Performance") { host.store?.savePerf() }
                    .keyboardShortcut("s", modifiers: [.command, .shift])
            }
            CommandMenu("Play") {
                Button("All Notes Off") { host.store?.panic() }
                    .keyboardShortcut(".", modifiers: .command)
                Divider()
                Button("Previous Patch") { if let s = host.store { s.loadPatchAt(s.currentPatchIndex - 1) } }
                    .keyboardShortcut(.leftArrow, modifiers: [.command, .option])
                Button("Next Patch") { if let s = host.store { s.loadPatchAt(s.currentPatchIndex + 1) } }
                    .keyboardShortcut(.rightArrow, modifiers: [.command, .option])
            }
        }
    }
}
