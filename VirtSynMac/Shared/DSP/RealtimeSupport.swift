// Lock-free plumbing between the main thread and the audio render thread.

import Synchronization

/// Single-producer, single-consumer ring of plain values. push and pop never block or allocate.
public final class SPSCRing<T: BitwiseCopyable>: @unchecked Sendable {
    private let cap: Int
    private let buf: UnsafeMutablePointer<T>
    private let head = Atomic<Int>(0) // next write
    private let tail = Atomic<Int>(0) // next read

    public init(capacity: Int) {
        cap = capacity
        buf = .allocate(capacity: capacity)
    }

    deinit { buf.deallocate() }

    @discardableResult
    public func push(_ v: T) -> Bool {
        let h = head.load(ordering: .relaxed)
        let t = tail.load(ordering: .acquiring)
        if h - t >= cap { return false }
        buf[h % cap] = v
        head.store(h + 1, ordering: .releasing)
        return true
    }

    public func pop() -> T? {
        let t = tail.load(ordering: .relaxed)
        let h = head.load(ordering: .acquiring)
        if t == h { return nil }
        let v = buf[t % cap]
        tail.store(t + 1, ordering: .releasing)
        return v
    }
}

/// A short MIDI message headed for the engine (3 bytes is all VirtSyn uses).
public struct MIDIMessage: BitwiseCopyable, Sendable {
    public var status: UInt8
    public var data1: UInt8
    public var data2: UInt8

    public init(_ status: UInt8, _ data1: UInt8, _ data2: UInt8 = 0) {
        self.status = status; self.data1 = data1; self.data2 = data2
    }
}

/// Something the render thread tells the UI about.
public struct EngineEvent: BitwiseCopyable, Sendable {
    public enum Kind: UInt8, Sendable, BitwiseCopyable {
        case noteOn, noteOff, program, midiActivity, previewEnded, parameter, panic
    }

    public var kind: Kind
    public var a: Int32
    public var b: Float
}

/// Small, fast, allocation-free random numbers for noise and phase scattering.
struct XorShift {
    var s: UInt64 = 0x9E37_79B9_7F4A_7C15

    @inline(__always)
    mutating func next() -> Double {
        s ^= s << 13
        s ^= s >> 7
        s ^= s << 17
        return Double(s >> 11) * (1.0 / 9_007_199_254_740_992.0)
    }
}
