import Foundation
import Copus

struct NativeAudioError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

/// Copus z alta/swift-opus 0.0.2 dovoluje také PLC (nil paket).
final class OpusCodec {
    private let encoder: OpaquePointer
    private let decoder: OpaquePointer
    init(quality: String) throws {
        var error: Int32 = 0
        guard let encoder = opus_encoder_create(48000, 1, OPUS_APPLICATION_VOIP, &error), error == OPUS_OK else {
            throw NativeAudioError(message: "Nelze vytvořit Opus enkodér: \(error)")
        }
        guard let decoder = opus_decoder_create(48000, 1, &error), error == OPUS_OK else {
            opus_encoder_destroy(encoder)
            throw NativeAudioError(message: "Nelze vytvořit Opus dekodér: \(error)")
        }
        self.encoder = encoder; self.decoder = decoder
        try configure(quality: quality)
    }
    deinit { opus_encoder_destroy(encoder); opus_decoder_destroy(decoder) }
    func configure(quality: String) throws {
        let result = mluvka_opus_configure(UnsafeMutableRawPointer(encoder), quality == "economy" ? 32000 : 64000)
        guard result == OPUS_OK else { throw NativeAudioError(message: "Opus nastavení: \(result)") }
    }
    func encode(_ samples: [Float]) throws -> Data {
        guard samples.count == 960 else { throw NativeAudioError(message: "Opus vyžaduje 960 vzorků") }
        var bytes = [UInt8](repeating: 0, count: 1275)
        let length = samples.withUnsafeBufferPointer { pcm in
            bytes.withUnsafeMutableBufferPointer { opus_encode_float(encoder, pcm.baseAddress!, 960, $0.baseAddress!, 1275) }
        }
        guard length >= 3 else { throw NativeAudioError(message: "Opus encode: \(length)") }
        return Data([3]) + Data(bytes.prefix(Int(length)))
    }
    func decode(_ data: Data?) throws -> [Float] {
        var samples = [Float](repeating: 0, count: 960)
        let length: Int32 = samples.withUnsafeMutableBufferPointer { output in
            if let data {
                return data.withUnsafeBytes { bytes in
                    opus_decode_float(decoder, bytes.bindMemory(to: UInt8.self).baseAddress,
                                      Int32(data.count), output.baseAddress!, 960, 0)
                }
            }
            return opus_decode_float(decoder, nil, 0, output.baseAddress!, 960, 0)
        }
        guard length == 960 else { throw NativeAudioError(message: "Opus decode: \(length)") }
        return samples
    }
}
