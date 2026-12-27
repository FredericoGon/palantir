import { expect, it } from "vitest";
import { featureDir, issuesDir, specPath, ticketPath } from "../src/core/ticket-paths.ts";

it.each([".scratch", "docs/tickets"])("builds project-relative paths below %s", (ticketsDir) => {
  expect(featureDir(ticketsDir, "csv-export")).toBe(`${ticketsDir}/csv-export`);
  expect(specPath(ticketsDir, "csv-export")).toBe(`${ticketsDir}/csv-export/spec.md`);
  expect(issuesDir(ticketsDir, "csv-export")).toBe(`${ticketsDir}/csv-export/issues`);
  expect(ticketPath(ticketsDir, "csv-export", "01-write-csv.md")).toBe(
    `${ticketsDir}/csv-export/issues/01-write-csv.md`,
  );
});
