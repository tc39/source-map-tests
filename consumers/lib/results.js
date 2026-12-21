// What the writer of a results file (./harness.js, ../run.js) and its reader
// (./render.js) have to agree on. The format is described in ../README.md.

export const SCHEMA_VERSION = 1;

// Every outcome a test can have, in the order in which they are reported.
export const OUTCOMES = ["pass", "fail", "lenient", "unsupported", "error"];
