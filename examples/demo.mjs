import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SymposionStore } from "../src/store.mjs";
import { album } from "./photo.mjs";

// The reviews are scripted. The checks run against the in-memory example.
const home = mkdtempSync(join(tmpdir(), "symposion-demo-"));
const store = new SymposionStore(home);
const id = "two-posts";
store.createRoom({id, workspace: home, goal: "Two posts share one photo. When can we remove the file? (Scripted review, live local checks.)"});
const post = (from, intent, body, fields = {}) => store.postMessage(id, {from, intent, body, ...fields});
post("editor", "proposal", "Delete the photo when the post disappears. That way we never leave orphaned files.", {blindRound:true});
post("reviewer", "proposal", "Two posts may point to the same photo. Deleting the first post must leave the second readable.", {blindRound:true});
const review = post("reviewer", "critique", "Try the editor’s rule on posts A and B. Then try checking for other references before deleting the file.", {
  objections: [{severity:"critical",text:"Deleting A could break the photo in B."}],
  cruxes: [
    {kind:"empirical_probe",title:"Does B still show the photo after A is removed?",detail:"Test both deletion rules.",probe:"node examples/demo.mjs"},
    {kind:"value_fork",title:"Should editors have an undo window?",detail:"The owner must choose whether to retain the final copy temporarily."},
  ],
});
const [objection, probe] = review.ledgerIds;
const before = album();
assert.equal(before.visible("b"),true);
before.remove("a");
assert.equal(before.visible("b"),false);
console.log("1. Delete immediately    B loses its photo");
const after = album();
after.remove("a",true);
assert.equal(after.visible("b"),true);
console.log("2. Check references      B keeps its photo");
after.remove("b",true);
assert.equal(after.hasFile(),false);
console.log("3. Remove the last post  The file is gone");
post("editor","answer","I missed the second reference. Check for other posts first.",{
  revisions:[{from:"Delete on every removal",to:"Delete only after the last reference",because:"The first check broke B."}],
});
const note="Local fixture passed. B keeps its photo until the final reference is removed.";
store.resolveCrux(id,probe,{resolution:note});
store.updateObjectionState(id,objection,{status:"verified",note,by:"human"});
store.concludeRoom(id,{summary:"Keep the photo while any post uses it. The owner still needs to choose an undo policy."});
console.log("Open question            Should editors have an undo window?");
console.log("\nScripted guests · no model calls · no changes to your usual rooms");
console.log("Read the review in " + store.markdownFile(id));
console.log("Optional Salon command (from the project root):");
console.log("node bin/symposion.mjs open --port 4322 --home " + JSON.stringify(home));
