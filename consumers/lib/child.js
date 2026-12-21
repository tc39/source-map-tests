// Runs the tests it is sent through one adapter and sends back each result.
// The harness starts one of these per consumer (see ./harness.js).

import adapters from "../adapters/index.js";
import { message, runTest } from "./harness.js";

const adapter = adapters.find(({ name }) => name === process.argv[2]);

process.on("message", async test => {
  let result;
  try {
    result = await runTest(adapter, test);
  } catch (e) {
    result = { outcome: "error", detail: message(e) };
  }
  process.send(result);
});
