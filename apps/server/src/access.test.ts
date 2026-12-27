import { describe, expect, it } from "vitest";
import { accessUrls } from "./access.js";

const v4 = (address: string, internal = false) => ({ address, family: "IPv4", internal, netmask: "", mac: "", cidr: null }) as never;
const interfaces = {
  lo: [v4("127.0.0.1", true)], eth0: [v4("192.168.1.20")], wlan0: [v4("192.168.1.21")],
  docker0: [v4("172.17.0.1")], "br-1f": [v4("172.18.0.1")], veth9: [v4("169.254.3.3")], eth1: [v4("169.254.9.9")], tailscale0: [v4("100.64.0.3")],
  wg0: [v4("10.8.0.2")], podman0: [v4("10.88.0.1")], vmnet8: [v4("172.16.5.1")], vboxnet0: [v4("192.168.56.1")], lxdbr0: [v4("10.0.3.1")], ztabc: [v4("10.147.1.1")], "vEthernet (WSL)": [v4("172.20.0.1")],
};

describe("Adressen für das Handy", () => {
  it("nennt nur Adressen, die ein Handy im Heimnetz erreicht", () => {
    const both = ["http://192.168.1.20:3001", "http://192.168.1.21:3001"];
    expect(accessUrls({ host: "0.0.0.0", port: 3001, https: false, interfaces })).toEqual(both);
    expect(accessUrls({ host: "::", port: 3001, https: false, interfaces })).toEqual(both);
  });
  it("nennt übliche Netzkarten zuerst", () => {
    expect(accessUrls({ host: "0.0.0.0", port: 80, https: false, interfaces: { abc: [v4("10.1.1.1")], wlp2s0: [v4("192.168.1.5")] } })).toEqual(["http://192.168.1.5", "http://10.1.1.1"]);
  });
  it("nennt nichts, wenn der Server nur auf dem eigenen Rechner lauscht", () => {
    for (const host of ["127.0.0.1", "localhost", "::1"]) expect(accessUrls({ host, port: 3001, https: false, interfaces })).toEqual([]);
  });
  it("nimmt eine fest eingestellte Adresse und lässt den Standardport weg", () => {
    expect(accessUrls({ host: "192.168.1.20", port: 443, https: true, interfaces })).toEqual(["https://192.168.1.20"]);
    expect(accessUrls({ host: "192.168.1.20", port: 443, https: false, interfaces })).toEqual(["http://192.168.1.20:443"]);
  });
});
