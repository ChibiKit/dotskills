// 언어마다 여러 import 꼴을 따라가 덮는 시험을 빠뜨리지 않는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import { PYTHON, repository, scoped } from "./support/affected-repo.mjs";

test("JS 의 여러 import 꼴을 따라가고, 찾지 못한 import 는 언제나 고른다", (t) => {
  const { plan } = repository(t, {
    "package.json": '{"private":true,"workspaces":["packages/*"],"devDependencies":{"vitest":"1"}}',
    "packages/lib/package.json": '{"name":"@x/lib","main":"dist/index.js"}', "packages/lib/src/index.ts": 'export { deep } from "./deep.js";\n', "packages/lib/src/deep.ts": "export const deep = 1;\n",
    "app/m.js": "", "app/view/Button.tsx": "", "app/plugins/one.js": "", "app/data.json": "{}", "app/prompt.md": "hi", "app/run.js": "", "app/tail.js": "",
    "t/lib.test.ts": 'import { deep } from "@x/lib";\n',
    "t/require.test.cjs": 'const re = /["\'`/]/; const m = require("../app/m");\n',
    "t/dynamic.test.mjs": "const s = `${[1].map((x) => `//${x}`)} /*`;\nawait import('../app/m.js');\n",
    "t/alias.test.tsx": 'import { Button } from "@/view/Button";\nexport const x = <p>Don\'t</p>;\n',
    "t/pattern.test.js": "readdirSync('app/plugins');\n",
    "t/spawn.test.js": 'spawn(path.join(ROOT, "app", "run.js")); readFileSync("app/data.json"); read("prompt.md");\n',
    "t/fork.test.js": 'fork("../app/worker"); ', "app/worker.js": "",
    "t/broken.test.js": 'import "../dist/made-by-build.js";\n',
    "t/tail.test.js": 'import { a, // don\'t; "\n  b } from\n  "../app/tail.js";\n',
  });
  const always = ["t/broken.test.js"];
  const cases = {
    "packages/lib/src/deep.ts": ["t/lib.test.ts"], "app/m.js": ["t/require.test.cjs", "t/dynamic.test.mjs"], "app/view/Button.tsx": ["t/alias.test.tsx"],
    "app/plugins/one.js": ["t/pattern.test.js"], "app/run.js": ["t/spawn.test.js"], "app/data.json": ["t/spawn.test.js"], "app/tail.js": ["t/tail.test.js"], "app/worker.js": ["t/fork.test.js"],
  };
  for (const [file, expected] of Object.entries(cases)) scoped(plan({ [file]: "// x\n" }), [...expected, ...always]);
  scoped(plan({ "app/prompt.md": "bye" }), ["t/spawn.test.js"]);
  scoped(plan({ "app/m.js": null }), [...cases["app/m.js"], ...always]);
  const picked = plan({ "t/tail.test.js": "// x\n" });
  scoped(picked, ["t/tail.test.js"]);
  assert.deepEqual(picked.commands[0].argv, ["npx", "--no-install", "vitest", "run", "t/tail.test.js"]);
  assert.equal(plan({ "t/tail.test.js": null }).mode, "none", "지운 시험은 돌릴 것이 없다");
});

test("Python 의 여러 import 꼴을 따라간다", (t) => {
  const { plan } = repository(t, { ...PYTHON,
    "lib/pkg/sub/__init__.py": "", "lib/pkg/sub/deep.py": "from ..a import A\n", "lib/pkg/late.py": "", "lib/pkg/named.py": "",
    "pytests/test_deep.py": "def test():\n    if True: import os, pkg.sub.deep as d\n",
    "pytests/late_test.py": 'import importlib\nx = importlib.import_module("pkg.late")\nx = "# \'"\nfrom pkg \\\n    import named\n',
    "pytests/test_free.py": "import importlib, sys\nimportlib.import_module(sys.argv[1])\n",
  });
  const always = ["pytests/test_free.py"];
  scoped(plan({ "lib/pkg/a.py": "A = 2\n" }), ["pytests/test_b.py", "pytests/test_deep.py", ...always]);
  scoped(plan({ "lib/pkg/late.py": "x = 1\n" }), ["pytests/late_test.py", ...always]);
  scoped(plan({ "lib/pkg/named.py": "x = 1\n" }), ["pytests/late_test.py", ...always]);
  scoped(plan({ "lib/pkg/__init__.py": "x = 1\n" }), ["pytests/test_b.py", "pytests/test_z.py", "pytests/test_deep.py", "pytests/late_test.py", ...always]);
});
