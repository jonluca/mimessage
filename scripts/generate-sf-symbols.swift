import AppKit

enum SymbolError: Error {
  case unavailable(String)
  case renderingFailed(String)
}

struct SymbolAsset {
  let name: String
  let fileName: String
  let weight: NSFont.Weight

  init(_ name: String, _ weight: NSFont.Weight = .regular, fileName: String? = nil) {
    self.name = name
    self.weight = weight
    self.fileName = fileName ?? name.replacingOccurrences(of: ".", with: "-")
  }

  func render() throws -> Data {
    let configuration = NSImage.SymbolConfiguration(pointSize: 72, weight: weight)
      .applying(NSImage.SymbolConfiguration(hierarchicalColor: .white))
    guard
      let image = NSImage(systemSymbolName: name, accessibilityDescription: nil)?
        .withSymbolConfiguration(configuration)
    else {
      throw SymbolError.unavailable(name)
    }

    let rendered = NSImage(size: NSSize(width: 128, height: 128), flipped: false) { canvas in
      NSColor.clear.setFill()
      canvas.fill()
      let size = image.size
      let origin = NSPoint(x: canvas.midX - size.width / 2, y: canvas.midY - size.height / 2)
      image.draw(in: NSRect(origin: origin, size: size))
      return true
    }
    guard let tiff = rendered.tiffRepresentation,
      let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:])
    else {
      throw SymbolError.renderingFailed(name)
    }
    return png
  }
}

let symbols = [
  SymbolAsset("arrow.up", .semibold),
  SymbolAsset("arrow.up.right", .semibold),
  SymbolAsset("checkmark.circle.fill"),
  SymbolAsset("chevron.down", .semibold),
  SymbolAsset("chevron.left", .semibold),
  SymbolAsset("chevron.right", .semibold),
  SymbolAsset("chevron.up", .semibold),
  SymbolAsset("chevron.up.chevron.down", fileName: "chevron-up-down"),
  SymbolAsset("square.and.pencil", fileName: "compose"),
  SymbolAsset("doc.fill"),
  SymbolAsset("envelope.fill"),
  SymbolAsset("face.smiling"),
  SymbolAsset("line.3.horizontal.decrease", fileName: "filter"),
  SymbolAsset("folder.fill"),
  SymbolAsset("gearshape.fill"),
  SymbolAsset("gearshape"),
  SymbolAsset("hand.thumbsdown.fill"),
  SymbolAsset("hand.thumbsup.fill"),
  SymbolAsset("heart.fill"),
  SymbolAsset("link"),
  SymbolAsset("location.fill"),
  SymbolAsset("lock.fill"),
  SymbolAsset("magnifyingglass"),
  SymbolAsset("person.2.fill"),
  SymbolAsset("person.fill"),
  SymbolAsset("person.crop.circle.fill"),
  SymbolAsset("pause.fill"),
  SymbolAsset("phone.fill"),
  SymbolAsset("play.fill"),
  SymbolAsset("plus", .medium),
  SymbolAsset("plus.circle.fill"),
  SymbolAsset("rectangle.on.rectangle.fill", fileName: "rectangle-stack-fill"),
  SymbolAsset("sparkles"),
  SymbolAsset("video"),
  SymbolAsset("video.fill"),
  SymbolAsset("waveform"),
  SymbolAsset("xmark", .medium),
  SymbolAsset("xmark.circle.fill"),
]

let output = URL(fileURLWithPath: "src/public/sf-symbols", isDirectory: true)
try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
for symbol in symbols {
  let url = output.appendingPathComponent("\(symbol.fileName).png")
  let png = try symbol.render()
  if (try? Data(contentsOf: url)) != png {
    try png.write(to: url, options: .atomic)
  }
}
print("Generated \(symbols.count) SF Symbol assets in \(output.path)")
