import { test } from "node:test";
import assert from "node:assert/strict";
import type { NavObjectData } from "./types.ts";
import {
  CommandStack,
  addObjectCmd,
  deleteObjectCmd,
  editObjectCmd,
  addRoomCmd,
  deleteRoomCmd,
  moveRoomCmd,
  renameRoomCmd,
  type Command,
  type NavObjectInput,
  type NavObjectsApi,
  type NavStore,
  type RoomRef,
  type RoomSink,
  type RoomsApi,
} from "./commands.ts";
import type { Room } from "../api.ts";

function fakeRooms(start: Room[] = [], firstId = 1) {
  let next = firstId;
  const rooms = new Map(start.map((r) => [r.id, { ...r }]));
  const calls: unknown[] = [];
  const api: RoomsApi = {
    async addRoom(areaId, room) {
      calls.push(["add", areaId, room]);
      const created = { id: next++, name: room.name, x: room.x, y: room.y };
      rooms.set(created.id, created);
      return { ...created };
    },
    async editRoom(areaId, roomId, patch) {
      calls.push(["edit", areaId, roomId, patch]);
      const room = rooms.get(roomId);
      if (!room) throw new Error("room not found");
      Object.assign(room, patch);
      return { ...room };
    },
    async deleteRoom(areaId, roomId) {
      calls.push(["delete", areaId, roomId]);
      if (!rooms.delete(roomId)) throw new Error("room not found");
    },
  };
  return { api, calls, rooms };
}

function recordingSink() {
  const events: unknown[] = [];
  const refs: RoomRef[] = [];
  const sink: RoomSink = {
    upsert(room, ref) {
      events.push(["upsert", room]);
      refs.push(ref);
    },
    remove(roomId) {
      events.push(["remove", roomId]);
    },
  };
  return { sink, events, refs };
}

test("move room applies and reverts coordinates through the shared ref", async () => {
  const { api, calls } = fakeRooms([{ id: 7, name: "Lab", x: 1, y: 2 }]);
  const { sink, events } = recordingSink();
  const stack = new CommandStack();
  await stack.do(moveRoomCmd(api, "floor10", { id: 7 }, { name: "Lab", x: 1, y: 2 }, [3, 4], sink));
  await stack.undo();
  await stack.redo();
  assert.deepEqual(calls, [
    ["edit", "floor10", 7, { x: 3, y: 4 }],
    ["edit", "floor10", 7, { x: 1, y: 2 }],
    ["edit", "floor10", 7, { x: 3, y: 4 }],
  ]);
  assert.deepEqual(events, [
    ["upsert", { id: 7, name: "Lab", x: 3, y: 4 }],
    ["upsert", { id: 7, name: "Lab", x: 1, y: 2 }],
    ["upsert", { id: 7, name: "Lab", x: 3, y: 4 }],
  ]);
});

test("add room then undo then redo recreates under same ref", async () => {
  const { api, calls } = fakeRooms([], 5);
  const { sink, events, refs } = recordingSink();
  const ref: RoomRef = { id: -1 };
  const stack = new CommandStack();
  await stack.do(addRoomCmd(api, "floor10", ref, { name: "Lab", x: 1, y: 2 }, sink));
  assert.equal(ref.id, 5);
  await stack.undo();
  await stack.redo();
  assert.equal(ref.id, 6);
  assert.deepEqual(calls, [
    ["add", "floor10", { name: "Lab", x: 1, y: 2 }],
    ["delete", "floor10", 5],
    ["add", "floor10", { name: "Lab", x: 1, y: 2 }],
  ]);
  assert.deepEqual(events, [
    ["upsert", { id: 5, name: "Lab", x: 1, y: 2 }],
    ["remove", 5],
    ["upsert", { id: 6, name: "Lab", x: 1, y: 2 }],
  ]);
  assert.ok(refs.every((r) => r === ref));
});

test("rename room applies and reverts name", async () => {
  const { api, calls } = fakeRooms([{ id: 7, name: "Lab", x: 1, y: 2 }]);
  const { sink, events } = recordingSink();
  const stack = new CommandStack();
  await stack.do(renameRoomCmd(api, "floor10", { id: 7 }, "Lab", "Lab A", sink));
  await stack.undo();
  assert.deepEqual(calls, [
    ["edit", "floor10", 7, { name: "Lab A" }],
    ["edit", "floor10", 7, { name: "Lab" }],
  ]);
  assert.deepEqual(events, [
    ["upsert", { id: 7, name: "Lab A", x: 1, y: 2 }],
    ["upsert", { id: 7, name: "Lab", x: 1, y: 2 }],
  ]);
});

