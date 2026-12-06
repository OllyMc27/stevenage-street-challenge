const assert = require("node:assert/strict");
const { mkdir } = require("node:fs/promises");
const { resolve } = require("node:path");

const modulePath = process.env.PLAYWRIGHT_MODULE_PATH || "playwright";
const { chromium } = require(modulePath);
const browserPath = process.env.BROWSER_PATH;
const baseUrl = process.env.BASE_URL || "http://127.0.0.1:4173/";
const baseOrigin = new URL(baseUrl).origin;
const output = resolve("test-results");
const roundCount = 3;
const streetsPerRound = 5;
const totalStreets = roundCount * streetsPerRound;
let runningBrowser;

async function waitForApp(page) {
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await page.locator("#loading.done").waitFor({ timeout: 20_000 });
  await page.waitForTimeout(400);
}

async function startPractice(page) {
  await page.locator("#play-practice").click();
  await page.locator("#game-screen").waitFor();
  await page.locator(".drop-target").first().waitFor({ timeout: 25_000 });
  await page.waitForTimeout(400);
}

async function fillRound(page) {
  for (let slot = 0; slot < streetsPerRound; slot += 1) {
    await page.locator(".road-card:not(.assigned-card)").first().click();
    await page.locator(`.drop-target[data-slot="${slot}"]`).click();
  }
  await assert.doesNotReject(() => page.locator("#submit-answers:enabled").waitFor());
  await page.locator("#submit-answers").click();
  await page.locator("#round-result").waitFor();
}

