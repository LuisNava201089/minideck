import XCTest
@testable import MiniDeck

/// Corte de NALs Annex-B, paso a AVCC y lectura de un frame 0x03.
final class H264StreamTests: XCTestCase {

    private let a: [UInt8] = [0x67, 0x42]
    private let b: [UInt8] = [0x68, 0xCE, 0x3C]
    private let c: [UInt8] = [0x65, 0x88]

    // MARK: - nalRanges / nalUnits

    func testRangesWithThreeByteStartCode() {
        let data = Data([0x00, 0x00, 0x01, 0x65, 0x88, 0x84])
        XCTAssertEqual(H264.nalRanges(inAnnexB: data), [3..<6])
    }

    func testRangesWithFourByteStartCode() {
        let data = Data([0x00, 0x00, 0x00, 0x01, 0x65, 0x88])
        XCTAssertEqual(H264.nalRanges(inAnnexB: data), [4..<6])
    }

    func testRangesMixingThreeAndFourByteCodes() {
        var bytes: [UInt8] = [0, 0, 0, 1]
        bytes += a
        bytes += [0, 0, 1]
        bytes += b
        bytes += [0, 0, 0, 1]
        bytes += c
        XCTAssertEqual(H264.nalRanges(inAnnexB: Data(bytes)), [4..<6, 9..<12, 16..<18])
        XCTAssertEqual(H264.nalUnits(inAnnexB: Data(bytes)), [Data(a), Data(b), Data(c)])
    }

    func testPaddingZerosAfterANalAreNotIncluded() {
        let data = Data([0, 0, 1, 0x65, 0x88, 0, 0, 0, 0, 0, 0, 1, 0x41, 0x9A])
        XCTAssertEqual(H264.nalRanges(inAnnexB: data), [3..<5, 12..<14])
    }

    func testTrailingZerosAtTheEndAreNotIncluded() {
        let data = Data([0, 0, 1, 0x65, 0x88, 0, 0])
        XCTAssertEqual(H264.nalRanges(inAnnexB: data), [3..<5])
    }

    func testGarbageBeforeTheFirstCodeIsIgnored() {
        let data = Data([0xAA, 0xBB, 0xCC, 0, 0, 1, 0x65, 0x88])
        XCTAssertEqual(H264.nalRanges(inAnnexB: data), [6..<8])
        XCTAssertEqual(H264.nalUnits(inAnnexB: data), [Data(c)])
    }

    func testDataWithoutAnyStartCodeGivesNothing() {
        XCTAssertTrue(H264.nalRanges(inAnnexB: Data([0xAA, 0xBB, 0xCC, 0xDD, 0xEE])).isEmpty)
    }

    func testEmptyAndTinyDataGiveNothing() {
        XCTAssertTrue(H264.nalRanges(inAnnexB: Data()).isEmpty)
        XCTAssertTrue(H264.nalRanges(inAnnexB: Data([0, 0, 1])).isEmpty)
        XCTAssertTrue(H264.nalRanges(inAnnexB: Data([0x65, 0x88, 0x84])).isEmpty)
        XCTAssertTrue(H264.nalUnits(inAnnexB: Data()).isEmpty)
    }

    func testFourBytesWithOneByteNal() {
        XCTAssertEqual(H264.nalRanges(inAnnexB: Data([0, 0, 1, 0x65])), [3..<4])
    }

    func testOnlyAStartCodeGivesNothing() {
        XCTAssertTrue(H264.nalRanges(inAnnexB: Data([0, 0, 0, 1])).isEmpty)
    }

    func testDataSliceWithNonZeroStartIndexGivesTheSameNals() {
        var bigger = Data([0xAA, 0xBB, 0xCC])
        bigger.append(H264Fixture.annexB([H264Fixture.sps(), H264Fixture.pps()]))
        let slice = bigger[3..<bigger.count]
        XCTAssertEqual(slice.startIndex, 3)
        XCTAssertEqual(H264.nalRanges(inAnnexB: slice), [4..<8, 12..<16])
        XCTAssertEqual(H264.nalUnits(inAnnexB: slice), [Data(H264Fixture.sps()), Data(H264Fixture.pps())])
    }

    // MARK: - avcc

    func testAvccWritesBigEndianLength() {
        let nal: [UInt8] = [0x65, 0x88, 0x84, 0x33]
        XCTAssertEqual(H264.avcc(from: [Data(nal)]), Data([0, 0, 0, 4, 0x65, 0x88, 0x84, 0x33]))
    }