test("delete room then undo then undo earlier move uses new id", async () => {
  const { api, calls } = fakeRooms([{ id: 7, name: "Lab", x: 1, y: 2 }], 9);
  const { sink, events, refs } = recordingSink();
  const ref: RoomRef = { id: 7 };
  const stack = new CommandStack();
  await stack.do(moveRoomCmd(api, "floor10", ref, { name: "Lab", x: 1, y: 2 }, [3, 4], sink));
  await stack.do(deleteRoomCmd(api, "floor10", ref, { id: 7, name: "Lab", x: 3, y: 4 }, sink));
  await stack.undo();
  assert.equal(ref.id, 9);
  await stack.undo();
  assert.deepEqual(calls.slice(1), [
    ["delete", "floor10", 7],
    ["add", "floor10", { name: "Lab", x: 3, y: 4 }],
    ["edit", "floor10", 9, { x: 1, y: 2 }],
  ]);
  assert.deepEqual(events.slice(1), [
    ["remove", 7],
    ["upsert", { id: 9, name: "Lab", x: 3, y: 4 }],
    ["upsert", { id: 9, name: "Lab", x: 1, y: 2 }],
  ]);
  await stack.redo();
  await stack.redo();
  assert.deepEqual(calls.at(-1), ["delete", "floor10", 9]);
  assert.ok(refs.every((r) => r === ref));
});

test("failed rename leaves stacks unchanged", async () => {
  const { api } = fakeRooms([{ id: 7, name: "Lab", x: 1, y: 2 }]);
  api.editRoom = async () => { throw new Error("conflict"); };
  const { sink, events } = recordingSink();
  const stack = new CommandStack();
  await assert.rejects(stack.do(renameRoomCmd(api, "floor10", { id: 7 }, "Lab", "Dapur", sink)), /conflict/);
  assert.equal(stack.canUndo, false);
  assert.equal(stack.canRedo, false);
  assert.deepEqual(events, []);
});

function samplePlane(overrides: Partial<NavObjectInput> = {}): NavObjectInput {
  return {
    name: "Tambal A",
    shape: "plane",
    role: "walkable",
    occluder: false,
    center: [1, 2, -0.24],
    size: [2, 1.5, 0],
    yaw_deg: 0,
    ...overrides,
  };
}

function createFakeApi(initialRev = 0) {
  let nextId = 1;
  let serverRev = initialRev;
  const serverObjects = new Map<number, NavObjectData>();
  const calls: { op: "add" | "edit" | "delete"; areaId: string; oid?: number; rev: number }[] = [];
  let forceStale = false;

  const checkRev = (rev: number) => {
    if (forceStale || rev !== serverRev) {
      throw new Error("stale revision");
    }
  };

  const api: NavObjectsApi = {
    async addObject(areaId, o, revision) {
      calls.push({ op: "add", areaId, rev: revision });
      checkRev(revision);
      const id = nextId++;
      serverRev++;
      const obj: NavObjectData = {
        id,
        name: o.name,
        shape: o.shape,
        role: o.role,
        occluder: o.occluder,
        center: [...o.center],
        size: [...o.size],
        yaw_deg: o.yaw_deg,
      };
      serverObjects.set(id, obj);
      return { object: { ...obj, center: [...obj.center], size: [...obj.size] }, revision: serverRev };
    },
    async editObject(areaId, oid, patch, revision) {
      calls.push({ op: "edit", areaId, oid, rev: revision });
      checkRev(revision);
      const cur = serverObjects.get(oid);
      if (!cur) throw new Error(`not found: ${oid}`);
      serverRev++;
      const updated: NavObjectData = {
        ...cur,
        ...patch,
        id: oid,
        center: patch.center ? [...patch.center] : [...cur.center],
        size: patch.size ? [...patch.size] : [...cur.size],
      };
      serverObjects.set(oid, updated);
      return {
        object: { ...updated, center: [...updated.center], size: [...updated.size] },
        revision: serverRev,
      };
    },
    async deleteObject(areaId, oid, revision) {
      calls.push({ op: "delete", areaId, oid, rev: revision });
      checkRev(revision);
      if (!serverObjects.has(oid)) throw new Error(`not found: ${oid}`);
      serverRev++;
      serverObjects.delete(oid);
      return { revision: serverRev };
    },
  };

  return {
    api,
    serverObjects,
    calls,
    get rev() {
      return serverRev;
    },
    bumpExternal() {
      serverRev++;
      return serverRev;
    },
    setForceStale(v: boolean) {
      forceStale = v;
    },
  };
}

