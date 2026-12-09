import { describe, expect, it } from "vitest";
import {
  descricaoMesaDesconectada,
  hostDoLeitor,
  portaDoLeitor,
  rotuloDoLeitor,
  tipoDoLeitor,
} from "../src/lib/leitorNativo";
import { proximaConsultaEm } from "../src/contexts/RfidContext";

describe("tipoDoLeitor", () => {
  it("reconhece USB", () => {
    for (const h of ["nativo", " NATIVO ", "nativo:usb", "Nativo:HID", "nativo:"]) {
      expect(tipoDoLeitor(h)).toBe("nativo-usb");
    }
  });
  it("reconhece serial", () => {
    for (const h of ["nativo:COM5", "nativo:/dev/ttyUSB0", "nativo:COM5:57600"]) {
      expect(tipoDoLeitor(h)).toBe("nativo-serial");
    }
  });
  it("serial escolhida sem porta continua serial (não volta pra USB)", () => {
    const h = hostDoLeitor("nativo-serial", null);
    expect(h).toBe("nativo:serial");
    expect(tipoDoLeitor(h)).toBe("nativo-serial");
    expect(portaDoLeitor(h)).toBeNull();
    expect(rotuloDoLeitor(h)).toBe("serial");
  });
  it("nativox e URLs são monitor", () => {
    for (const h of ["nativox", "http://localhost:9093", "", "xnativo"]) {
      expect(tipoDoLeitor(h)).toBe("monitor");
    }
  });
});

describe("HexaPad", () => {
  it("reconhece nativo:hexapad com e sem porta", () => {
    for (const h of ["nativo:hexapad", " Nativo:HexaPad ", "nativo:hexapad:COM5", "nativo:HEXAPAD:/dev/ttyACM0"]) {
      expect(tipoDoLeitor(h)).toBe("nativo-hexapad");
    }
  });
  it("não confunde com serial de nome parecido", () => {
    expect(tipoDoLeitor("nativo:hexapadx")).toBe("nativo-serial");
    expect(tipoDoLeitor("nativo:COM5")).toBe("nativo-serial");
  });
  it("porta, host e rótulo", () => {
    expect(portaDoLeitor("nativo:hexapad")).toBeNull();
    expect(portaDoLeitor("nativo:hexapad:COM5")).toBe("COM5");
    expect(portaDoLeitor("nativo:hexapad:/dev/ttyACM0")).toBe("/dev/ttyACM0");
    expect(hostDoLeitor("nativo-hexapad")).toBe("nativo:hexapad");
    expect(hostDoLeitor("nativo-hexapad", "COM5")).toBe("nativo:hexapad:COM5");
    expect(rotuloDoLeitor("nativo:hexapad")).toBe("HexaPad");
    expect(rotuloDoLeitor("nativo:hexapad:COM5")).toBe("HexaPad COM5");
    expect(descricaoMesaDesconectada("nativo:hexapad:COM5", "x")).toBe(
      "Mesa RFID desconectada (HexaPad COM5): x",
    );
  });
  it("preserva a URL de monitor ao sair do HexaPad", () => {
    expect(hostDoLeitor("monitor", null, "nativo:hexapad")).toBe("http://localhost:9093");
  });
});

describe("portaDoLeitor", () => {
  it("devolve a porta sem o baud", () => {
    expect(portaDoLeitor("nativo:COM5")).toBe("COM5");
    expect(portaDoLeitor("nativo:COM5:57600")).toBe("COM5");
    expect(portaDoLeitor("nativo:/dev/ttyUSB0")).toBe("/dev/ttyUSB0");
    expect(portaDoLeitor("Nativo: COM7 ")).toBe("COM7");
  });
  it("null fora do serial", () => {
    expect(portaDoLeitor("nativo")).toBeNull();
    expect(portaDoLeitor("http://x")).toBeNull();
  });
});

describe("hostDoLeitor", () => {
  it("monta nativo", () => {
    expect(hostDoLeitor("nativo-usb")).toBe("nativo");
    expect(hostDoLeitor("nativo-serial", "COM5")).toBe("nativo:COM5");
  });
  it("preserva a URL de monitor anterior", () => {
    expect(hostDoLeitor("monitor", null, "http://10.0.0.5:9093")).toBe("http://10.0.0.5:9093");
    expect(hostDoLeitor("monitor", null, "nativo:COM5")).toBe("http://localhost:9093");
    expect(hostDoLeitor("monitor")).toBe("http://localhost:9093");
  });
});

describe("rotuloDoLeitor / descricaoMesaDesconectada", () => {
  it("rótulos", () => {
    expect(rotuloDoLeitor("nativo")).toBe("USB");
    expect(rotuloDoLeitor("nativo:COM5:57600")).toBe("serial COM5");
    expect(rotuloDoLeitor("http://localhost:9093")).toBe("http://localhost:9093");
  });
  it("monitor fica como sempre", () => {
    expect(descricaoMesaDesconectada("http://localhost:9093", "x")).toBe(
      "Mesa RFID desconectada (http://localhost:9093)",
    );
  });
  it("nativo leva o erro quando houver", () => {
    expect(descricaoMesaDesconectada("nativo", "mesa não encontrada")).toBe(
      "Mesa RFID desconectada (USB): mesa não encontrada",
    );
    expect(descricaoMesaDesconectada("nativo:COM5", null)).toBe("Mesa RFID desconectada (serial COM5)");
  });
});

describe("proximaConsultaEm", () => {
  it("20 s, 40 s, 80 s e depois 5 min", () => {
    expect(proximaConsultaEm(1, 1000)).toBe(21_000);
    expect(proximaConsultaEm(2, 1000)).toBe(41_000);
    expect(proximaConsultaEm(3, 1000)).toBe(81_000);
    expect(proximaConsultaEm(4, 1000)).toBe(301_000);
    expect(proximaConsultaEm(9, 0)).toBe(300_000);
  });
});
