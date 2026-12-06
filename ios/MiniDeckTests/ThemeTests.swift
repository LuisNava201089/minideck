import XCTest
import UIKit
@testable import MiniDeck

/// Tokens de la interfaz (plan, sección 1): un solo archivo, valores decididos.
final class ThemeTests: XCTestCase {

    private func rgb(_ color: UIColor?, file: StaticString = #file, line: UInt = #line) -> [Int] {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard let color = color, color.getRed(&r, green: &g, blue: &b, alpha: &a) else {
            XCTFail("color no RGB", file: file, line: line)
            return []
        }
        return [r, g, b].map { Int(($0 * 255).rounded()) }
    }

    private func hex(_ value: Int) -> [Int] {
        return [(value >> 16) & 0xFF, (value >> 8) & 0xFF, value & 0xFF]
    }

    func testColorTokensAreTheDecidedOnes() {
        XCTAssertEqual(rgb(Theme.background), hex(0x0D1015))
        XCTAssertEqual(rgb(Theme.surface), hex(0x161A21))
        XCTAssertEqual(rgb(Theme.border), hex(0x252B35))
        XCTAssertEqual(rgb(Theme.text), hex(0xF1F3F6))
        XCTAssertEqual(rgb(Theme.secondaryText), hex(0xA9B6C8))
        XCTAssertEqual(rgb(Theme.auxText), hex(0x8B95A5))
    }

    func testTypeScaleTouchTargetAndRadius() {
        XCTAssertEqual(Theme.FontSize.title, 24)
        XCTAssertEqual(Theme.FontSize.body, 17)
        XCTAssertEqual(Theme.FontSize.callout, 15)
        XCTAssertEqual(Theme.FontSize.caption, 13)
        XCTAssertEqual(Theme.FontSize.figureLarge, 64)
        XCTAssertEqual(Theme.FontSize.figureMedium, 32)
        XCTAssertEqual(Theme.minTouch, 44)
        XCTAssertEqual(Theme.radius, 18)
        XCTAssertEqual(Theme.buttonIconSide, 52)
        XCTAssertEqual(Theme.buttonFillAmount, 0.22, accuracy: 0.0001)
        XCTAssertEqual(Theme.buttonBorderAmount, 0.38, accuracy: 0.0001)
    }

    func testFontsAreTheSystemFontAtTheScale() {
        let font = Theme.font(Theme.FontSize.body, weight: .semibold)
        XCTAssertEqual(font.pointSize, 17)
        XCTAssertEqual(font.familyName, UIFont.systemFont(ofSize: 17).familyName)
    }

    /// Rojo puro al 22 % sobre #0D1015: 13·0,78 + 255·0,22 = 66; 16·0,78 = 12; 21·0,78 = 16.
    func testBlendMixesTheColorOverTheBackground() {
        let red = UIColor(red: 1, green: 0, blue: 0, alpha: 1)
        XCTAssertEqual(rgb(Theme.blend(red, over: Theme.background, amount: 0.22)), [66, 12, 16])
        XCTAssertEqual(rgb(Theme.blend(red, over: Theme.background, amount: 0)), hex(0x0D1015))
        XCTAssertEqual(rgb(Theme.blend(red, over: Theme.background, amount: 1)), [255, 0, 0])
    }
}
