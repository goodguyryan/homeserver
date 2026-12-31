import { parentPort, workerData } from "node:worker_threads";
import { Session } from "../managed/dist/contract.js";

const tester = new Session(...workerData);
parentPort.on("message", async (assignment) => {
  parentPort.postMessage(await tester.run(assignment));
});
