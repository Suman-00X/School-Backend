/* Import cycles in src (AUD-149, AR-CQB-2): fails when a cycle crosses a module boundary.

     npm run check:cycles            # fails on a cross-module cycle; counts the others
     npm run check:cycles -- --all   # also lists the cycles inside one module

   A file's module is src/modules/<module>/; anything else in src (common, the entry points)
   counts as its own top-level folder or file. Cycles inside one module are tolerated (ESM
   resolves them as long as nothing is used while the files are still loading); a cycle that
   crosses modules couples their start-up order and is refused. Dynamic import() is skipped:
   it runs after loading, so it cannot take part in a load-order cycle. */
import path from "node:path";
import madge from "madge";

const root = path.resolve(import.meta.dirname, "..");
const listAll = process.argv.includes("--all");

const moduleOf = file => {
  const parts = file.split("/");
  return parts[0] === "modules" ? `modules/${parts[1]}` : parts[0].replace(/\.js$/, "");
};

const result = await madge(path.join(root, "src"), {
  fileExtensions: ["js"],
  detectiveOptions: { es6: { skipAsyncImports: true } }
});

const cycles = result.circular();
const crossing = cycles.filter(cycle => new Set(cycle.map(moduleOf)).size > 1);
const inside = cycles.filter(cycle => new Set(cycle.map(moduleOf)).size === 1);

const show = cycle => `  ${[...cycle, cycle[0]].join("\n    -> ")}`;
const byModule = Object.entries(Object.groupBy(inside, cycle => moduleOf(cycle[0])))
  .map(([module, list]) => `${module} ${list.length}`)
  .sort();

if (listAll) for (const cycle of inside) console.log(`Inside ${moduleOf(cycle[0])}:\n${show(cycle)}`);
console.log(
  `Import cycles: ${crossing.length} across modules, ${inside.length} inside one module` +
    (byModule.length ? ` (${byModule.join(", ")})` : "")
);
if (crossing.length) {
  for (const cycle of crossing)
    console.error(`Across ${[...new Set(cycle.map(moduleOf))].join(", ")}:\n${show(cycle)}`);
  console.error(
    "\nA cycle crosses a module boundary. Import another module through its public entry points only, and move what both sides need to the owning module's shared/ or models/ entry (docs/DECISIONS.md AR-CQB-1, AR-CQB-3)."
  );
  process.exit(1);
}
