// Entry point of the AUv3 extension: hosts ask this view controller for the audio unit and its view.

import CoreAudioKit
import SwiftUI
import VirtSynKit

public final class AudioUnitViewController: AUViewController, AUAudioUnitFactory {
    private var audioUnit: VirtSynAudioUnit?
    private var hosted: NSViewController?

    public override func loadView() {
        view = NSView(frame: NSRect(x: 0, y: 0, width: 1180, height: 820))
        preferredContentSize = NSSize(width: 1180, height: 820)
        if audioUnit != nil { attachUI() }
    }

    nonisolated public func createAudioUnit(with componentDescription: AudioComponentDescription) throws -> AUAudioUnit {
        let au = try VirtSynAudioUnit(componentDescription: componentDescription, options: [])
        DispatchQueue.main.async {
            self.audioUnit = au
            if self.isViewLoaded { self.attachUI() }
        }
        return au
    }

    @MainActor
    private func attachUI() {
        guard hosted == nil, let au = audioUnit else { return }
        let vc = au.makeViewController()
        addChild(vc)
        vc.view.frame = view.bounds
        vc.view.autoresizingMask = [.width, .height]
        view.addSubview(vc.view)
        hosted = vc
    }
}
