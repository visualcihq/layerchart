import { loadScreenshotExamples } from '$lib/screenshotExamples.js';

export const load = async ({ params }) => loadScreenshotExamples(params.component);

// VisualCI fork: render the screenshots in the browser only, so every example draws its random
// data from the seeded Math.random that visualci-shots.mjs installs (the server's isn't seeded).
export const ssr = false;
