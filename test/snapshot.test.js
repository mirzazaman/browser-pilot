import assert from "node:assert/strict";
import { test } from "node:test";
import { diffSnapshot, searchSnapshot, truncate } from "../server/src/snapshot.js";

const PAGE = `- main [ref=e1]:
  - list [ref=e2]:
    - listitem [ref=e3]:
      - button "Buy tea" [ref=e4]
    - listitem [ref=e5]:
      - button "Buy milk" [ref=e6]
  - paragraph [ref=e7]: Total 3`;

test("search keeps the parents of a match and nothing else", () => {
  const { count, text } = searchSnapshot(PAGE, "buy milk");
  assert.equal(count, 1);
  assert.deepEqual(text.split("\n").map((l) => /ref=(e\d)/.exec(l)[1]), ["e1", "e2", "e5", "e6"]);
});
test("search accepts a regex and reports no match", () => {
  assert.equal(searchSnapshot(PAGE, "/buy (tea|milk)/").count, 2);
  assert.equal(searchSnapshot(PAGE, "coffee").count, 0);
});
test("diff shows only changed lines with their parents", () => {
  const diff = diffSnapshot(PAGE, PAGE.replace("Total 3", "Total 5"));
  assert.equal(diff.added, 1);
  assert.equal(diff.removed, 1);
  assert.equal(diff.text, "- main [ref=e1]:\n  - paragraph [ref=e7]: Total 5");
});
test("diff notices one of several identical lines going away, and gives up on a new page", () => {
  assert.equal(diffSnapshot("- a\n- a", "- a").removed, 1);
  assert.equal(diffSnapshot(PAGE, "- x\n- y"), null);
  assert.equal(diffSnapshot(PAGE, PAGE).text, "");
});
test("truncate cuts at a line and says how much is left", () => {
  assert.equal(truncate("abc", 5, ""), "abc");
  assert.match(truncate("line one\nline two\nline three", 20, "More."), /^line one\nline two\n… 8 more|^line one\nline two\n… \d+ more/);
});
