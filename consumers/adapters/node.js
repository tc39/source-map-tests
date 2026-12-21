// Adapter for Node's built-in `SourceMap` class.

import { SourceMap } from "node:module";

export default {
  name: "node",
  version: process.versions.node,

  // The class takes no map URL and does not resolve sources.
  load(mapText) {
    return new SourceMap(JSON.parse(mapText));
  },

  originalPositionFor(sourceMap, line, column) {
    // An unmapped position comes back as an empty object, which leaves every
    // field unset.
    const entry = sourceMap.findEntry(line, column);
    return {
      source: entry.originalSource,
      line: entry.originalLine,
      column: entry.originalColumn,
      name: entry.name,
    };
  },

  // No `ignoreList`: `SourceMap` has no ignore-list API; its `payload` only
  // echoes the input.
};
