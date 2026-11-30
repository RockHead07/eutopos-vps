/** Tumpukan perintah undo/redo dan pabrik perintah objek navigasi berbasis kunci klien stabil. */

import type { NavObjectData } from "./types.ts";
import type { Room, XY } from "../api.ts";

export type NavObjectInput = Omit<NavObjectData, "id">;

export type Command = {
  label: string;
  apply(): Promise<void>;
  revert(): Promise<void>;
};

export type NavStore = {
  revision: number;
  objects: Map<string, NavObjectData>;
};

/** Kontrak struktural API objek navigasi (cocok langsung dengan `navApi` di `web/lib/api.ts`). */
export type NavObjectsApi = {
  addObject(
    id: string,
    o: NavObjectInput,
    revision: number,
  ): Promise<{ object: NavObjectData; revision: number }>;
  editObject(
    id: string,
    oid: number,
    patch: Partial<NavObjectInput>,
    revision: number,
  ): Promise<{ object: NavObjectData; revision: number }>;
  deleteObject(id: string, oid: number, revision: number): Promise<{ revision: number }>;
};

/** Tumpukan undo/redo asinkron: satu perintah aktif pada satu waktu, galat tidak mengubah tumpukan. */
export class CommandStack {
  #undo: Command[] = [];
  #redo: Command[] = [];
  #busy = false;

  get canUndo(): boolean {
    return this.#undo.length > 0;
  }

  get canRedo(): boolean {
    return this.#redo.length > 0;
  }

  async do(c: Command): Promise<void> {
    if (this.#busy) throw new Error("busy");
    this.#busy = true;
    try {
      await c.apply();
      this.#undo.push(c);
      this.#redo.length = 0;
    } finally {
      this.#busy = false;
    }
  }

  async undo(): Promise<boolean> {
    if (this.#busy) throw new Error("busy");
    if (this.#undo.length === 0) return false;
    const c = this.#undo[this.#undo.length - 1];
    this.#busy = true;
    try {
      await c.revert();
      this.#undo.pop();
      this.#redo.push(c);
      return true;
    } finally {
      this.#busy = false;
    }
  }

  async redo(): Promise<boolean> {
    if (this.#busy) throw new Error("busy");
    if (this.#redo.length === 0) return false;
    const c = this.#redo[this.#redo.length - 1];
    this.#busy = true;
    try {
      await c.apply();
      this.#redo.pop();
      this.#undo.push(c);
      return true;
    } finally {
      this.#busy = false;
    }
  }
}

function cloneInput(o: NavObjectInput): NavObjectInput {
  return {
    name: o.name,
    shape: o.shape,
    role: o.role,
    occluder: o.occluder,
    center: [o.center[0], o.center[1], o.center[2]],
    size: [o.size[0], o.size[1], o.size[2]],
    yaw_deg: o.yaw_deg,
  };
}

function clonePatch(p: Partial<NavObjectInput>): Partial<NavObjectInput> {
  const out: Partial<NavObjectInput> = { ...p };
  if (p.center) out.center = [p.center[0], p.center[1], p.center[2]];
  if (p.size) out.size = [p.size[0], p.size[1], p.size[2]];
  return out;
}

/** Perintah tambah objek: selalu membaca revisi terbaru dan menyimpan objek di kunci klien stabil. */
export function addObjectCmd(
  api: NavObjectsApi,
  areaId: string,
  store: NavStore,
  key: string,
  input: NavObjectInput,
): Command {
  const snapshot = cloneInput(input);
  return {
    label: `Tambah ${snapshot.name}`,
    async apply() {
      const res = await api.addObject(areaId, cloneInput(snapshot), store.revision);
      store.revision = res.revision;
      store.objects.set(key, res.object);
    },
    async revert() {
      const cur = store.objects.get(key);
      if (!cur) throw new Error(`object not found in store: ${key}`);
      const res = await api.deleteObject(areaId, cur.id, store.revision);
      store.revision = res.revision;
      store.objects.delete(key);
    },
  };
}

/** Perintah ubah objek: memakai id server terkini dari kunci klien stabil untuk apply dan revert. */
export function editObjectCmd(
  api: NavObjectsApi,
  areaId: string,
  store: NavStore,
  key: string,
  before: Partial<NavObjectInput>,
  after: Partial<NavObjectInput>,
): Command {
  const beforeSnap = clonePatch(before);
  const afterSnap = clonePatch(after);
  const name = afterSnap.name ?? store.objects.get(key)?.name ?? beforeSnap.name ?? key;
  return {
    label: `Ubah ${name}`,
    async apply() {
      const cur = store.objects.get(key);
      if (!cur) throw new Error(`object not found in store: ${key}`);
      const res = await api.editObject(areaId, cur.id, clonePatch(afterSnap), store.revision);
      store.revision = res.revision;
      store.objects.set(key, res.object);
    },
    async revert() {
      const cur = store.objects.get(key);
      if (!cur) throw new Error(`object not found in store: ${key}`);
      const res = await api.editObject(areaId, cur.id, clonePatch(beforeSnap), store.revision);
      store.revision = res.revision;
      store.objects.set(key, res.object);
    },
  };
}

/** Perintah hapus objek: menyimpan salinan saat dibuat, revert membuat ulang dengan id server baru. */
export function deleteObjectCmd(
  api: NavObjectsApi,
  areaId: string,
  store: NavStore,
  key: string,
): Command {
  const existing = store.objects.get(key);
  if (!existing) throw new Error(`object not found in store: ${key}`);
  const snapshot = cloneInput(existing);
  return {
    label: `Hapus ${snapshot.name}`,
    async apply() {
      const cur = store.objects.get(key);
      if (!cur) throw new Error(`object not found in store: ${key}`);
      const res = await api.deleteObject(areaId, cur.id, store.revision);
      store.revision = res.revision;
      store.objects.delete(key);
    },
    async revert() {
      const res = await api.addObject(areaId, cloneInput(snapshot), store.revision);
      store.revision = res.revision;
      store.objects.set(key, res.object);
    },
  };
}

export function moveRoomCmd(
  api: { editRoom(id: string, roomId: number, patch: { x: number; y: number }): Promise<Room> },
  areaId: string,
  roomId: number,
  before: XY,
  after: XY,
  onChange: (room: Room) => void,
): Command {
  const original = { x: before[0], y: before[1] };
  const destination = { x: after[0], y: after[1] };
  return {
    label: "move room",
    async apply() {
      onChange(await api.editRoom(areaId, roomId, destination));
    },
    async revert() {
      onChange(await api.editRoom(areaId, roomId, original));
    },
  };
}
