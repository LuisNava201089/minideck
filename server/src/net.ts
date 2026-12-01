import { isIPv4 } from "node:net";

/**
 * Normaliza la dirección remota de un socket a IPv4, o null si no lo es.
 * Acepta la forma IPv4 mapeada en IPv6 ("::ffff:192.168.1.5").
 */
export function toIPv4(address: string | undefined): string | null {
  if (!address) return null;
  const lower = address.toLowerCase();
  const plain = lower.startsWith("::ffff:") ? lower.slice(7) : lower;
  return isIPv4(plain) ? plain : null;
}

/** true solo para 10/8, 172.16/12, 192.168/16 y 127/8. */
export function isPrivateIPv4(address: string | undefined): boolean {
  const ip = toIPv4(address);
  if (!ip) return false;
  const parts = ip.split(".").map(Number);
  const a = parts[0] ?? -1;
  const b = parts[1] ?? -1;
  if (a === 10 || a === 127) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}
