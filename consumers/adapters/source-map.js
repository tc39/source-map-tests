// Adapter for Mozilla's `source-map` library.

import { createRequire } from "node:module";
import { SourceMapConsumer } from "source-map";

const require = createRequire(import.meta.url);

export default {
  name: "source-map",
  version: require("source-map/package.json").version,
  supports: { ignoreList: true },

  async load(mapText, mapUrl) {
    const consumer = await new SourceMapConsumer(mapText, mapUrl);
    try {
      // Mappings are decoded lazily; force it so that invalid mappings are
      // reported at load time.
      consumer.eachMapping(() => {});
    } catch (e) {
      consumer.destroy();
      throw e;
    }
    return consumer;
  },

  originalPositionFor(consumer, line, column) {
    // Lines are 1-based in this library.
    const position = consumer.originalPositionFor({ line: line + 1, column });
    return {
      source: position.source,
      line: position.line === null ? null : position.line - 1,
      column: position.column,
      name: position.name,
    };
  },

  ignoreList(consumer) {
    // The library only knows the pre-standard `x_google_ignoreList` field,
    // which it stores as given: indices into `sources`.
    return (consumer.x_google_ignoreList ?? []).map(index => consumer.sources[index]);
  },

  dispose(consumer) {
    consumer.destroy();
  },
};
