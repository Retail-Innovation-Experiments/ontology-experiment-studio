"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { spawn } = require("node:child_process");

class QueryRuntime {
  constructor(root, python) {
    this.root = root;
    this.python = python;
  }

  static async locate(root, workspaceRoots, configured) {
    if (configured) {
      if (!path.isAbsolute(configured)) throw new Error("Ontology Studio Python path must be absolute.");
      await fs.access(configured);
      return new QueryRuntime(root, configured);
    }
    const candidates = new Set();
    for (const base of [...workspaceRoots, root]) {
      let folder = base;
      for (let depth = 0; depth < 4; depth++) {
        candidates.add(path.join(folder, "Env_Setup", ".venvs", "experiments_agents", "Scripts", "python.exe"));
        candidates.add(path.join(folder, ".venv", "Scripts", "python.exe"));
        folder = path.dirname(folder);
      }
    }
    for (const candidate of candidates) {
      try { await fs.access(candidate); }
      catch (error) { if (error.code === "ENOENT") continue; throw error; }
      return new QueryRuntime(root, candidate);
    }
    throw new Error("Query mode needs Python with rdflib. Set Ontology Studio: Python Path " +
      "to the absolute interpreter path in VS Code Settings. Full-context mode needs no Python.");
  }

  call(request, token) {
    if (token?.isCancellationRequested) return Promise.reject(new Error("Request cancelled."));
    return new Promise((resolve, reject) => {
      const child = spawn(this.python, [path.join(this.root, "query_worker.py"), this.root], {
        windowsHide: true, shell: false, env: { ...process.env, PYTHONIOENCODING: "utf-8" },
      });
      let stdout = "";
      let stderr = "";
      let settled = false;
      let subscription;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        subscription?.dispose();
        if (error) reject(error); else resolve(value);
      };
      const terminate = (description) => {
        child.kill();
        finish(new Error(description));
      };
      const timer = setTimeout(() => terminate("Local evidence tool exceeded its 15-second deadline."), 15000);
      subscription = token?.onCancellationRequested?.(() => terminate("Request cancelled."));
      child.on("error", (error) => finish(new Error(`Python evidence tool could not start: ${error.message}`)));
      child.stdin.on("error", (error) => finish(new Error(`Evidence tool input failed: ${error.message}`)));
      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString("utf8");
        if (stdout.length > 300000) terminate("Evidence tool output exceeded its safety limit.");
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
        if (stderr.length > 16000) terminate("Evidence tool diagnostic output exceeded its safety limit.");
      });
      child.on("close", (code) => {
        if (settled) return;
        let response;
        try { response = JSON.parse(stdout); }
        catch { finish(new Error(`Evidence tool failed (${code}): ${stderr || stdout || "no output"}`)); return; }
        if (response.error || code !== 0) finish(new Error(response.error || `Python exited ${code}: ${stderr}`));
        else finish(null, response.result);
      });
      child.stdin.end(JSON.stringify(request));
    });
  }
}

function parseAction(text) {
  let value = text.trim();
  if (value.startsWith("```")) value = value.replace(/^```(?:json)?\s*/, "").replace(/\s*```$/, "");
  let action;
  try { action = JSON.parse(value); }
  catch { throw new Error("Model must return one JSON action, not prose or multiple actions."); }
  if (!action || typeof action !== "object" || Array.isArray(action)) throw new Error("Invalid model action.");
  return action;
}

function citations(value, retrieved) {
  if (!Array.isArray(value) || value.length > 30 ||
      value.some((id) => typeof id !== "string" || !retrieved.has(id))) {
    throw new Error("Citations must be an array of subject IDs actually read by this arm.");
  }
  return [...new Set(value)];
}

module.exports = { QueryRuntime, parseAction, citations };
