import AVFoundation
import UIKit

/// A shared recording stays attached in full. Add up to three readable stills for image-only engines.
/// Decode sequentially at the requested size, in the app, never in the share extension.
func recordingFrames(_ uri: String, limit: Int) async throws -> [String] {
  guard let url = URL(string: uri), url.isFileURL, limit > 0 else { return [] }
  let asset = AVURLAsset(url: url)
  let seconds = try await asset.load(.duration).seconds
  guard seconds.isFinite, seconds > 0 else { return [] }
  let count = min(limit, 3, Int(ceil(seconds)))
  let generator = AVAssetImageGenerator(asset: asset)
  generator.appliesPreferredTrackTransform = true
  generator.maximumSize = CGSize(width: 1280, height: 1280)
  var frames: [String] = []
  for index in 0..<count {
    let time = CMTime(seconds: seconds * (Double(index) + 0.5) / Double(count), preferredTimescale: 600)
    guard let (image, _) = try? await generator.image(at: time),
          let jpeg = UIImage(cgImage: image).jpegData(compressionQuality: 0.8) else { continue }
    let file = url.deletingLastPathComponent().appendingPathComponent("\(UUID().uuidString).jpg")
    do {
      try jpeg.write(to: file, options: [.atomic, .completeFileProtection])
      frames.append(file.absoluteString)
    } catch { continue }
  }
  return frames
}
