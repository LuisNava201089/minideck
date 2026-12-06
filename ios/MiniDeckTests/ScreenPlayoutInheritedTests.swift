import XCTest
@testable import MiniDeck

/// Todas las pruebas de ScreenSessionTests, con el colchón activo: retraso
/// objetivo 0, entrega en orden y un ticker falso que late con cada cuadro.
/// Solo cambia la configuración; ninguna aserción.
final class ScreenSessionBufferedTests: ScreenSessionTests {

    override var delivery: ScreenVideoPipeline.Delivery {
        return .inOrder
    }

    override func makePlayout() -> ScreenSession.Playout? {
        return ScreenSession.Playout(config: ScreenPlayoutConfig(targetDelay: 0),
                                     ticker: FakeTicker(beatsOnEachFrame: true))
    }
}

/// Todas las pruebas de ScreenVideoPipelineTests, con la entrega en orden.
/// Solo cambia la configuración; ninguna aserción.
final class ScreenVideoPipelineInOrderTests: ScreenVideoPipelineTests {

    override var delivery: ScreenVideoPipeline.Delivery {
        return .inOrder
    }
}
