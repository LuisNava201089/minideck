import XCTest
@testable import MiniDeck

final class IconsTests: XCTestCase {
    /// Los nombres de icons/index.json (copiado como recurso del bundle de pruebas).
    private func indexNames() throws -> [String] {
        let url = try XCTUnwrap(Bundle(for: IconsTests.self).url(forResource: "index", withExtension: "json"))
        let object = try JSONSerialization.jsonObject(with: Data(contentsOf: url), options: [])
        let icons = try XCTUnwrap((object as? [String: Any])?["icons"] as? [String: Any])
        return icons.keys.sorted()
    }

    private func assertInside24(_ path: UIBezierPath, _ name: String, line: UInt = #line) {
        XCTAssertFalse(path.isEmpty, "\(name): trazado vacío", line: line)
        guard !path.isEmpty else { return }
        // Bordes reales de las curvas (sin puntos de control).
        let box = path.cgPath.boundingBoxOfPath
        XCTAssertGreaterThanOrEqual(box.minX, -0.001, name, line: line)
        XCTAssertGreaterThanOrEqual(box.minY, -0.001, name, line: line)
        XCTAssertLessThanOrEqual(box.maxX, 24.001, name, line: line)
        XCTAssertLessThanOrEqual(box.maxY, 24.001, name, line: line)
    }

    private func assertBox(_ name: String, _ minX: CGFloat, _ minY: CGFloat, _ maxX: CGFloat, _ maxY: CGFloat,
                           line: UInt = #line) {
        let path = Icons.path(named: name)
        XCTAssertFalse(path.isEmpty, "\(name): trazado vacío", line: line)
        guard !path.isEmpty else { return }
        let box = path.cgPath.boundingBoxOfPath
        XCTAssertEqual(box.minX, minX, accuracy: 0.01, "\(name) minX", line: line)
        XCTAssertEqual(box.minY, minY, accuracy: 0.01, "\(name) minY", line: line)
        XCTAssertEqual(box.maxX, maxX, accuracy: 0.01, "\(name) maxX", line: line)
        XCTAssertEqual(box.maxY, maxY, accuracy: 0.01, "\(name) maxY", line: line)
    }

    func testEveryIndexNameHasItsOwnPath() throws {
        let names = try indexNames()
        XCTAssertGreaterThanOrEqual(names.count, 47)
        XCTAssertEqual(Icons.builders.keys.sorted(), names)
        for name in names {
            XCTAssertFalse(Icons.path(named: name).isEmpty, name)
            XCTAssertNotEqual(Icons.path(named: name).cgPath, Icons.generic().cgPath, name)
        }
    }

    func testUnknownAndMissingNamesGiveTheGenericIcon() {
        XCTAssertFalse(Icons.generic().isEmpty)
        for name in [nil, "", "no-existe", "Play"] as [String?] {
            let path = Icons.path(named: name)
            XCTAssertFalse(path.isEmpty, "\(String(describing: name))")
            XCTAssertEqual(path.cgPath, Icons.generic().cgPath, "\(String(describing: name))")
        }
    }

    func testEveryPathStaysInside24x24() throws {
        for name in try indexNames() {
            assertInside24(Icons.path(named: name), name)
        }
        assertInside24(Icons.generic(), "genérico")
    }

    /// Bordes conocidos de círculos, rectángulos, líneas y arcos: un arco
    /// girado al revés o con otro centro cambia estos números sin salirse de 0–24.
    func testKnownBounds() {
        assertBox("globe", 2, 2, 22, 22)          // circle + arcos
        assertBox("monitor", 2, 3, 22, 21)        // rect redondeado + line
        assertBox("pause", 5, 3, 19, 21)          // dos rect
        assertBox("volume-2", 2, 4.0, 22, 20.0)   // arco de radio 9 hacia la derecha
        assertBox("radio", 2, 4.933, 22, 19.067)  // arcos a ambos lados
        assertBox("power", 3.035, 2, 21.035, 21.963) // arco grande (large-arc = 1)
    }

    func testEachCallReturnsANewPath() {
        let first = Icons.path(named: "play")
        first.apply(CGAffineTransform(scaleX: 3, y: 3))
        XCTAssertNotEqual(Icons.path(named: "play").cgPath, first.cgPath)
    }

    // MARK: - "icon" en el welcome

    private func buttons(_ json: String) throws -> [DeckButton] {
        let message = try Messages.decode(Data(#"{"type":"welcome","host":"equipo","buttons":\#(json)}"#.utf8))
        guard case .welcome(_, let profiles) = message else {
            XCTFail("no es welcome")
            return []
        }
        return try XCTUnwrap(profiles.first).buttons
    }

    func testIconIsReadFromButtonsAndFolders() throws {
        let list = try buttons("""
        [{"id":"a","label":"A","icon":"play"},
         {"id":"f","label":"F","type":"folder","icon":"folder","buttons":[{"id":"b","label":"B","icon":"mic"}]},
         {"id":"s","label":"S","type":"folder","source":"obs-scenes","icon":"clapperboard","buttons":[]},
         {"id":"m","label":"M","type":"multi","steps":2,"icon":"layers"},
         {"id":"u","label":"U","icon":"del-futuro"}]
        """)
        XCTAssertEqual(list.map { $0.icon }, ["play", "folder", "clapperboard", "layers", "del-futuro"])
        guard list.count == 5, case .folder(let children) = list[1].kind else { return XCTFail("falta la carpeta") }
        XCTAssertEqual(children.first?.icon, "mic")
    }

    func testMissingOrInvalidIconKeepsTheButton() throws {
        let list = try buttons("""
        [{"id":"a","label":"A"},
         {"id":"b","label":"B","icon":7},
         {"id":"c","label":"C","icon":null},
         {"id":"f","label":"F","type":"folder","buttons":[{"id":"d","label":"D"}]}]
        """)
        XCTAssertEqual(list.map { $0.id }, ["a", "b", "c", "f"])
        XCTAssertEqual(list.map { $0.icon }, [nil, nil, nil, nil])
    }
}
