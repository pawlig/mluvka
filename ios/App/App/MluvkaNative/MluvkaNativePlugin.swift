import Capacitor
import AVFoundation

@objc(MluvkaNativePlugin)
public class MluvkaNativePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MluvkaNativePlugin"
    public let jsName = "MluvkaNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "send", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "close", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "audioStart", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "audioUpdate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPtt", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "audioStop", returnType: CAPPluginReturnPromise),
    ]
    private let callEngine = NativeCall()
    deinit {
        let engine = callEngine
        engine.queue.async { engine.close(id: nil); engine.stop() }
    }
    public override func load() {
        callEngine.event = { [weak self] name, data in
            DispatchQueue.main.async { self?.notifyListeners(name, data: data) }
        }
    }
    private func perform(_ call: CAPPluginCall, _ action: @escaping (NativeCall) throws -> Void) {
        callEngine.queue.async { [self] in
            do { try action(callEngine); call.resolve() }
            catch { call.reject(error.localizedDescription) }
        }
    }
    @objc func connect(_ call: CAPPluginCall) {
        guard let value = call.getString("url"), let url = URL(string: value) else {
            call.reject("Chybí URL socketu"); return
        }
        let id = call.getString("id") ?? UUID().uuidString
        perform(call) { try $0.connect(url: url, id: id) }
    }
    @objc func send(_ call: CAPPluginCall) {
        guard let text = call.getString("text") else { call.reject("Chybí text"); return }
        let id = call.getString("id")
        perform(call) { try $0.send(text: text, id: id) }
    }
    @objc func close(_ call: CAPPluginCall) {
        let id = call.getString("id")
        perform(call) { $0.close(id: id) }
    }
    @objc func audioStart(_ call: CAPPluginCall) {
        AVAudioSession.sharedInstance().requestRecordPermission { [weak self] granted in
            guard let self else { return }
            guard granted else { call.reject("Mikrofon není povolený. Povolte jej v Nastavení → Mluvka."); return }
            self.perform(call) { try $0.start() }
        }
    }
    @objc func audioUpdate(_ call: CAPPluginCall) {
        let values = (call.options as? [String: Any]) ?? [:]
        perform(call) { try $0.update(values) }
    }
    @objc func setPtt(_ call: CAPPluginCall) {
        let active = call.getBool("active") ?? false
        perform(call) { $0.ptt(active) }
    }
    @objc func audioStop(_ call: CAPPluginCall) { perform(call) { $0.stop() } }
}