(async () => {
  await mkdir(output, { recursive: true });
  const browser = runningBrowser = await chromium.launch({ headless: true, ...(browserPath ? { executablePath: browserPath } : {}) });
  const issues = [];
  const externalRequests = new Set();
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, timezoneId: "Europe/London" });
  const page = await context.newPage();
  page.on("console", message => { if (message.type() === "error") issues.push(`console: ${message.text()}`); });
  page.on("pageerror", error => issues.push(`page: ${error.message}`));
  page.on("requestfailed", request => issues.push(`request: ${request.url()} ${request.failure()?.errorText}`));
  page.on("request", request => { if (new URL(request.url()).origin !== baseOrigin) externalRequests.add(request.url()); });

  await waitForApp(page);
  assert.equal(await page.title(), "Stevenage Street Challenge");
  assert.equal(await page.locator("body").evaluate(element => element.scrollWidth <= element.clientWidth), true, "Homepage overflows horizontally");
  await page.screenshot({ path: resolve(output, "desktop-home.png") });

  await startPractice(page);
  assert.equal(await page.locator(".drop-target").count(), streetsPerRound, "Wrong number of road markers");
  assert.equal(await page.locator("#map-key .map-key-number").count(), streetsPerRound, "Road colour key is incomplete");
  assert.equal(new Set(await page.locator(".drop-target").evaluateAll(targets => targets.map(target => getComputedStyle(target).borderColor))).size,
    streetsPerRound, "Road markers do not have distinct colours");
  assert.equal(new Set(await page.locator(".road-highlight").evaluateAll(paths => paths.map(path => path.getAttribute("stroke")))).size,
    streetsPerRound, "Highlighted roads do not have distinct colours");
  assert.equal(await page.locator(".road-connector-colour").count(), streetsPerRound, "A marker is missing its road leader line");
  assert.equal(await page.locator(".target-answer").count(), 0, "The map reveals a name before submission");
  assert.equal(await page.locator("#timer-box").isHidden(), true, "Untimed practice unexpectedly shows a timer");
  await page.screenshot({ path: resolve(output, "desktop-game.png") });

  const dragName = await page.locator(".road-card").first().getAttribute("data-name");
  await page.locator(".road-card").first().dragTo(page.locator('.drop-target[data-slot="0"]'));
  assert.match(await page.locator('.drop-target[data-slot="0"]').getAttribute("aria-label"), new RegExp(dragName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(await page.locator('.drop-target[data-slot="0"] .target-number').innerText(), "1", "Assigned marker lost its number");
  assert.match(await page.locator(`.road-card[data-name="${dragName}"] .card-slot`).innerText(), /Marker 1/);
  assert.ok((await page.locator('.drop-target[data-slot="0"]').boundingBox()).width <= 60, "Assigned marker obscures nearby roads");
  await page.screenshot({ path: resolve(output, "desktop-assigned.png") });
  const replacementName = await page.locator(".road-card:not(.assigned-card)").first().getAttribute("data-name");
  await page.locator(`.road-card[data-name="${replacementName}"]`).click();
  await page.locator('.drop-target[data-slot="0"]').click();
  assert.match(await page.locator('.drop-target[data-slot="0"]').getAttribute("aria-label"), new RegExp(replacementName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    "Replacing an answer failed");
  assert.equal((await page.locator(`.road-card[data-name="${dragName}"]`).getAttribute("class")).includes("assigned-card"), false,
    "Replaced answer did not return to the tray");
  await page.locator('.drop-target[data-slot="0"]').click();
  assert.equal(await page.locator(`.road-card[data-name="${replacementName}"]`).getAttribute("class").then(value => value.includes("assigned-card")), false,
    "Removed answer remained assigned");

  await fillRound(page);
  await page.screenshot({ path: resolve(output, "desktop-reveal.png") });
  const visibleCorrectNames = await page.locator("#road-cards.revealed-list").innerText();
  assert.ok(visibleCorrectNames.length > 20, "Correct street names were not revealed");
  assert.equal(await page.locator(".reveal-answer").count(), streetsPerRound, "Reveal list is incomplete");
  assert.equal(await page.locator(".drop-target.revealed").evaluateAll(targets => targets.every(target => target.getBoundingClientRect().width <= 60)), true,
    "Revealed markers obscure the map");
  const correctCount = await page.locator(".drop-target.correct").count();
  assert.equal(await page.locator("#score-display").innerText(), `${correctCount} / ${totalStreets}`);
  await page.locator("#next-round").click();
  await page.locator("#round-kicker").getByText("Round 2 of 3").waitFor();

  for (let round = 1; round < roundCount; round += 1) {
    await fillRound(page);
    await page.locator("#next-round").click();
  }
  await page.locator("#end-screen").waitFor();
  assert.equal(await page.locator("#round-summary .summary-round").count(), roundCount);
  await page.locator("#back-home").click();
  assert.equal(await page.locator("#stat-played").innerText(), "1", "Saved game did not persist on the homepage");
  await page.waitForTimeout(400);

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.locator("body").evaluate(element => element.scrollWidth <= element.clientWidth), true, "Mobile homepage overflows horizontally");
  await page.screenshot({ path: resolve(output, "mobile-home.png"), fullPage: true });
  await startPractice(page);
  assert.equal(await page.locator("#game-screen").evaluate(element => element.scrollWidth <= element.clientWidth), true, "Mobile game overflows horizontally");
  assert.ok((await page.locator("#map").boundingBox()).height >= 300, "Mobile map is too short");
  await page.screenshot({ path: resolve(output, "mobile-game.png") });
  await fillRound(page);
  assert.equal(await page.locator("#game-screen").evaluate(element => element.scrollWidth <= element.clientWidth), true, "Mobile reveal overflows horizontally");
  await page.screenshot({ path: resolve(output, "mobile-reveal.png") });

  const touchContext = await browser.newContext({ viewport: { width: 430, height: 932 }, hasTouch: true, isMobile: true, timezoneId: "Europe/London" });
  const touchPage = await touchContext.newPage();
  await waitForApp(touchPage);
  await startPractice(touchPage);
  const touchTargets = await touchPage.locator(".drop-target").evaluateAll(targets => targets.map(target => {
    const bounds = target.getBoundingClientRect();
    return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  }));
  for (let first = 0; first < touchTargets.length; first += 1) {
    for (let second = first + 1; second < touchTargets.length; second += 1) {
      assert.ok(Math.hypot(touchTargets[first].x - touchTargets[second].x, touchTargets[first].y - touchTargets[second].y) >= 64,
        `Touch targets ${first + 1} and ${second + 1} overlap`);
    }
  }
  await touchPage.locator(".road-card").first().tap();
  await touchPage.locator('.drop-target[data-slot="0"]').tap();
  assert.match(await touchPage.locator('.drop-target[data-slot="0"]').getAttribute("aria-label"), /assigned/i, "Touch placement failed");
  assert.equal(await touchPage.locator("#game-screen").evaluate(element => element.scrollWidth <= element.clientWidth), true, "Touch assignment overflows horizontally");
  await touchPage.screenshot({ path: resolve(output, "touch-assigned.png") });

  const compactContext = await browser.newContext({ viewport: { width: 320, height: 568 }, timezoneId: "Europe/London" });
  const compactPage = await compactContext.newPage();
  await waitForApp(compactPage);
  await startPractice(compactPage);
  assert.equal(await compactPage.locator("#game-screen").evaluate(element => element.scrollWidth <= element.clientWidth), true,
    "Small-screen game overflows horizontally");
  assert.ok((await compactPage.locator("#map").boundingBox()).height >= 230, "Small-screen map is unusably short");
  await compactPage.setViewportSize({ width: 844, height: 390 });
  await compactPage.waitForTimeout(300);
  assert.equal(await compactPage.locator("#game-screen").evaluate(element => element.scrollWidth <= element.clientWidth), true,
    "Landscape game overflows horizontally");
  assert.ok((await compactPage.locator("#map").boundingBox()).height >= 300, "Landscape map is unusably short");

  const dailyContext = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: "Europe/London" });
  const dailyPage = await dailyContext.newPage();
  await dailyPage.clock.install({ time: new Date("2026-12-05T12:00:00Z") });
  await waitForApp(dailyPage);
  await dailyPage.locator("#play-daily").click();
  await dailyPage.locator(".road-card").first().waitFor({ timeout: 25_000 });
  const dailyCards = await dailyPage.locator(".road-card").allTextContents();
  await dailyPage.reload({ waitUntil: "domcontentloaded" });
  await dailyPage.locator("#loading.done").waitFor({ timeout: 20_000 });
  await dailyPage.locator("#play-daily").click();
  await dailyPage.locator(".road-card").first().waitFor({ timeout: 25_000 });
  assert.deepEqual(await dailyPage.locator(".road-card").allTextContents(), dailyCards, "Daily challenge changed after reload");
  await dailyPage.clock.fastForward(300_100);
  await dailyPage.clock.fastForward(2_000);
  await dailyPage.locator("#end-screen").waitFor({ timeout: 10_000 });
  assert.equal(await dailyPage.locator("#final-time").innerText(), "5:00", "Timer expiry did not cap at five minutes");

  assert.deepEqual(issues, [], issues.join("\n"));
  assert.deepEqual([...externalRequests], [], `Unexpected external requests: ${[...externalRequests].join(", ")}`);
  console.log("Browser checks passed.");
  console.log("Desktop, mobile and touch layouts passed.");
  console.log("Drag/drop, removal, scoring, round progression, timer expiry and persistence passed.");

  await Promise.all([context.close(), touchContext.close(), compactContext.close(), dailyContext.close()]);
  await browser.close();
})().catch(error => {
  console.error(error);
  runningBrowser?.close().catch(() => {});
  process.exitCode = 1;
});

