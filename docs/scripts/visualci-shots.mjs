/**
 * Screenshots every docs example for VisualCI, from a running docs server.
 *
 *   node scripts/visualci-shots.mjs <out-dir> [--url http://localhost:3002] [--concurrency 4]
 *
 * Uses the same page, viewport, seed, frozen clock and reduced motion as visual-snapshot.mjs,
 * and leaves out the examples that its baseline marks unstable or unsettled.
 */
import { chromium } from 'playwright';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const EXAMPLES_DIR = 'src/examples/components';
const FROZEN_NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

const args = process.argv.slice(2);
const flag = (name, fallback) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 ? args[i + 1] : fallback;
};
const outDir = args[0] ?? 'visualci-shots';
const url = flag('url', 'http://localhost:3002');
const concurrency = Number(flag('concurrency', 4));

const baseline = JSON.parse(readFileSync('snapshots/baseline.json', 'utf8'));
const seed = Number(baseline.seed ?? 20260815);
const skip = new Set(
	Object.entries(baseline.examples)
		.filter(([, r]) => r.unstable || r.settled === false)
		.map(([key]) => key)
);
// And these animated ones, which differed by a few pixels between two runs of the same commit in CI
for (const key of [
	'Dodge/image-beeswarm',
	'GeoCircle/earthquake-globe',
	'Image/college-football-upsets',
	'Image/sports-territories',
	'MotionPath/repeat-indefinitely',
	'MotionPath/rotate-object-with-path',
	'MotionPath/sync-with-draw',
	'Points/solar-system-3d',
	'Spline/end-slot-with-draw-with-value',
	'Spline/end-snippet-with-draw'
])
	skip.add(key);

function determinismScript(seed) {
	return `(() => {
    let s = ${seed} >>> 0;
    Math.random = () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const RealDate = Date;
    const now = ${FROZEN_NOW};
    class FrozenDate extends RealDate {
      constructor(...args) {
        super(...(args.length ? args : [now]));
      }
      static now() {
        return now;
      }
    }
    Object.defineProperty(globalThis, 'Date', { value: FrozenDate, writable: true });
    performance.now = () => 0;
  })()`;
}

const examples = [];
for (const dir of readdirSync(EXAMPLES_DIR, { withFileTypes: true })) {
	if (!dir.isDirectory()) continue;
	for (const file of readdirSync(join(EXAMPLES_DIR, dir.name))) {
		if (!file.endsWith('.svelte')) continue;
		const key = `${dir.name}/${file.replace(/\.svelte$/, '')}`;
		if (!skip.has(key)) examples.push(key);
	}
}
examples.sort();
mkdirSync(outDir, { recursive: true });
console.log(`screenshotting ${examples.length} examples (${skip.size} left out as unstable)`);

const browser = await chromium.launch();
const failed = [];
const queue = [...examples];
let done = 0;
await Promise.all(
	Array.from({ length: concurrency }, async () => {
		const context = await browser.newContext({
			viewport: { width: 800, height: 500 },
			reducedMotion: 'reduce',
			colorScheme: 'light'
		});
		await context.addInitScript(determinismScript(seed));
		// PostHog loads late and draws one Math.random() of its own, before or after the chart
		// does, which shifts every number the chart draws after it
		await context.route(/posthog\.com/, (route) => route.abort());
		const page = await context.newPage();
		for (let key = queue.shift(); key; key = queue.shift()) {
			const [component, example] = key.split('/');
			let ok = false;
			for (let attempt = 0; attempt < 3 && !ok; attempt++) {
				try {
					await page.goto(`${url}/docs/screenshot/${component}/${example}`, {
						waitUntil: 'networkidle',
						timeout: 60000
					});
					await page.evaluate(() => document.fonts.ready);
					// Some charts mount late; wait until something is drawn (two blank frames match too)
					await page
						.waitForFunction(
							() => document.querySelector('svg path, svg rect, svg circle, svg line, svg text, canvas'),
							undefined,
							{ timeout: 15000 }
						)
						.catch(() => {});
					await page.waitForTimeout(1200);
					// Wait for the drawing to stop changing: two screenshots in a row that match
					let shot = await page.screenshot();
					for (let i = 0; i < 20; i++) {
						await page.waitForTimeout(250);
						const next = await page.screenshot();
						if (next.equals(shot)) break;
						shot = next;
					}
					writeFileSync(join(outDir, `${component}--${example}.png`), shot);
					ok = true;
				} catch (e) {
					if (attempt === 2) failed.push(`${key}: ${String(e.message ?? e).split('\n')[0]}`);
				}
			}
			if (++done % 100 === 0) console.log(`  ${done}/${examples.length}`);
		}
		await context.close();
	})
);
await browser.close();
if (failed.length) console.log(`${failed.length} failed:\n  ${failed.join('\n  ')}`);
if (failed.length > examples.length * 0.05) process.exit(1);
