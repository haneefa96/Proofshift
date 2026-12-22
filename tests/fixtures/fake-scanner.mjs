// TEST DOUBLE for the SonarQube scanner. Used only by the test suite.
import { writeFileSync } from "node:fs";

const properties = new Map(process.argv.slice(2).map((arg) => {
  const at = arg.indexOf("=");
  return [arg.slice(2, at), arg.slice(at + 1)];
}));
if (!process.env.SONAR_TOKEN) throw new Error("no token");
writeFileSync(
  properties.get("sonar.scanner.metadataFilePath"),
  `projectKey=${properties.get("sonar.projectKey")}\ndashboardUrl=https://sonar.test/dashboard?id=x&branch=${properties.get("sonar.branch.name")}\nceTaskId=task-1\n`
);
