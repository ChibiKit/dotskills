// node --test tests/hub-ui-narrow.test.mjs
// 허브 화면: 좁은 너비에서 탭과 버튼 묶음이 제 칸을 넘지 않고 고르는 칸이 제 글을 보이는지, field-sizing 이 없는 브라우저에서도 글 칸이 글만큼 커지는지, 분해형(NFD) 글도 찾는지, 사람이 쓴 개정 메모를 그대로 두는지.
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

  scenario("좁은 화면의 산출물 거르개는 한 줄에 하나씩 놓여 고른 글이 잘리지 않는다", async ({ page, visit, clean }) => {
    /** 고른 글의 너비와 칸에서 글이 놓일 너비. 화살표 자리 20px 을 뺀다. */
    const filters = () => page.evaluate(() => [...document.querySelectorAll(".gallery-selects select")].map((el) => {
      const style = getComputedStyle(el), pen = document.createElement("canvas").getContext("2d"), box = el.getBoundingClientRect();
      pen.font = style.font;
      return { text: el.selectedOptions[0].label, need: pen.measureText(el.selectedOptions[0].label).width, room: el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 20, left: box.left, top: box.top, width: box.width, all: el.parentElement.clientWidth };
    }));
    for (const code of LOCALES) {
      await chooseLanguage(page, code);
      await visit("#/artifacts");
      await page.see(".gallery-selects", "");
      for (const width of [320, 360, 480]) {
        await page.resize(width, 800);
        const [issue, spec] = await filters(), name = `${code} ${width}px`;
        for (const box of [issue, spec]) {
          assert.ok(box.need <= box.room, `${name}: ${box.text} ${Math.round(box.need)} > ${Math.round(box.room)}`);
          assert.ok(Math.abs(box.width - box.all) <= 1, `${name}: 칸을 다 쓴다`);
        }
        assert.ok(issue.left === spec.left && spec.top > issue.top, `${name}: 세로로 놓인다`);
        assert.deepEqual(await outside(page), [], name);
        await clean(name);
        if (code === "de" && width === 320) await page.shot("narrow-320-de-artifacts.png");
      }
      await page.resize(1440, 900);
    }
  }, { readOnly: true });

  scenario("field-sizing 이 없는 브라우저에서도 글 칸이 글만큼 커지고 손으로 늘릴 수 있다", async ({ hub, page, visit, clean }) => {
    const long = "A long line that has to wrap in the editor column. ".repeat(12).trim();
    const spec = hub.addSpec({ title: long, northStar: `first\nsecond\nthird\n${long}` });
    const supports = await page.evaluate(() => {
      const rules = (list) => [...list].flatMap((rule) => [rule, ...(rule.cssRules ? rules(rule.cssRules) : [])]);
      const all = [...document.styleSheets].flatMap((sheet) => rules(sheet.cssRules));
      // Firefox·Safari 처럼 이 속성을 모르는 것으로 만든다.
      for (const rule of all) rule.style?.removeProperty("field-sizing");
      return all.filter((rule) => rule instanceof CSSSupportsRule && /not \(field-sizing: content\)/.test(rule.conditionText)).flatMap((rule) => [...rule.cssRules]).map((rule) => `${rule.selectorText} ${rule.style.resize}`);
    });
    /** 글이 칸보다 커서 가려진 글 칸과, 남는 자리가 한 줄이 넘는 칸. */
    const misfits = () => page.evaluate(() => [...document.querySelectorAll(".editor textarea")].filter((el) => el.value).map((el) => [el.value.slice(0, 20), el.scrollHeight - el.clientHeight, el.clientHeight]).filter(([, hidden]) => hidden > 0));
    const height = () => page.evaluate(() => document.querySelector(".north-star-text").offsetHeight);
    await visit(`#/specs/${spec.id}`);
    await page.see(".editor-bar", spec.id);
    await until(async () => (await misfits()).length === 0, "처음부터 글만큼 크다");
    const before = await height();
    assert.ok(before > 90, String(before));
    await clean("자동 높이");

    const type = (text) => page.evaluate((value) => { const el = document.querySelector(".north-star-text"); el.focus(); el.value = value; el.dispatchEvent(new InputEvent("input", { bubbles: true })); return el.offsetHeight; }, text);
    assert.ok(await type(`${long}\n${"line\n".repeat(20)}end`) > before, "쓰는 동안 커진다");
    assert.deepEqual(await misfits(), []);
    assert.ok(await type("short") < 40, "지우면 다시 작아진다");
    await page.key("Escape");
    await until(async () => await height() === before, "되돌리면 처음 높이다");

    await page.resize(600, 900);
    await until(async () => (await misfits()).length === 0 && await height() > before, "좁아지면 다시 맞춘다");
    await page.evaluate(() => { location.hash = "#/board"; });
    await page.resize(1440, 900);
    await visit(`#/specs/${spec.id}`);
    await until(async () => await height() === before, "숨었다가 보여도 맞다");
    assert.deepEqual(supports, [".editor textarea vertical"], "손으로 늘릴 수 있다");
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
