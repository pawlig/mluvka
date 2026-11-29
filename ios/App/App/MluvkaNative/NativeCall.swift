import AVFoundation
import Foundation

/// Vlastník socketu i zvuku. Žádný časovač nebo binární rámec nepotřebuje JS.
final class NativeCall: NSObject, URLSessionWebSocketDelegate {
    let queue = DispatchQueue(label: "mluvka.call")
    var event: ((String, [String: Any]) -> Void)?
    private var session: URLSession?
    private var socket: URLSessionWebSocketTask?
    private var socketID = ""
    private var socketOpen = false
    private var negotiated = false
    private var joined = false
    private var sends = 0
    private var settings = VoiceSettings()
    private var held = false
    private var wantedAudio = false
    private var interrupted = false
    private var engine: AVAudioEngine?
    private var source: AVAudioSourceNode?
    private var tapInstalled = false
    private var lastRouteSignature = ""
    private var codec: OpusCodec?
    private let ring = PlaybackRing()
    private var sequence = PacketSequence()
    private var gate = VoiceGate()
    private var framer = AudioFramer()
    private var budget = CaptureBudget()
    private var lastLevel = -Double.infinity
    private var observers = [NSObjectProtocol]()
    // Tap nesmí po zpoždění fronty odeslat starý zvuk ani vytvářet neomezenou frontu.
    private let captureLock = NSLock()
    private var queuedCapture = 0
    private var audioGeneration = 0

