import type { NetworkInterfaceInfo } from "node:os";

/** Container, virtuelle Maschinen und VPN: Diese Adressen erreicht ein Handy im Heimnetz nicht. */
const VIRTUAL = /^(docker|podman|br-|veth|virbr|vmnet|vboxnet|vethernet|lxc|lxd|cni|tun|tap|wg|zt|utun|tailscale)/i;
/** übliche Namen von Kabel- und WLAN-Karten: zuerst anbieten */
const USUAL = /^(eth|en|wl|wi-?fi)/i;
const LOCAL = new Set(["127.0.0.1", "localhost", "::1"]);
const ANY = new Set(["0.0.0.0", "::", ""]);

/** Adressen, unter denen andere Geräte im Heimnetz die Oberfläche öffnen; leer, wenn der Server nur auf dem eigenen Rechner lauscht. */
export function accessUrls(o: { host: string; port: number; https: boolean; interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> }): string[] {
  if (LOCAL.has(o.host)) return [];
  const hosts = ANY.has(o.host)
    ? Object.entries(o.interfaces).filter(([name]) => !VIRTUAL.test(name)).sort(([a], [b]) => Number(USUAL.test(b)) - Number(USUAL.test(a)))
      .flatMap(([, list]) => (list ?? []).filter((a) => a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254.")).map((a) => a.address))
    : [o.host.includes(":") ? `[${o.host}]` : o.host];
  const port = o.port === (o.https ? 443 : 80) ? "" : `:${o.port}`;
  return [...new Set(hosts)].map((h) => `${o.https ? "https" : "http"}://${h}${port}`);
}