    func testAvccWithSeveralNals() {
        let big = [UInt8](repeating: 0x55, count: 300)
        let out = H264.avcc(from: [Data(a), Data(big)])
        XCTAssertEqual(out.count, 4 + 2 + 4 + 300)
        XCTAssertEqual(out.subdata(in: 0..<6), Data([0, 0, 0, 2, 0x67, 0x42]))
        XCTAssertEqual(out.subdata(in: 6..<10), Data([0, 0, 1, 0x2C]))
        XCTAssertEqual(out.subdata(in: 10..<310), Data(big))
    }

    func testAvccLengthUsesAllFourBytes() {
        let huge = Data([UInt8](repeating: 0x55, count: 70_000))
        let out = H264.avcc(from: [huge])
        XCTAssertEqual(out.subdata(in: 0..<4), Data([0x00, 0x01, 0x11, 0x70]))
        XCTAssertEqual(out.count, 70_004)
    }

    func testAvccOfEmptyListIsEmpty() {
        XCTAssertTrue(H264.avcc(from: []).isEmpty)
    }

    // MARK: - parse

    func testParseFullKeyframe() {
        let unit = H264.parse(H264Fixture.keyframe(time: 0x01020304))
        XCTAssertNotNil(unit)
        XCTAssertEqual(unit?.serverTime, 0x01020304)
        XCTAssertEqual(unit?.sps, Data(H264Fixture.sps()))
        XCTAssertEqual(unit?.pps, Data(H264Fixture.pps()))
        XCTAssertEqual(unit?.avcc, H264Fixture.avcc(H264Fixture.idr()), "solo el IDR: AUD y SEI se descartan")
        XCTAssertEqual(unit?.hasIDR, true)
        XCTAssertEqual(unit?.isKeyframe, true)
    }

    func testParseReadsServerTimeBigEndianAtTheLimit() {
        XCTAssertEqual(H264.parse(H264Fixture.keyframe(time: 0xFFFFFFFF))?.serverTime, 0xFFFFFFFF)
        XCTAssertEqual(H264.parse(H264Fixture.keyframe(time: 0))?.serverTime, 0)
        XCTAssertEqual(H264.parse(H264Fixture.pFrame(time: 0x80000001))?.serverTime, 0x80000001)
    }

    func testParseWithThreeByteCodes() {
        let payload = H264Fixture.payload(time: 7, flags: 1,
                                          nals: [H264Fixture.sps(), H264Fixture.pps(), H264Fixture.idr()],
                                          longCodes: false)
        let unit = H264.parse(payload)
        XCTAssertEqual(unit?.isKeyframe, true)
        XCTAssertEqual(unit?.avcc, H264Fixture.avcc(H264Fixture.idr()))
    }

    func testParseDropsFillerNal() {
        let payload = H264Fixture.payload(time: 7, nals: [H264Fixture.filler, H264Fixture.slice()])
        XCTAssertEqual(H264.parse(payload)?.avcc, H264Fixture.avcc(H264Fixture.slice()))
    }

    func testParsePFrameHasNoParameterSets() {
        let unit = H264.parse(H264Fixture.pFrame(time: 55))
        XCTAssertNotNil(unit)
        XCTAssertNil(unit?.sps)
        XCTAssertNil(unit?.pps)
        XCTAssertEqual(unit?.hasIDR, false)
        XCTAssertEqual(unit?.isKeyframe, false)
        XCTAssertEqual(unit?.avcc, H264Fixture.avcc(H264Fixture.slice()))
    }

    func testParseIdrWithoutSpsIsNotAKeyframe() {
        let payload = H264Fixture.payload(time: 1, flags: 1, nals: [H264Fixture.aud, H264Fixture.idr()])
        let unit = H264.parse(payload)
        XCTAssertEqual(unit?.hasIDR, true)
        XCTAssertEqual(unit?.isKeyframe, false)
    }

    func testParseIdrWithSpsButWithoutPpsIsNotAKeyframe() {
        let payload = H264Fixture.payload(time: 1, flags: 1, nals: [H264Fixture.sps(), H264Fixture.idr()])
        let unit = H264.parse(payload)
        XCTAssertEqual(unit?.hasIDR, true)
        XCTAssertNotNil(unit?.sps)
        XCTAssertEqual(unit?.isKeyframe, false)
    }

    func testParseParameterSetsWithoutIdrIsNotAKeyframe() {
        let payload = H264Fixture.payload(time: 1, nals: [H264Fixture.sps(), H264Fixture.pps(), H264Fixture.slice()])
        let unit = H264.parse(payload)
        XCTAssertEqual(unit?.hasIDR, false)
        XCTAssertEqual(unit?.isKeyframe, false)
    }

