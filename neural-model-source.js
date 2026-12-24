"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const NeuralPlayer = require("./computer-players/neural.js");

const MODEL_PATTERN =
  /  const INITIAL_MODEL = \{[\s\S]*?\r?\n  \};(?=\r?\n\r?\n  function createInitialModel\(\))/;

function replaceInitialModel(source, model) {
  const marker = "  const INITIAL_MODEL = ";
  const markerCount = (source.match(/  const INITIAL_MODEL = /g) || []).length;
  if (markerCount !== 1 || !MODEL_PATTERN.test(source)) {
    throw new Error("Could not locate the neural default model in its source file.");
  }
  const newline = source.indexOf("\r\n") === -1 ? "\n" : "\r\n";
  const serializedModel = JSON.stringify(
    NeuralPlayer.validateModel(model),
    null,
    2
  ).replace(/\n/g, newline + "  ");
  return source.replace(MODEL_PATTERN, marker + serializedModel + ";");
}

function updateInitialModelFile(filePath, model) {
  const source = fs.readFileSync(filePath, "utf8");
  const updatedSource = replaceInitialModel(source, model);
  if (updatedSource === source) return false;

  const temporaryPath = filePath + "." + process.pid + "." +
    crypto.randomUUID() + ".tmp";
  const mode = fs.statSync(filePath).mode;
  try {
    fs.writeFileSync(temporaryPath, updatedSource, {
      encoding: "utf8",
      flag: "wx",
      mode: mode
    });
    fs.renameSync(temporaryPath, filePath);
  } catch (error) {
    if (fs.existsSync(temporaryPath)) {
      try {
        fs.unlinkSync(temporaryPath);
      } catch (cleanupError) {
        if (cleanupError.code !== "ENOENT") {
          throw new Error(error.message + " Temporary file cleanup failed: " +
            cleanupError.message);
        }
      }
    }
    throw error;
  }
  return true;
}

module.exports = {
  replaceInitialModel: replaceInitialModel,
  updateInitialModelFile: updateInitialModelFile
};
