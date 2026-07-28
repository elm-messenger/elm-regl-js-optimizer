#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { OptimizationError, optimize } = require('../lib/optimize');

function usage() {
  return [
    'Usage: elm-regl-optimize <input.js> [--output=<output.js>]',
    '',
    'If --output is omitted, the input file is overwritten.'
  ].join('\n');
}

function parseArgs(args) {
  let input = null;
  let output = null;

  for (let index = 0; index < args.length; index++) {
    const argument = args[index];

    if (argument === '--help' || argument === '-h') {
      return { help: true };
    }

    if (argument === '--output' || argument === '-o') {
      index += 1;
      if (index >= args.length) {
        throw new Error(`${argument} requires a file path`);
      }
      output = args[index];
      continue;
    }

    if (argument.startsWith('--output=')) {
      output = argument.slice('--output='.length);
      continue;
    }

    if (argument.startsWith('-')) {
      throw new Error(`Unknown option: ${argument}`);
    }

    if (input) {
      throw new Error(`Unexpected positional argument: ${argument}`);
    }
    input = argument;
  }

  if (!input) {
    throw new Error('Missing input JavaScript file');
  }

  return {
    help: false,
    input,
    output: output || input
  };
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`elm-regl-optimize: ${error.message}\n\n${usage()}`);
    process.exitCode = 1;
    return;
  }

  if (options.help) {
    console.log(usage());
    return;
  }

  const inputPath = path.resolve(options.input);
  const outputPath = path.resolve(options.output);

  try {
    const source = fs.readFileSync(inputPath, 'utf8');
    const result = optimize(source);
    fs.writeFileSync(outputPath, result.code);
    console.log(
      `elm-regl-optimize: optimized ${result.stats.genProgCalls} genProg calls and `
      + `${result.stats.renderFunctions} render function -> ${outputPath}`
    );
  } catch (error) {
    if (error instanceof OptimizationError) {
      console.error(`elm-regl-optimize: ${error.message}`);
    } else {
      console.error(`elm-regl-optimize: ${error.stack || error.message}`);
    }
    process.exitCode = 1;
  }
}

main();
