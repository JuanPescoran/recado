import { lookup } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";

/*
 * Recado corre en tu computadora y entrega a tus propios programas, así que localhost y la red privada
 * están permitidos. Se bloquea lo que nunca es un destino legítimo: enlace local (ahí viven los
 * metadatos de las nubes), "cualquier dirección", multidifusión y NAT64, que esconde una IPv4.
 */
const blocked = new BlockList();
blocked.addSubnet("0.0.0.0", 8);
blocked.addSubnet("169.254.0.0", 16);
blocked.addSubnet("224.0.0.0", 3);
blocked.addAddress("100.100.100.200");
blocked.addAddress("::", "ipv6");
blocked.addAddress("fd00:ec2::254", "ipv6");
blocked.addSubnet("fe80::", 10, "ipv6");
blocked.addSubnet("ff00::", 8, "ipv6");
blocked.addSubnet("64:ff9b::", 96, "ipv6");
blocked.addSubnet("64:ff9b:1::", 48, "ipv6");

export function isBlockedAddress(address: string): boolean {
  return blocked.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
}

/** Explica por qué una dirección de destino no sirve, o devuelve null si sirve. */
export function urlProblem(value: string): string | null {
  const url = URL.parse(value);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) {
    return "La dirección debe empezar con http:// o https://.";
  }
  if (url.username || url.password) return "La dirección no puede llevar usuario ni contraseña.";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && isBlockedAddress(host)) return "Esa dirección IP no está permitida.";
  return null;
}

/**
 * Resuelve el nombre y revisa las IP que de verdad se van a usar. Se hace al conectar, no al guardar,
 * para que un DNS que cambia de respuesta no se salte la revisión.
 */
export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 4);
    if (addresses.some(({ address }) => isBlockedAddress(address))) {
      return callback(new Error("la dirección resuelve a una IP no permitida"), "", 4);
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};
