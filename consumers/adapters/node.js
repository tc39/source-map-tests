// Adapter for Node's built-in `SourceMap` class.

import { SourceMap } from "node:module";

export default {
  name: "node",
  version: process.versions.node,
  // `SourceMap` has no ignore-list API; its `payload` only echoes the input.
  supports: { ignoreList: false },

  // The class takes no map URL and does not resolve sources.
  load(mapText) {
    return new SourceMap(JSON.parse(mapText));
  },

  originalPositionFor(sourceMap, line, column) {
    // An unmapped position comes back as an empty object.
    const entry = sourceMap.findEntry(line, column);
    return {
      source: entry.originalSource ?? null,
      line: entry.originalLine ?? null,
      column: entry.originalColumn ?? null,
      name: entry.name ?? null,
    };
  },

  ignoreList() {
    throw new Error("unsupported");
  },
};