    override init() {
        super.init()
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: nil) { [weak self] note in
            let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            self?.queue.async { [weak self] in
                guard let self, let raw, let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
                self.interrupted = type == .began
                if type == .began { self.held = false; self.tearDown() }
                else { self.rebuildIfWanted() }
            }
        })
        for name in [AVAudioSession.routeChangeNotification, AVAudioSession.mediaServicesWereResetNotification] {
            observers.append(center.addObserver(forName: name, object: nil, queue: nil) { [weak self] _ in
                self?.queue.async { [weak self] in
                    guard let self else { return }
                    // Vlastní setCategory/start může také poslat routeChange.
                    // Je-li engine už postavený pro tuto trasu, nezakládáme smyčku restartů.
                    if name == AVAudioSession.mediaServicesWereResetNotification || self.routeSignature() != self.lastRouteSignature {
                        self.rebuildIfWanted()
                    }
                }
            })
        }
    }
    deinit { observers.forEach { NotificationCenter.default.removeObserver($0) }; session?.invalidateAndCancel() }

    private func emit(_ type: String, _ values: [String: Any] = [:]) {
        var payload = values
        payload["type"] = type; payload["id"] = socketID
        event?("socket", payload)
    }
    func connect(url: URL, id: String) throws {
        guard ["ws", "wss"].contains(url.scheme?.lowercased() ?? ""), url.host != nil else {
            throw NativeAudioError(message: "Neplatná WS adresa")
        }
        close(id: socketID)
        socketID = id; negotiated = false; joined = false; sends = 0
        sequence = PacketSequence(); ring.clear(); gate = VoiceGate()
        codec = try OpusCodec(quality: settings.quality)
        let delegateQueue = OperationQueue()
        delegateQueue.maxConcurrentOperationCount = 1
        delegateQueue.underlyingQueue = queue
        let session = URLSession(configuration: .default, delegate: self, delegateQueue: delegateQueue)
        self.session = session
        let task = session.webSocketTask(with: url)
        socket = task
        task.resume()
        receive(task)
    }
    func close(id: String?) {
        guard id == nil || id == socketID else { return }
        let hadSocket = socket != nil
        socketOpen = false; negotiated = false; joined = false
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        session?.invalidateAndCancel(); session = nil
        ring.clear(); gate = VoiceGate(); held = false
        if hadSocket { emit("close", ["code": 1000, "reason": ""]) }
        // Engine zůstává živý až do audioStop, i při uspaném JS.
    }
    func send(text: String, id: String?) throws {
        guard (id == nil || id == socketID), socketOpen, let socket else {
            throw NativeAudioError(message: "Socket není otevřený")
        }
        socket.send(.string(text)) { [weak self, weak socket] error in
            self?.queue.async { [weak self, weak socket] in
                guard let self, let socket, self.socket === socket, let error else { return }
                self.fail(socket, error)
            }
        }
    }
    private func receive(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self, weak task] result in
            guard let self, let task else { return }
            self.queue.async {
                guard self.socket === task else { return }
                switch result {
                case .failure(let error): self.fail(task, error)
                case .success(let message):
                    switch message {
                    case .string(let text):
                        if let bytes = text.data(using: .utf8), let json = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any] {
                            if json["type"] as? String == "hello" {
                                let audio = json["audio"] as? [String: Any]
                                self.negotiated = audio?["codec"] as? String == "opus" && audio?["version"] as? Int == 1
                                self.sequence = PacketSequence(); self.ring.clear(); self.gate = VoiceGate()
                            }
                            if json["type"] as? String == "state" { self.joined = true }
                        }
                        self.emit("text", ["data": text])
                    case .data(let data): self.play(data)
                    @unknown default: break
                    }
                    self.receive(task)
                }
            }
        }
    }
    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        guard socket === webSocketTask else { return }
        socketOpen = true; emit("open")
    }
    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        guard socket === webSocketTask else { return }
        socketOpen = false; negotiated = false; joined = false
        socket = nil; self.session?.finishTasksAndInvalidate(); self.session = nil
        ring.clear(); gate = VoiceGate(); held = false
        emit("close", ["code": closeCode.rawValue, "reason": reason.flatMap { String(data: $0, encoding: .utf8) } ?? ""])
    }
    private func fail(_ task: URLSessionWebSocketTask, _ error: Error) {
        guard socket === task else { return }
        emit("error", ["message": error.localizedDescription])
        let code = task.closeCode.rawValue == 0 ? 1006 : task.closeCode.rawValue
        let reason = task.closeReason.flatMap { String(data: $0, encoding: .utf8) } ?? error.localizedDescription
        socketOpen = false; negotiated = false; joined = false
        socket = nil; session?.invalidateAndCancel(); session = nil
        ring.clear(); gate = VoiceGate(); held = false
        emit("close", ["code": code, "reason": reason])
    }
    private func play(_ data: Data) {
        guard negotiated, let packet = DownlinkPacket(data), let codec,
              let missing = sequence.accept(packet.sequence) else { return }
        for _ in 0..<missing {
            let pcm = (try? codec.decode(nil)) ?? [Float](repeating: 0, count: 960)
            if !settings.deafen { ring.append(pcm) }
        }
        let pcm = (try? codec.decode(packet.opus)) ?? (try? codec.decode(nil)) ?? [Float](repeating: 0, count: 960)
        if !settings.deafen { ring.append(pcm) }
    }
    func update(_ values: [String: Any]) throws {
        let oldQuality = settings.quality
        if let mode = values["mode"] as? String, ["ptt", "vad", "always"].contains(mode) { settings.mode = mode }
        func number(_ key: String, _ old: Float, _ upper: Float) -> Float {
            guard let n = values[key] as? NSNumber, n.floatValue.isFinite else { return old }
            return max(0, min(upper, n.floatValue))
        }
        settings.threshold = number("threshold", settings.threshold, 1)
        settings.gain = number("gain", settings.gain, 10)
        settings.volume = number("volume", settings.volume, 2)
        if let value = values["microphone"] as? Bool { settings.microphone = value }
        if let value = values["deafen"] as? Bool { settings.deafen = value }
        if let value = values["quality"] as? String, ["high", "economy"].contains(value) { settings.quality = value }
        if settings.quality != oldQuality { try codec?.configure(quality: settings.quality) }
        engine?.mainMixerNode.outputVolume = settings.volume
        if settings.deafen { ring.clear() }
        if settings.microphone || settings.deafen { gate = VoiceGate() }
    }
    func ptt(_ active: Bool) { held = active }
    func start() throws {
        wantedAudio = true
        guard !interrupted else { return }
        if engine?.isRunning == true { return }
        do { try buildEngine() }
        catch {
            tearDown(); wantedAudio = false
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            throw error
        }
    }
    func stop() {
        wantedAudio = false; held = false
        tearDown()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
    private func tearDown() {
        audioGeneration += 1
        engine?.stop()
        if tapInstalled { engine?.inputNode.removeTap(onBus: 0); tapInstalled = false }
        engine = nil; source = nil
        framer = AudioFramer(); gate = VoiceGate(); ring.clear()
    }
    private func rebuildIfWanted() {
        guard wantedAudio, !interrupted else { return }
        tearDown()
        do { try buildEngine() }
        catch { tearDown(); event?("audioError", ["message": error.localizedDescription]) }
    }
    private func routeSignature() -> String {
        let session = AVAudioSession.sharedInstance()
        let ports = (session.currentRoute.inputs + session.currentRoute.outputs).map { $0.uid + ":" + $0.portType.rawValue }
        return ports.joined(separator: "|") + ":\(session.sampleRate):\(session.inputNumberOfChannels):\(session.outputNumberOfChannels):\(session.category.rawValue):\(session.mode.rawValue)"
    }
    private func buildEngine() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetooth])
        try session.setPreferredSampleRate(48000)
        try session.setPreferredIOBufferDuration(0.02)
        try session.setActive(true)
        let engine = AVAudioEngine()
        self.engine = engine
        let input = engine.inputNode
        try input.setVoiceProcessingEnabled(true)
        guard let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 48000, channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: input.outputFormat(forBus: 0), to: format) else {
            throw NativeAudioError(message: "Nelze převést mikrofon na 48 kHz mono")
        }
        let ring = self.ring
        let source = AVAudioSourceNode(format: format) { _, _, frames, buffers in
            let list = UnsafeMutableAudioBufferListPointer(buffers)
            if let data = list.first?.mData { ring.render(data.assumingMemoryBound(to: Float.self), frames: Int(frames)) }
            return noErr
        }
        self.source = source
        engine.attach(source)
        engine.connect(source, to: engine.mainMixerNode, format: format)
        engine.mainMixerNode.outputVolume = settings.volume
        let generation = audioGeneration
        input.installTap(onBus: 0, bufferSize: 960, format: input.outputFormat(forBus: 0)) { [weak self] buffer, _ in
            guard let self else { return }
            let capturedAt = ProcessInfo.processInfo.systemUptime
            let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * 48000 / buffer.format.sampleRate)) + 32
            guard let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return }
            var supplied = false
            var error: NSError?
            let status = converter.convert(to: converted, error: &error) { _, flag in
                if supplied { flag.pointee = .noDataNow; return nil }
                supplied = true; flag.pointee = .haveData; return buffer
            }
            guard status != .error, error == nil, let floats = converted.floatChannelData?[0] else { return }
            self.captureLock.lock()
            guard self.queuedCapture < 5 else { self.captureLock.unlock(); return }
            self.queuedCapture += 1; self.captureLock.unlock()
            let samples = Array(UnsafeBufferPointer(start: floats, count: Int(converted.frameLength)))
            self.queue.async {
                defer {
                    self.captureLock.lock(); self.queuedCapture -= 1; self.captureLock.unlock()
                }
                guard generation == self.audioGeneration, self.wantedAudio else { return }
                let now = ProcessInfo.processInfo.systemUptime
                guard now - capturedAt < 0.1 else { self.gate = VoiceGate(); self.framer = AudioFramer(); return }
                for frame in self.framer.append(samples) { self.capture(frame, now: now) }
            }
        }
        tapInstalled = true
        engine.prepare()
        try engine.start()
        lastRouteSignature = routeSignature()
    }
    private func capture(_ samples: [Float], now: Double) {
        let ready = socketOpen && negotiated && joined
        let result = gate.process(samples, settings: settings, ptt: held, ready: ready, now: now)
        if now - lastLevel >= 0.1 {
            lastLevel = now; event?("level", ["rms": result.rms, "talking": result.talking])
        }
        guard ready, let codec, let task = socket else { return }
        for frame in result.frames {
            guard sends < 5, budget.take(now: now), let data = try? codec.encode(frame) else { continue }
            sends += 1
            task.send(.data(data)) { [weak self, weak task] error in
                self?.queue.async { [weak self, weak task] in
                    guard let self, let task, self.socket === task else { return }
                    self.sends = max(0, self.sends - 1)
                    if let error { self.fail(task, error) }
                }
            }
        }
    }
}
