"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const assert = require("node:assert/strict");
const vscode = require("vscode");
const { run: runCore } = require("./core.test");

async function run() {
  const checks = await runCore();
  const extension = vscode.extensions.getExtension("ontology-experiment.ontology-experiment-studio");
  assert(extension, "Development extension must be loaded");
  await extension.activate();
  assert.equal(typeof vscode.lm.selectChatModels, "function");
  const commands = await vscode.commands.getCommands();
  assert(commands.includes("ontologyStudio.open"));
  assert(commands.includes("ontologyStudio.models"));
  checks.push("Extension activates and registers commands in the real VS Code host");
  checks.push("Host exposes Language Model API");
  const result = { checked_at: new Date().toISOString(), vscode_version: vscode.version,
    checks, inference_calls: 0,
    note: "Real provider discovery requires the user's Discover models action and consent. "
      + "No model availability or live inference is claimed by these tests." };
  await fs.writeFile(path.resolve(__dirname, "..", "ontology-studio-test-results.json"),
    JSON.stringify(result, null, 2), "utf8");
  console.log(JSON.stringify(result));
}

module.exports = { run };
