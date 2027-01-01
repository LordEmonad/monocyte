import AppKit

// Rasterize the dashboard's own vector mark at each Finder and Dock size.
let logoURL = URL(fileURLWithPath: CommandLine.arguments[1])
let output = URL(fileURLWithPath: CommandLine.arguments[2])
let mark = try Data(contentsOf: logoURL)
for points in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let pixels = points * scale
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels,
                                      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        let context = NSGraphicsContext(bitmapImageRep: bitmap)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = context
        let ctx = context.cgContext
        let ratio = CGFloat(pixels) / 1024
        ctx.scaleBy(x: ratio, y: ratio)
        let tile = NSBezierPath(roundedRect: NSRect(x: 100, y: 100, width: 824, height: 824),
                                xRadius: 184, yRadius: 184)
        ctx.saveGState()
        ctx.setShadow(offset: CGSize(width: 0, height: -10 * ratio), blur: 21 * ratio,
                      color: NSColor.black.withAlphaComponent(0.48).cgColor)
        NSColor.black.setFill()
        tile.fill()
        ctx.restoreGState()
        NSGradient(starting: NSColor(srgbRed: 0.18, green: 0.16, blue: 0.19, alpha: 1),
                   ending: NSColor(srgbRed: 0.035, green: 0.035, blue: 0.05, alpha: 1))!.draw(in: tile, angle: -80)
        NSColor.white.withAlphaComponent(0.22).setStroke()
        tile.lineWidth = 3
        tile.stroke()
        let logo = NSImage(data: mark)!
        let size: CGFloat = points <= 32 ? 656 : 588
        let width = size * 32 / 36
        logo.draw(in: NSRect(x: (1024 - width)/2, y: (1024 - size)/2 + 16, width: width, height: size))
        NSGraphicsContext.restoreGraphicsState()
        let file = "icon_\(points)x\(points)" + (scale == 2 ? "@2x" : "") + ".png"
        try bitmap.representation(using: .png, properties: [:])!.write(to: output.appendingPathComponent(file))
    }
}
