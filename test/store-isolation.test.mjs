import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SymposionStore } from "../src/store.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-store-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, "project");
  fs.mkdirSync(workspace);
  const store = new SymposionStore(path.join(root, "home"));
  const id = "review";
  store.createRoom({ id, workspace, goal: "Review photo cleanup" });
  return { store, id, root, workspace };
}

test("recall needs the same workspace and an explicit matching tag", (t) => {
  const { store, id, root, workspace } = fixture(t);
  const save = (decision, options) => store.savePrecedent({ workspace, decision, ...options });
  const room = store.loadRoom(id);
  const recall = (overrides) => store.recallPrecedentsForRoom({ ...room, ...overrides }).map((p) => p.id);
  save("Photo cleanup", { workspace: root, tags: ["photo"] });
  save("Photo cleanup", { sourceRoomId: id });
  save("Archive reports", { reopeningCondition: "Photo cleanup" });
  save("Review photo exports");
  save("Photo cleanup");
  save("Cleanup", {tags:["hot"]});
  const retired = save("Photo cleanup", {tags:["photo"]});
  store.updatePrecedentStatus(retired.id, { status: "retired" });
  assert.deepEqual(recall(), []);

  const tagged = save("Preserve originals", { tags: ["PHOTO"] });
  const match = save("Disable scheduled photo cleanup", {tags:["photo cleanup"]});
  assert.deepEqual(recall(), [match.id, tagged.id]);
  assert.deepEqual(recall({ workspace: null }), []);
  assert.deepEqual(recall({ goal: "Archive policy", pins: [{ label: "photo-cleanup.md" }] }), [match.id, tagged.id]);
  const chinese = save("照片清理采用保留策略", {tags:["照片清理"]});
  assert.deepEqual(recall({ goal: "设计照片清理流程" }), [chinese.id]);
});

test("native replies and new blind sessions cannot acknowledge or rewind manual reads", (t) => {
  const { store, id } = fixture(t);
  const seat = () => store.loadRoom(id).participants.reader;
  const read = (advanceCursor) => store.readDeltaForParticipant(id, "reader", { advanceCursor, limit: 1 });
  const post = (body) => store.postMessage(id, { from: "human", body });
  const native = (through, blindRound = false) => store.postMessage(id, {
    from: "reader", body: "response", blindRound,
    deliveredThroughSeq: through,
    nativeDelivery: { sessionId: blindRound ? "fresh" : "first", through },
    provenance: { runtime: "example" },
  });
  post("first");
  native(1);
  assert.equal(seat().lastSeenSeq, 0);
  assert.equal(seat().delivery.through, 2);
  assert.deepEqual(read(false).messages.map((m) => m.seq), [1]);
  post("second");
  post("concurrent");
  native(3);
  assert.equal(seat().delivery.through, 3);
  assert.equal(read(true).newCursor, 2);
  assert.equal(seat().delivery.through, 3);
  native(0, true);
  assert.equal(seat().lastSeenSeq, 2);
  assert.equal(seat().delivery.through, 0);
  assert.deepEqual(read(true).messages.map((m) => m.seq), [3]);
  assert.deepEqual(read(true).messages.map((m) => m.seq), [4]);
  native(0, true);
  assert.deepEqual(read(false).messages, []);
});

test("pin checks cover the whole file, including changes outside the requested lines", (t) => {
  const { store, id, workspace } = fixture(t);
  const target = path.join(workspace, "material.txt");
  fs.writeFileSync(target, "same\nold");
  const old = store.pinContext(id, { target, lines: "1-1" });
  const note = store.pinContext(id, { kind: "note", note: "retain me" });
  const initial = store.loadRoom(id);
  store.assertPinsUnchanged(initial);
  fs.writeFileSync(target, "same\nnew");
  assert.throws(() => store.readPin(id, old.id, { endLine: 1 }), /changed.*re-pin/i);
  assert.throws(() => store.assertPinsUnchanged(initial), /changed.*re-pin/i);

  const current = store.pinContext(id, { target: "material.txt" });
  assert.notEqual(current.id, old.id);
  assert.deepEqual(store.loadRoom(id).pins.map((pin) => pin.id), [note.id, current.id]);
  assert.equal(store.readPin(id, current.id).content, "same\nnew");
  store.assertPinsUnchanged(store.loadRoom(id));
  assert.throws(() => store.assertPinsUnchanged(initial), /changed/i);
});

test("overwriting an artifact invalidates its old snapshot and keeps the new version readable", (t) => {
  const { store, id } = fixture(t);
  store.saveArtifact(id, { name: "review.md", content: "draft" });
  const initial = store.loadRoom(id);
  const current = store.saveArtifact(id, { name: "review.md", content: "updated" });
  assert.throws(() => store.assertPinsUnchanged(initial), /changed/i);
  store.assertPinsUnchanged(store.loadRoom(id));
  assert.equal(store.readPin(id, current.id).content, "updated");
});

test("pin creation, reads and dispatch all enforce the workspace boundary", (t) => {
  const { store, id, root, workspace } = fixture(t);
  const outside = path.join(root, "other.txt");
  fs.writeFileSync(outside, "same");
  assert.throws(() => store.pinContext(id, { target: outside }), /outside banquet workspace/);
  assert.deepEqual(store.loadRoom(id).pins, []);

  const target = path.join(workspace, "material.txt");
  fs.writeFileSync(target, "same");
  const pin = store.pinContext(id, { target });
  if (process.platform === "win32") return; // Symlink creation can require elevated rights.
  fs.unlinkSync(target);
  fs.symlinkSync(outside, target);
  assert.throws(() => store.readPin(id, pin.id), /outside banquet workspace/);
  assert.throws(() => store.assertPinsUnchanged(store.loadRoom(id)), /outside banquet workspace/);
});
