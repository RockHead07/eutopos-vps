import type { NavMember, NavModel } from "./navModel.ts";

export type FixOrigin = { areaId: string | null; mapVersion: number | null; mapSetRevision: string | null };
export type GateReason = "peta_berubah" | "peta_tidak_dikenal" | "tanpa_area_jalan" | "lantai_lain";
export type FixGate = { ok: true; member: NavMember } | { ok: false; reason: GateReason; member: NavMember | null };
export type OtherFloor = { floorId: string; count: number };
export const OTHER_FLOOR_STREAK = 2;

export function memberOf(model: NavModel, origin: FixOrigin): NavMember | null {
  if (model.version === 1) return model.members[0];
  return model.members.find(m => m.areaId === origin.areaId && m.mapVersion === origin.mapVersion) ?? null;
}

// JumpGuard hanya memeriksa jarak mendatar. Jangan pernah menggabungkan fix dua lantai.
export function gateFix(model: NavModel, floorId: string, origin: FixOrigin): FixGate {
  if (model.version === 1) return { ok: true, member: model.members[0] };
  const member = memberOf(model, origin);
  if (origin.mapSetRevision !== model.mapSetRevision) return { ok: false, reason: "peta_berubah", member };
  if (!member) return { ok: false, reason: "peta_tidak_dikenal", member };
  if (member.floorId === null) return { ok: false, reason: "tanpa_area_jalan", member };
  if (member.floorId !== floorId) return { ok: false, reason: "lantai_lain", member };
  return { ok: true, member };
}

// Pose di revisi baru bisa gagal uji tinggi terhadap lantai lama. Tetap minta muat ulang.
// Jawaban gagal tanpa revisi (misalnya HTTP 503) tetap memakai pesan galat semula.
export function gateAfterQuality(model: NavModel, floorId: string, origin: FixOrigin, qualityOk: boolean): FixGate | null {
  if (!qualityOk && (origin.mapSetRevision === null || origin.mapSetRevision === model.mapSetRevision)) return null;
  return gateFix(model, floorId, origin);
}

export function nextOtherFloor(previous: OtherFloor | null, gate: FixGate): OtherFloor | null {
  if (gate.ok) return null;
  const floorId = gate.member?.floorId;
  if (gate.reason !== "lantai_lain" || floorId == null) return previous;
  return { floorId, count: previous?.floorId === floorId ? previous.count + 1 : 1 };
}

export function suggestedFloorId(other: OtherFloor | null): string | null {
  return other && other.count >= OTHER_FLOOR_STREAK ? other.floorId : null;
}

export function hintAreaId(model: NavModel, floorId: string, lastAreaId: string | null): string | null {
  if (model.version === 1) return null;
  const ids = model.floors.find(f => f.floorId === floorId)?.areaIds;
  return lastAreaId !== null && ids?.includes(lastAreaId) ? lastAreaId : ids?.[0] ?? null;
}

export function gateNote(gate: FixGate, model: NavModel): string {
  if (gate.ok) return "";
  switch (gate.reason) {
    case "peta_berubah": return "Peta di server berubah. Akhiri AR lalu muat ulang halaman.";
    case "peta_tidak_dikenal": return "Jawaban dari peta yang tidak dikenal. Muat ulang halaman.";
    case "tanpa_area_jalan": return `Peta ${gate.member?.label} belum punya area jalan.`;
    case "lantai_lain": {
      const floor = model.floors.find(f => f.floorId === gate.member?.floorId);
      return `Jawaban datang dari ${floor?.label ?? gate.member?.label}, bukan lantai yang dipilih. Pin tetap.`;
    }
  }
}
