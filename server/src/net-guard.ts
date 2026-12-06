// A dónde NO se conecta el descargador de favicons: loopback, redes privadas,
// link-local, CGNAT, multicast, documentación, reservadas y sus formas IPv6
// (incluidas las que llevan una IPv4 adentro: mapeadas, NAT64, 6to4, Teredo).
// Se comprueba con la dirección ya resuelta, nunca con el nombre.
import { BlockList, isIP } from "node:net";

const blocked = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blocked.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  // IPv4 compatibles (obsoletas). Las mapeadas (::ffff:0:0/96) se miran como IPv4 más abajo.
  ["::", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 32],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const) {
  blocked.addSubnet(network, prefix, "ipv6");
}

/**
 * La IPv4 de una dirección mapeada (::ffff:a.b.c.d en cualquiera de sus
 * escrituras), o null. El parser de URL la deja en forma canónica: ::ffff:hhhh:hhhh.
 */
function mappedIPv4(address: string): string | null {
  let canonical: string;
  try {
    canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
  if (!hex) return null;
  const high = Number.parseInt(hex[1]!, 16);
  const low = Number.parseInt(hex[2]!, 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

/** true si no se puede conectar a `address`. Lo que no es una IP válida también cuenta como bloqueado. */
export function isBlockedAddress(address: string): boolean {
  const plain = address.replace(/^\[|\]$/g, "");
  const family = isIP(plain);
  if (family === 4) return blocked.check(plain, "ipv4");
  if (family !== 6) return true;
  const v4 = mappedIPv4(plain);
  if (v4 !== null) return isIP(v4) !== 4 || blocked.check(v4, "ipv4");
  return blocked.check(plain, "ipv6");
}
