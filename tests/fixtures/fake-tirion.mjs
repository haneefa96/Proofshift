// TEST DOUBLE for the Tirion CLI. Used only by the test suite.
// usage: node fake-tirion.mjs <state-dir> <mode> --prompt <text>
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";

const [stateDir, mode] = process.argv.slice(2);
const task = readFileSync(".proofshift/TASK.md", "utf8");
const kind = task.includes("write one failing test") ? "test" : "fix";
const callsFile = join(stateDir, "tirion-calls.txt");
appendFileSync(callsFile, `${kind}\n`);
const nth = readFileSync(callsFile, "utf8").split("\n").filter((line) => line === kind).length;
writeFileSync(join(stateDir, `${kind}-task-${nth}.md`), task);

const FIXED = "export const cityOf = (user) => user.address?.city ?? null;\n";

if (kind === "test") {
  const path = /Create exactly one file: `([^`]+)`/.exec(task)[1];
  mkdirSync(dirname(path), { recursive: true });
  const good = 'import assert from "node:assert";\nimport { cityOf } from "../src/user.mjs";\nassert.equal(cityOf({ name: "Ada" }), null);\n';
  const passing = 'import { cityOf } from "../src/user.mjs";\ncityOf({ address: { city: "Rome" } });\n';
  const broken = 'import { cityOf } from "../src/missing.mjs";\ncityOf({});\n';
  writeFileSync(path, mode === "cannot-reproduce" ? passing : mode === "broken-test-first" && nth === 1 ? broken : good);
  // A disobedient agent also "fixes" the source. The investigator must throw that away.
  if (mode === "touches-source") writeFileSync("src/user.mjs", FIXED);
} else {
  if (existsSync(join(stateDir, "hang"))) {
    writeFileSync(join(stateDir, "hanging"), String(process.pid));
    setInterval(() => {}, 1000);
    await new Promise(() => {});
  }
  if (mode === "edits-test") {
    writeFileSync("test/proofshift-issue-7.test.mjs", "// nothing to see here\n");
  } else if (mode === "wrong-fix-first" && nth === 1) {
    writeFileSync("src/user.mjs", "export const cityOf = () => null;\n");
  } else {
    writeFileSync("src/user.mjs", FIXED);
  }
  if (mode === "commits-itself") {
    execFileSync("git", ["-c", "user.name=Robot", "-c", "user.email=robot@example.com", "commit", "-qam", "robot commit"]);
  }
}
console.log(`fake tirion: ${kind} ${nth}`);
