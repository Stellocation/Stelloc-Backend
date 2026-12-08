import { writeFile } from "node:fs/promises";

import { verifyPublicDeployment } from "../src/public-deployment.js";

const backendUrl = process.argv[2];
const frontendOrigin = process.argv[3];
const output = process.argv[4];

if (!backendUrl || !frontendOrigin) {
  console.error(
    "Usage: npm run deployment:verify -- <backend-url> <frontend-origin> [output.json]",
  );
  process.exitCode = 2;
} else {
  try {
    const evidence = await verifyPublicDeployment({
      backendUrl,
      frontendOrigin,
    });
    const rendered = JSON.stringify(evidence, null, 2) + "\n";
    if (output) await writeFile(output, rendered, { mode: 0o600 });
    console.log(rendered.trim());
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Deployment verification failed",
    );
    process.exitCode = 1;
  }
}
