// The consumers in the matrix, in column order.

import chromeDevtools from "./chrome-devtools.js";
import node from "./node.js";
import rollup from "./rollup.js";
import sourceMap from "./source-map.js";
import traceMapping from "./trace-mapping.js";

export default [sourceMap, traceMapping, node, chromeDevtools, rollup];