function makeStore(revision = 0): NavStore {
  return { revision, objects: new Map() };
}

test("do then undo reverts", async () => {
  const stack = new CommandStack();
  let value = 0;
  const cmd: Command = {
    label: { action: "edit", name: "Set 1" },
    async apply() {
      value = 1;
    },
    async revert() {
      value = 0;
    },
  };

  await stack.do(cmd);
  assert.equal(value, 1);
  assert.equal(stack.canUndo, true);
  assert.equal(stack.canRedo, false);

  assert.equal(await stack.undo(), true);
  assert.equal(value, 0);
  assert.equal(stack.canUndo, false);
  assert.equal(stack.canRedo, true);

  assert.equal(await stack.redo(), true);
  assert.equal(value, 1);
  assert.equal(stack.canUndo, true);
  assert.equal(stack.canRedo, false);
});

test("redo cleared after new do", async () => {
  const stack = new CommandStack();
  const log: string[] = [];
  const mk = (tag: string): Command => ({
    label: { action: "edit", name: tag },
    async apply() {
      log.push(`+${tag}`);
    },
    async revert() {
      log.push(`-${tag}`);
    },
  });

  await stack.do(mk("A"));
  await stack.undo();
  assert.equal(stack.canRedo, true);

  await stack.do(mk("B"));
  assert.equal(stack.canRedo, false);
  assert.equal(await stack.redo(), false);
  assert.deepEqual(log, ["+A", "-A", "+B"]);
});

test("failed apply leaves stacks unchanged", async () => {
  const stack = new CommandStack();
  const ok: Command = {
    label: { action: "edit", name: "OK" },
    async apply() {},
    async revert() {},
  };
  const boom: Command = {
    label: { action: "edit", name: "Boom" },
    async apply() {
      throw new Error("boom");
    },
    async revert() {},
  };

  await stack.do(ok);
  await stack.undo();
  assert.equal(stack.canUndo, false);
  assert.equal(stack.canRedo, true);

  await assert.rejects(() => stack.do(boom), /boom/);
  assert.equal(stack.canUndo, false);
  assert.equal(stack.canRedo, true);
});

test("undo on empty returns false", async () => {
  const stack = new CommandStack();
  assert.equal(stack.canUndo, false);
  assert.equal(stack.canRedo, false);
  assert.equal(await stack.undo(), false);
  assert.equal(await stack.redo(), false);
});

test("busy stack rejects concurrent command", async () => {
  const stack = new CommandStack();
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });

  const slow: Command = {
    label: { action: "edit", name: "Slow" },
    async apply() {
      await gate;
    },
    async revert() {},
  };
  const other: Command = {
    label: { action: "edit", name: "Other" },
    async apply() {},
    async revert() {},
  };

  const pending = stack.do(slow);
  await assert.rejects(() => stack.do(other), /busy/);
  await assert.rejects(() => stack.undo(), /busy/);
  await assert.rejects(() => stack.redo(), /busy/);

  release();
  await pending;
  assert.equal(stack.canUndo, true);
  assert.equal(stack.canRedo, false);
});

test("add then undo then redo creates object with new id under same key", async () => {
  const fake = createFakeApi();
  const store = makeStore();
  const stack = new CommandStack();

  const cmd = addObjectCmd(fake.api, "floor10", store, "k1", samplePlane({ name: "Lantai 1" }));
  assert.deepEqual(cmd.label, { action: "add", name: "Lantai 1" });

  await stack.do(cmd);
  const firstId = store.objects.get("k1")?.id;
  assert.equal(firstId, 1);
  assert.equal(store.revision, 1);

  assert.equal(await stack.undo(), true);
  assert.equal(store.objects.has("k1"), false);
  assert.equal(fake.serverObjects.size, 0);
  assert.equal(store.revision, 2);

  assert.equal(await stack.redo(), true);
  const secondId = store.objects.get("k1")?.id;
  assert.equal(secondId, 2);
  assert.notEqual(secondId, firstId);
  assert.equal(store.objects.get("k1")?.name, "Lantai 1");
  assert.equal(store.revision, 3);
});

