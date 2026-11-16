// Adapter for `@jridgewell/trace-mapping`.

import { createRequire } from "node:module";
import { AnyMap, decodedMappings, originalPositionFor } from "@jridgewell/trace-mapping";

const require = createRequire(import.meta.url);

export default {
  name: "trace-mapping",
  version: require("@jridgewell/trace-mapping/package.json").version,
  supports: { ignoreList: true },

  load(mapText, mapUrl) {
    // AnyMap handles index maps as well as plain ones.
    const map = new AnyMap(mapText, mapUrl);
    // Mappings are decoded lazily; force it so that invalid mappings are
    // reported at load time.
    decodedMappings(map);
    return map;
  },

  originalPositionFor(map, line, column) {
    // Lines are 1-based in this library.
    const position = originalPositionFor(map, { line: line + 1, column });
    return {
      source: position.source,
      line: position.line === null ? null : position.line - 1,
      column: position.column,
      name: position.name,
    };
  },

  ignoreList(map) {
    return (map.ignoreList ?? []).map(index => map.resolvedSources[index]);
  },
};
