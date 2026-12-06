import XCTest
import UIKit
@testable import MiniDeck

/// La licencia de Lucide viaja dentro del IPA y se lee en Ajustes → Licencias.
final class LicensesTests: XCTestCase {
    private let suite = "test.licenses"

    override func tearDown() {
        UserDefaults().removePersistentDomain(forName: suite)
        super.tearDown()
    }

    func testLucideLicenseIsAResourceOfTheApp() {
        XCTAssertNotNil(Bundle(for: AppDelegate.self).url(forResource: Licenses.lucideResource, withExtension: nil))
        let text = Licenses.lucide() ?? ""
        XCTAssertTrue(text.contains("ISC License"), "licencia de Lucide")
        XCTAssertTrue(text.contains("Lucide Icons and Contributors"))
        XCTAssertTrue(text.contains("Cole Bemis"), "también la MIT de Feather")
    }

    func testSettingsVersionRowShowsMiniDeckVAndTheBundleVersion() {
        let settings = SettingsViewController(settings: AppSettings(defaults: UserDefaults(suiteName: suite)!),
                                              makeDiagnostics: { UIViewController() })
        settings.loadViewIfNeeded()
        let cell = settings.tableView(settings.tableView, cellForRowAt: IndexPath(row: 0, section: 1))
        XCTAssertEqual(cell.textLabel?.text, "Versión")
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String
        XCTAssertNotNil(version, "el bundle tiene versión")
        XCTAssertTrue(cell.detailTextLabel?.text?.hasPrefix("MiniDeck v\(version ?? "?")") ?? false,
                      cell.detailTextLabel?.text ?? "sin texto")
    }

    func testSettingsShowsLicensesAndOpensTheText() {
        let settings = SettingsViewController(settings: AppSettings(defaults: UserDefaults(suiteName: suite)!),
                                              makeDiagnostics: { UIViewController() })
        let nav = UINavigationController(rootViewController: settings)
        settings.loadViewIfNeeded()
        XCTAssertEqual(settings.tableView.numberOfSections, 3, "las secciones de antes no se mueven")
        XCTAssertEqual(settings.tableView(settings.tableView, numberOfRowsInSection: 1), 2)
        let row = IndexPath(row: 1, section: 1)
        XCTAssertEqual(settings.tableView(settings.tableView, cellForRowAt: row).textLabel?.text, "Licencias")

        settings.tableView(settings.tableView, didSelectRowAt: row)
        guard let shown = nav.viewControllers.last as? LicensesViewController else {
            return XCTFail("no se abrió Licencias")
        }
        shown.loadViewIfNeeded()
        XCTAssertEqual(shown.title, "Licencias")
        XCTAssertTrue((shown.textView.text ?? "").contains("ISC License"))
        XCTAssertFalse(shown.textView.isEditable)
    }
}
