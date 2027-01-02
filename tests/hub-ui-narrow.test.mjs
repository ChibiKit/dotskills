// node --test tests/hub-ui-narrow.test.mjs
// 허브 화면: 좁은 너비에서 탭과 버튼 묶음이 제 칸을 넘지 않는지, 분해형(NFD) 글도 찾는지, 사람이 쓴 개정 메모를 그대로 두는지.
import { describe } from "node:test";
import assert from "node:assert/strict";
import { findChrome, until } from "./support/chrome.mjs";
import { dictionaries, LOCALES, scenario } from "./support/hub-mock.mjs";

const chooseLanguage = async (page, code) => {
  await page.evaluate((value) => { const el = document.querySelector("#hub-lang-select"); el.value = value; el.dispatchEvent(new Event("change")); }, code);
  await page.see("#new-spec", dictionaries[code]["action.newSpec"]);
};
/** 제 칸이나 화면의 오른쪽을 넘었거나, 글자 끝을 눌러도 닿지 않는 탭과 버튼. */
const outside = (page) => page.evaluate(() => {
  const wide = document.documentElement.clientWidth;
  const found = document.documentElement.scrollWidth > wide ? [`page ${document.documentElement.scrollWidth} > ${wide}`] : [];
  for (const group of document.querySelectorAll(".tabs, .segmented")) {
    if (!group.checkVisibility()) continue;
    const parent = group.parentElement, limit = Math.min(wide, parent.getBoundingClientRect().right - parseFloat(getComputedStyle(parent).paddingRight));
    for (const el of group.children) {
      const box = el.getBoundingClientRect();
      if (box.right > limit + 1) found.push(`${el.textContent}: ${Math.round(box.right)} > ${Math.round(limit)}`);
    }
  }
  return found;
});

describe("허브 화면의 너비·찾기·메모", { concurrency: 3, skip: !findChrome() && "Chrome 이 없다 (DOTSKILLS_CHROME 로 지정)" }, () => {
  scenario("탭과 버튼 묶음이 여덟 언어의 모든 너비에서 칸 안에 있다", async ({ page, visit, clean }) => {
    for (const code of LOCALES) {
      await chooseLanguage(page, code);
      for (const [view, selector, widths] of [["specs", ".editor-bar .segmented", [320, 360, 375, 390]], ["artifacts", ".gallery-bar .segmented", [320, 360, 375, 390, 861, 1024]]]) {
        await visit(`#/${view}`);
        await page.see(selector, "");
        for (const width of widths) {
          await page.resize(width, 800);
          assert.deepEqual(await outside(page), [], `${code} ${view} ${width}px`);
          await clean(`${code} ${view} ${width}px`);
        }
        await page.resize(1440, 900);
      }
    }
  }, { readOnly: true });

  scenario("완성형과 분해형으로 적은 글을 서로 찾는다", async ({ hub, page, visit }) => {
    hub.addSpec({ title: "모바일결제", northStar: "x" });
    hub.addSpec({ title: "환불창구".normalize("NFD"), northStar: "x" });
    hub.addIssue({ title: "결제 재시도" });
    await page.evaluate(() => location.reload());
    await page.see(".spec-list", "모바일결제");
    const hits = (selector) => page.evaluate((css) => [...document.querySelectorAll(css)].map((el) => el.textContent.normalize("NFC")), selector);
    for (const form of ["NFC", "NFD"]) {
      for (const [word, title] of [["결제", "모바일결제"], ["환불", "환불창구"]]) {
        await page.fill("#view-specs input[type=search]", word.normalize(form));
        await until(async () => (await hits(".spec-item-title")).join() === title, `${form} ${title}`);
      }
      await visit("#/board");
      await page.fill("#view-board input[type=search]", "재시도".normalize(form));
      await until(async () => (await hits("#view-board .card")).length === 1, `${form} 이슈`);
      await visit("#/specs");
    }
  }, { readOnly: true });

  scenario("사람이 쓴 개정 메모는 서버의 말과 같아도 옮기지 않는다", async ({ hub, page, visit }) => {
    const spec = hub.addSpec({ title: "Payment history", northStar: "x", version: 2 });
    hub.addRevision(spec, "human", "NODE-1 updated");
    spec.version = 3;
    hub.addRevision(spec, "human", "NODE-1 updated", 0, { nodeId: "NODE-1", change: "updated" });
    await visit(`#/specs/${spec.id}`);
    // 새 기획서가 뜨기 전에 누르면 앞서 보이던 기획서의 이력이 열렸다가 닫힌다.
    await until(() => page.evaluate((title) => document.querySelector('.spec-title')?.value === title, spec.title), "기획서");
    for (const code of LOCALES) {
      await chooseLanguage(page, code);
      await page.click(".history");
      await page.see('.revisions [data-version="2"]', "NODE-1 updated");
      await page.see('.revisions [data-version="3"]', dictionaries[code]["revisionNote.updated"].replace("{id}", "NODE-1"));
      await page.key("Escape");
    }
  }, { readOnly: true });
});
