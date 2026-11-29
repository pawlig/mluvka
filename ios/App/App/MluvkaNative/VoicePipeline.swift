import Foundation

struct VoiceSettings {
    var mode = "ptt"
    var threshold: Float = 0.035
    var gain: Float = 1
    var microphone = false
    var deafen = false
    var volume: Float = 1
    var quality = "high"
}

/// Vstup může mít libovolnou délku; odtud dál vždy přesně 20 ms / 960 vzorků.
struct AudioFramer {
    private var samples = [Float]()
    mutating func append(_ input: [Float]) -> [[Float]] {
        samples.append(contentsOf: input)
        var frames = [[Float]]()
        var offset = 0
        while samples.count - offset >= 960 {
            frames.append(Array(samples[offset..<(offset + 960)]))
            offset += 960
        }
        if offset > 0 { samples.removeFirst(offset) }
        return frames
    }
}

struct VoiceResult {
    let rms: Float
    let talking: Bool
    let frames: [[Float]]
}

/// Stejná historie, hangover, fade a pending rámec jako webový AudioEngine.
struct VoiceGate {
    private var history = [[Float]]()
    private var pending: [Float]?
    private var lastVoice = -Double.infinity
    private var transmitting = false

    mutating func process(_ input: [Float], settings s: VoiceSettings, ptt: Bool,
                          ready: Bool, now: Double) -> VoiceResult {
        let gained = input.map { $0 * s.gain }
        let rms = sqrt(gained.reduce(Float(0)) { $0 + $1 * $1 } / Float(gained.count))
        let pcm = gained.map { max(-1, min(1, $0)) }
        let permitted = ready && !s.microphone && !s.deafen
        if permitted && rms >= s.threshold { lastVoice = now }
        let active = permitted && (s.mode == "always" || (s.mode == "ptt" && ptt) ||
                                  (s.mode == "vad" && now - lastVoice < 0.4))
        var output = [[Float]]()
        if !permitted {
            history.removeAll(); pending = nil; lastVoice = -.infinity
        } else if active {
            if !transmitting {
                var first = s.mode == "vad" ? history + [pcm] : [pcm]
                history.removeAll()
                Self.fade(&first[0], start: true)
                for frame in first {
                    if let previous = pending { output.append(previous) }
                    pending = frame
                }
            } else {
                if let previous = pending { output.append(previous) }
                pending = pcm
            }
        } else {
            if var previous = pending {
                Self.fade(&previous, start: false)
                output.append(previous); pending = nil
            }
            if s.mode == "vad" {
                history.append(pcm)
                if history.count > 5 { history.removeFirst() }
            }
        }
        transmitting = active
        return VoiceResult(rms: rms, talking: active, frames: output)
    }
    private static func fade(_ frame: inout [Float], start: Bool) {
        for i in 0..<480 {
            let index = start ? i : frame.count - 1 - i
            frame[index] *= Float(i) / 480
        }
    }
}

struct DownlinkPacket {
    let sequence: UInt32
    let opus: Data
    init?(_ data: Data) {
        let bytes = [UInt8](data)
        guard bytes.count >= 6, bytes.count <= 1280, bytes[0] == 4 else { return nil }
        sequence = UInt32(bytes[1]) | (UInt32(bytes[2]) << 8) |
                   (UInt32(bytes[3]) << 16) | (UInt32(bytes[4]) << 24)
        opus = Data(bytes.dropFirst(5))
    }
}

struct PacketSequence {
    private var expected: UInt32?
    /// nil = starý/duplicitní paket, jinak počet chybějících rámců pro PLC (max. 3).
    mutating func accept(_ sequence: UInt32) -> Int? {
        let delta = expected.map { Int32(bitPattern: sequence &- $0) } ?? 0
        guard delta >= 0 else { return nil }
        expected = sequence &+ 1
        return delta <= 3 ? Int(delta) : 0
    }
}

/// Pevná paměť, prebuffer 60 ms, strop 200 ms; pouze krátký zámek při kopii vzorků.
final class PlaybackRing {
    private let lock = NSLock()
    private var storage = [Float](repeating: 0, count: 9600)
    private var head = 0
    private var count = 0
    private var primed = false
    private(set) var underruns = 0
    private(set) var droppedSamples = 0
    func clear() {
        lock.lock(); defer { lock.unlock() }
        head = 0; count = 0; primed = false
    }
    func append(_ samples: [Float]) {
        lock.lock(); defer { lock.unlock() }
        for sample in samples {
            if count == storage.count {
                head = (head + 1) % storage.count
                count -= 1; droppedSamples += 1
            }
            storage[(head + count) % storage.count] = sample
            count += 1
        }
    }
    func render(_ output: UnsafeMutablePointer<Float>, frames: Int) {
        lock.lock(); defer { lock.unlock() }
        if !primed && count >= 2880 { primed = true }
        var starved = false
        for i in 0..<frames {
            if primed && count > 0 {
                output[i] = storage[head]
                head = (head + 1) % storage.count; count -= 1
            } else { output[i] = 0; starved = true }
        }
        if primed && starved { underruns += 1; primed = false }
    }
}

/// Shodný burst budget jako web: historie VAD smí vyjít naráz, dlouhodobě 50/s.
struct CaptureBudget {
    private var tokens = 8.0
    private var at: Double?
    mutating func take(now: Double) -> Bool {
        if let at { tokens = min(8, tokens + max(0, now - at) * 50) }
        at = now
        guard tokens >= 1 else { return false }
        tokens -= 1
        return true
    }
}