    func testParseOnlyAudAndSeiIsNil() {
        XCTAssertNil(H264.parse(H264Fixture.noPicture()))
    }

    func testParseParameterSetsOnlyIsNil() {
        let payload = H264Fixture.payload(time: 1, nals: [H264Fixture.sps(), H264Fixture.pps()])
        XCTAssertNil(H264.parse(payload))
    }

    func testParseHeaderOnlyOrShorterIsNil() {
        XCTAssertNil(H264.parse(Data()))
        XCTAssertNil(H264.parse(Data([1])))
        XCTAssertNil(H264.parse(Data([1, 0, 0, 0, 1])), "exactamente la cabecera")
        XCTAssertNil(H264.parse(Data([1, 0, 0, 0, 1, 0x65, 0x88, 0x84])), "cuerpo sin código de inicio")
    }

    func testParseOversizeSpsIsNil() {
        let big: [UInt8] = [0x67] + [UInt8](repeating: 0x11, count: H264.maxParameterSet)
        XCTAssertEqual(big.count, H264.maxParameterSet + 1)
        let payload = H264Fixture.payload(time: 1, flags: 1, nals: [big, H264Fixture.pps(), H264Fixture.idr()])
        XCTAssertNil(H264.parse(payload))
    }

    func testParseOversizePpsIsNil() {
        let big: [UInt8] = [0x68] + [UInt8](repeating: 0x11, count: H264.maxParameterSet)
        let payload = H264Fixture.payload(time: 1, flags: 1, nals: [H264Fixture.sps(), big, H264Fixture.idr()])
        XCTAssertNil(H264.parse(payload))
    }

    func testParseSpsOfExactlyTheMaximumIsAccepted() {
        let exact: [UInt8] = [0x67] + [UInt8](repeating: 0x11, count: H264.maxParameterSet - 1)
        let payload = H264Fixture.payload(time: 1, flags: 1, nals: [exact, H264Fixture.pps(), H264Fixture.idr()])
        XCTAssertEqual(H264.parse(payload)?.sps?.count, H264.maxParameterSet)
    }

    func testParseTwoSlicesKeepsOrder() {
        let first = H264Fixture.slice(0x51)
        let second = H264Fixture.slice(0x52)
        let payload = H264Fixture.payload(time: 9, nals: [H264Fixture.aud, first, second])
        var expected = H264Fixture.avcc(first)
        expected.append(H264Fixture.avcc(second))
        XCTAssertEqual(H264.parse(payload)?.avcc, expected)
    }

    func testParseTreatsTypesOneToFiveAsPictures() {
        let nals: [[UInt8]] = [[0x41, 0x11], [0x42, 0x12], [0x43, 0x13], [0x44, 0x14], [0x65, 0x15]]
        let unit = H264.parse(H264Fixture.payload(time: 1, nals: nals))
        XCTAssertEqual(unit?.avcc, H264.avcc(from: nals.map { Data($0) }))
        XCTAssertEqual(unit?.hasIDR, true)
    }

    func testParseKeepsTheFirstOfRepeatedParameterSets() {
        let payload = H264Fixture.payload(time: 1, flags: 1,
                                          nals: [H264Fixture.sps(0x11), H264Fixture.sps(0x12),
                                                 H264Fixture.pps(0x21), H264Fixture.pps(0x22), H264Fixture.idr()])
        let unit = H264.parse(payload)
        XCTAssertEqual(unit?.sps, Data(H264Fixture.sps(0x11)))
        XCTAssertEqual(unit?.pps, Data(H264Fixture.pps(0x21)))
    }

    func testParseSliceCapAtMaxSlices() {
        let ok = H264Fixture.payload(time: 1, nals: (0..<H264.maxSlices).map { _ in H264Fixture.slice() })
        XCTAssertNotNil(H264.parse(ok))
        let tooMany = H264Fixture.payload(time: 1, nals: (0...H264.maxSlices).map { _ in H264Fixture.slice() })
        XCTAssertNil(H264.parse(tooMany))
    }

    func testParseOfADataSliceWithNonZeroStartIndex() {
        let original = H264Fixture.keyframe(time: 0x0A0B0C0D)
        var padded = Data([0xFF, 0xFF, 0xFF])
        padded.append(original)
        let slice = padded[3..<padded.count]
        XCTAssertEqual(slice.startIndex, 3)
        XCTAssertEqual(H264.parse(slice), H264.parse(original))
        XCTAssertEqual(H264.parse(slice)?.serverTime, 0x0A0B0C0D)
    }
}