test("delete then undo restores object and later edit uses new id", async () => {
  const fake = createFakeApi();
  const store = makeStore();
  const stack = new CommandStack();

  // 1. Tambah A (id 1)
  await stack.do(addObjectCmd(fake.api, "floor10", store, "kA", samplePlane({ name: "A" })));
  const oldId = store.objects.get("kA")!.id;
  assert.equal(oldId, 1);

  // 2. Ubah A -> A2
  const editCmd = editObjectCmd(
    fake.api,
    "floor10",
    store,
    "kA",
    { name: "A", yaw_deg: 0 },
    { name: "A2", yaw_deg: 45 },
  );
  assert.deepEqual(editCmd.label, { action: "edit", name: "A2" });
  await stack.do(editCmd);
  assert.equal(store.objects.get("kA")?.name, "A2");
  assert.equal(store.objects.get("kA")?.yaw_deg, 45);

  // 3. Hapus A2
  const delCmd = deleteObjectCmd(fake.api, "floor10", store, "kA");
  assert.deepEqual(delCmd.label, { action: "delete", name: "A2" });
  await stack.do(delCmd);
  assert.equal(store.objects.has("kA"), false);
  assert.equal(fake.serverObjects.size, 0);

  // 4. Undo hapus -> dipulihkan dengan id baru (id 2)
  assert.equal(await stack.undo(), true);
  const restored = store.objects.get("kA");
  assert.ok(restored);
  assert.notEqual(restored.id, oldId);
  assert.equal(restored.name, "A2");
  const callsBeforeUndoEdit = fake.calls.length;

  // 5. Undo ubah -> memanggil editObject pada id baru, bukan id lama
  assert.equal(await stack.undo(), true);
  const callsAfterRestore = fake.calls.slice(callsBeforeUndoEdit);
  assert.equal(callsAfterRestore.length, 1);
  assert.equal(callsAfterRestore[0].op, "edit");
  assert.equal(callsAfterRestore[0].oid, restored.id);
  assert.notEqual(callsAfterRestore[0].oid, oldId);

  const serverObj = fake.serverObjects.get(restored.id);
  assert.ok(serverObj);
  assert.equal(serverObj.name, "A");
  assert.equal(serverObj.yaw_deg, 0);
});

test("commands always use latest revision", async () => {
  const fake = createFakeApi();
  const store = makeStore();
  const stack = new CommandStack();

  await stack.do(addObjectCmd(fake.api, "floor10", store, "k1", samplePlane()));
  assert.equal(store.revision, 1);

  // Simulasikan perubahan revisi dari luar (misal PATCH /nav-settings) sebelum undo.
  store.revision = fake.bumpExternal();
  assert.equal(store.revision, 2);

  assert.equal(await stack.undo(), true);
  assert.equal(store.revision, 3);
  assert.equal(fake.rev, 3);
  assert.equal(fake.calls[fake.calls.length - 1].rev, 2);
});

test("stale revision error propagates and stacks unchanged", async () => {
  const fake = createFakeApi();
  const store = makeStore();
  const stack = new CommandStack();

  await stack.do(addObjectCmd(fake.api, "floor10", store, "k1", samplePlane()));
  assert.equal(stack.canUndo, true);
  assert.equal(stack.canRedo, false);

  fake.setForceStale(true);
  await assert.rejects(() => stack.undo(), /stale revision/);
  assert.equal(stack.canUndo, true);
  assert.equal(stack.canRedo, false);
  assert.equal(store.objects.has("k1"), true);
});



test("historyLabels", async () => {
  const stack = new CommandStack();
  const a = { action: "edit", name: "A" } as const;
  const b = { action: "edit", name: "B" } as const;
  const command = (label: Command["label"]): Command => ({ label, async apply() {}, async revert() {} });
  await stack.do(command(a));
  await stack.do(command(b));
  await stack.undo();
  assert.deepEqual(stack.history, { undo: [a], redo: [b] });
  await stack.undo();
  assert.deepEqual(stack.history, { undo: [], redo: [a, b] });
});

test("history keeps an action-like object name intact on both stacks", async () => {
  const { api } = createFakeApi();
  const store = makeStore();
  const stack = new CommandStack();
  const name = "Tambah Ubah Lab";
  await stack.do(addObjectCmd(api, "floor10", store, "kA", samplePlane({ name })));
  await stack.do(editObjectCmd(api, "floor10", store, "kA", { yaw_deg: 0 }, { yaw_deg: 20 }));
  const add = { action: "add", name };
  const edit = { action: "edit", name };
  assert.deepEqual(stack.history, { undo: [add, edit], redo: [] });
  await stack.undo();
  assert.deepEqual(stack.history, { undo: [add], redo: [edit] });
});
