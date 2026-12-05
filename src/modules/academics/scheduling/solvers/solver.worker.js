import { parentPort, workerData } from "node:worker_threads";
import { solveClassTimetable } from "./classTimetable.solver.js";
import { solveExamTimetable } from "./examTimetable.solver.js";

/* A worker thread's one solve (see services/solverRunner.service.js): workerData is
   { kind: "CLASS" | "EXAM", input }; the solver's result is posted back. The solvers are
   pure, so the thread needs nothing else: no database, no configuration. */
const SOLVERS = { CLASS: solveClassTimetable, EXAM: solveExamTimetable };

const solve = SOLVERS[workerData.kind];
if (!solve) throw new Error(`Unknown solver "${workerData.kind}"`);
parentPort.postMessage(solve(workerData.input));
