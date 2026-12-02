// JPEG de mentira para las pruebas del espejo: tiene la forma que el servidor
// mira (inicio, cabecera con tamaño, fin) y lleva dentro de qué monitor y qué
// número de cuadro es. No es una imagen que se pueda ver.

export interface FakeJpegInfo {
  monitor: number;
  seq: number;
  width: number;
  height: number;
}

/** Un "JPEG" de exactamente `size` bytes (mínimo 64). */
export function fakeJpeg(info: FakeJpegInfo, size = 2048): Buffer {
  const comment = Buffer.from(`m=${info.monitor};seq=${info.seq}`, "ascii");
  const head = Buffer.alloc(2 + 19 + 4 + comment.length + 2);
  let at = 0;
  at = head.writeUInt16BE(0xffd8, at); // SOI
  at = head.writeUInt16BE(0xffc0, at); // SOF0
  at = head.writeUInt16BE(17, at);
  at = head.writeUInt8(8, at);
  at = head.writeUInt16BE(info.height, at);
  at = head.writeUInt16BE(info.width, at);
  at = head.writeUInt8(3, at);
  at += 9; // componentes (ceros)
  at = head.writeUInt16BE(0xfffe, at); // COM
  at = head.writeUInt16BE(2 + comment.length, at);
  at += comment.copy(head, at);
  head.writeUInt16BE(0xffda, at); // SOS: desde aquí, "imagen comprimida"
  const fill = Math.max(0, size - head.length - 2);
  // Relleno sin ningún FF: no puede parecer un marcador.
  const body = Buffer.alloc(fill, 0x2a);
  return Buffer.concat([head, body, Buffer.from([0xff, 0xd9])]);
}

/** Lo que fakeJpeg guardó adentro, o null si no es uno de los nuestros. */
export function readFakeJpeg(jpeg: Buffer): FakeJpegInfo | null {
  if (jpeg.length < 27 || jpeg.readUInt16BE(0) !== 0xffd8 || jpeg.readUInt16BE(2) !== 0xffc0) return null;
  if (jpeg.readUInt16BE(jpeg.length - 2) !== 0xffd9) return null;
  const height = jpeg.readUInt16BE(7);
  const width = jpeg.readUInt16BE(9);
  if (jpeg.readUInt16BE(21) !== 0xfffe) return null;
  const length = jpeg.readUInt16BE(23);
  const found = /^m=(\d+);seq=(\d+)$/.exec(jpeg.subarray(25, 23 + length).toString("ascii"));
  if (!found) return null;
  return { monitor: Number(found[1]), seq: Number(found[2]), width, height };
}
