import { describe, expect, it } from "vitest";
import { phoneUrls, qrPath } from "./phone";

describe("Handy verbinden", () => {
  it("nimmt die Adresse der Seite, wenn sie im Netz gilt", () => {
    expect(phoneUrls("http://192.168.1.20:3001", ["http://10.0.0.1:3001"])).toEqual(["http://192.168.1.20:3001"]);
    expect(phoneUrls("https://bahn.example.org", [])).toEqual(["https://bahn.example.org"]);
  });
  it("fragt auf dem eigenen Rechner nach den Adressen des Servers", () => {
    for (const own of ["http://localhost:3001", "http://127.0.0.1:3001", "http://[::1]:3001"]) {
      expect(phoneUrls(own, ["http://192.168.1.20:3001"])).toEqual(["http://192.168.1.20:3001"]);
      expect(phoneUrls(own, [])).toEqual([]);
    }
  });
  it("zeichnet je dunklem Modul ein Feld, um den Rand versetzt", () => {
    expect(qrPath(2, (r, c) => r === c, 4)).toBe("M4 4h1v1h-1zM5 5h1v1h-1z");
  });
});
