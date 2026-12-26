// Ten independently checked cases selected from two real regression suites.
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSpec } from "../src/spec.mjs";

const {cases}=JSON.parse(readFileSync(new URL("./coverage-cases.json",import.meta.url)));
for (const [index,[goal,quotes,ok]] of cases.entries()) {
  test("intent coverage regression " + (index+1) + " " + JSON.stringify(goal),()=>{
    const checks=quotes.map((quote,i)=>({quote,check:"case"+i,by:["t"]}));
    const verify=()=>normalizeSpec(goal,[{id:"t"}],checks);
    if (ok) assert.doesNotThrow(verify);
    else assert.throws(verify,/Each spec quote must be an exact substring|Uncovered goal text/);
  });
}
