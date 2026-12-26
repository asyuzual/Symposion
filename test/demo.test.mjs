import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ledger } from "../examples/retry.mjs";

test("a lost reply can duplicate a charge, while checking IDs preserves distinct requests", () => {
  const unchecked = ledger();
  const checked = ledger();
  for (const id of ["A", "A", "B", "A"]) {
    unchecked.charge(id);
    checked.charge(id, true);
  }
  assert.deepEqual(unchecked.entries(), ["A", "A", "B", "A"]);
  assert.deepEqual(checked.entries(), ["A", "B"]);
});

test("offline demo preserves the measured outcome, the change of mind and the open decision", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "review-demo-test-"));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const root = fileURLToPath(new URL("../", import.meta.url));
  const output = execFileSync(process.execPath, [path.join(root, "examples/demo.mjs")], {
    cwd:dir, encoding:"utf8", env:{...process.env, TMPDIR:dir, TEMP:dir, TMP:dir, SYMPOSION_HOME:path.join(dir,"unused")},
  });
  const file = output.match(/Read the review in (.+)/)[1];
  assert.equal(fs.existsSync(path.join(dir,"unused")), false);
  const doc = fs.readFileSync(file,"utf8");
  for (const term of ["[VERIFIED]", "Belief revised:", "[OPEN FORK]", "Scripted review"]) assert.ok(doc.includes(term));
  assert.match(doc, /Without the check, A appeared twice\. With the check, A and B each appeared once\./);
  assert.match(doc, /\[OPEN FORK\].*How long should we ask the customer to wait\?/);
  const example = fs.readFileSync(path.join(root,"examples/BANQUET.md"),"utf8");
  assert.match(example, /^- \*\*Workspace:\*\* local demo directory$/m);
  const normalize = s => s.replace(/- \*\*Workspace:\*\* .+/g,"").replace(/\d{4}-\d\d-\d\dT[0-9:.]+Z/g,"");
  assert.equal(normalize(doc), normalize(example));
});
