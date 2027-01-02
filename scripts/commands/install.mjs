/** install — 옵션을 먼저 확인하고 설치기를 부른다. 모르는 옵션은 다른 명령처럼 종료 코드 2 로 끝나고, 설치기를 읽지도 않는다. */
import { t } from "../lib/cli-i18n.mjs";
import { UsageError, wordsOf } from "./context.mjs";

/** scripts/install.mjs 의 FLAGS·LISTS 와 같아야 한다. tests/cli-help.test.mjs 가 견준다. */
export const INSTALL_OPTIONS = {
  switches: ["--dry-run", "--force", "--env", "--skip-gortex-download", "--prune-project-rules"],
  values: ["--with", "--without", "--host"],
};

export async function install(args) {
  // 엔진 되돌리기는 설치기가 제 형식을 확인하고 틀리면 2 를 돌려준다.
  if (!args.includes("--restore-prev-engine") && !args.includes("--reason")) {
    const words = wordsOf(args, INSTALL_OPTIONS);
    if (words.length) throw new UsageError(t("args.unknownArgument", { names: words.join(" ") }));
  }
  return (await import("../install.mjs")).install(args);
}
