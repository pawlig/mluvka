import Foundation

@main
struct VoicePipelineTests {
    static func main() {
        let frame = [Float](repeating: 0.25, count: 960)
        var framer = AudioFramer()
        assert(framer.append(Array(frame.prefix(959))).isEmpty)
        assert(framer.append([0.25] + frame).count == 2)
        var gate = VoiceGate(), settings = VoiceSettings()
        settings.mode = "always"; settings.gain = 2
        let first = gate.process(frame, settings: settings, ptt: false, ready: true, now: 0)
        assert(first.talking && first.frames.isEmpty && first.rms == 0.5)
        let next = gate.process(frame, settings: settings, ptt: false, ready: true, now: 0.02)
        assert(next.frames.count == 1 && next.frames[0][0] == 0 && next.frames[0][480] == 0.5)
        settings.microphone = true
        let muted = gate.process(frame, settings: settings, ptt: false, ready: true, now: 0.04)
        assert(!muted.talking && muted.frames.isEmpty)
        settings.microphone = false; settings.mode = "ptt"; gate = VoiceGate()
        assert(!gate.process(frame, settings: settings, ptt: false, ready: true, now: 0).talking)
        assert(gate.process(frame, settings: settings, ptt: true, ready: true, now: 0.02).frames.isEmpty)
        let tail = gate.process(frame, settings: settings, ptt: false, ready: true, now: 0.04)
        assert(tail.frames.count == 1 && tail.frames[0].last == 0)
        settings.mode = "vad"; settings.gain = 1; gate = VoiceGate()
        for i in 0..<7 {
            assert(!gate.process([Float](repeating: 0, count: 960), settings: settings, ptt: false, ready: true, now: Double(i) * 0.02).talking)
        }
        let voice = gate.process(frame, settings: settings, ptt: false, ready: true, now: 0.14)
        assert(voice.talking && voice.frames.count == 5)
        assert(gate.process([Float](repeating: 0, count: 960), settings: settings, ptt: false, ready: true, now: 0.52).talking)
        assert(!gate.process([Float](repeating: 0, count: 960), settings: settings, ptt: false, ready: true, now: 0.56).talking)
        settings.deafen = true
        assert(!gate.process(frame, settings: settings, ptt: true, ready: true, now: 1).talking)
        var sequence = PacketSequence()
        assert(sequence.accept(UInt32.max - 1) == 0)
        assert(sequence.accept(UInt32.max - 1) == nil)
        assert(sequence.accept(1) == 2) // wraparound
        assert(sequence.accept(1) == nil)
        assert(sequence.accept(20) == 0) // nová časová základna po dlouhém výpadku
        assert(DownlinkPacket(Data([4, 0x78, 0x56, 0x34, 0x12, 1]))?.sequence == 0x12345678)
        assert(DownlinkPacket(Data([4, 1, 2])) == nil)
        let ring = PlaybackRing()
        var output = [Float](repeating: 1, count: 960)
        ring.append(frame)
        output.withUnsafeMutableBufferPointer { ring.render($0.baseAddress!, frames: 960) }
        assert(output.allSatisfy { $0 == 0 }) // ještě nenaplněných 60 ms
        ring.append(frame + frame)
        output.withUnsafeMutableBufferPointer { ring.render($0.baseAddress!, frames: 960) }
        assert(output.allSatisfy { $0 == 0.25 })
        ring.clear()
        ring.append([Float](repeating: 0.1, count: 9600) + frame)
        assert(ring.droppedSamples == 960)
        for _ in 0..<11 { output.withUnsafeMutableBufferPointer { ring.render($0.baseAddress!, frames: 960) } }
        assert(ring.underruns == 1 && output.allSatisfy { $0 == 0 })
        var budget = CaptureBudget()
        assert((0..<9).filter { _ in budget.take(now: 0) }.count == 8)
        assert(budget.take(now: 0.02))
        print("VoicePipeline: PASS (framing, RMS/gain, pending/fades, mute, PTT, VAD history/hangover, deafen, sequence/wrap, packet, jitter, capture budget)")
    }
}
