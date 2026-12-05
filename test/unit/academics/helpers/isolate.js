/* Imports a src file without its database, cache or config: each isolated file's imports,
   except the ones it keeps, become inert stubs, so the pure logic in it can be tested on its
   own and nothing reads .env or opens a connection.

     const { judge } = await isolate("src/.../x.service.js", { keep: ["../money.js"] });

   Register every file of a test before its first import (hooks apply to later imports). */
import { register } from "node:module";

const ROOT = new URL("../../../../", import.meta.url);
export const srcUrl = path => new URL(path, ROOT).href;

/* files: { "src/path.js": [kept specifiers] }; redirect: { "src/a.js": "src/b.js" } */
export const isolateModules = ({ files, redirect = {} }) => {
  register("./isolate.hooks.js", import.meta.url, {
    data: {
      isolated: Object.fromEntries(Object.entries(files).map(([path, keep]) => [srcUrl(path), keep])),
      redirect: Object.fromEntries(Object.entries(redirect).map(([from, to]) => [srcUrl(from), srcUrl(to)]))
    }
  });
  return path => import(srcUrl(path));
};
