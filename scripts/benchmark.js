#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');
const { optimize } = require('../lib/optimize');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'test/main.js'), 'utf8');
const optimized = optimize(source).code;

function instrument(bundle) {
  const suffix = '}(this));';
  const index = bundle.lastIndexOf(suffix);
  if (index === -1) {
    throw new Error('Expected an Elm JavaScript IIFE');
  }

  return bundle.slice(0, index)
    + `scope.__elmReglBenchmark = {
  genRenderable: $author$project$Main$genRenderable,
  init: $author$project$Main$init,
  render: $linsyking$elm_regl$REGL$Common$render
};
`
    + bundle.slice(index);
}

function load(bundle) {
  const context = {
    console: {
      log() {},
      warn() {}
    },
    setTimeout,
    clearTimeout
  };
  vm.runInNewContext(instrument(bundle), context, { timeout: 10_000 });

  const hooks = context.__elmReglBenchmark;
  const model = hooks.init(undefined).a;
  return () => hooks.render(hooks.genRenderable(model));
}

function median(values) {
  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 === 0
    ? (ordered[middle - 1] + ordered[middle]) / 2
    : ordered[middle];
}

function measure(operation, warmupCount, sampleCount) {
  for (let index = 0; index < warmupCount; index++) {
    operation();
  }

  const samples = [];
  for (let index = 0; index < sampleCount; index++) {
    const start = performance.now();
    operation();
    samples.push(performance.now() - start);
  }
  return median(samples);
}

const baselineOperation = load(source);
const optimizedOperation = load(optimized);
const baselineMs = measure(baselineOperation, 10, 50);
const optimizedMs = measure(optimizedOperation, 10, 50);

console.log('test/main.js scene generation + render, median of 50 runs');
console.log(`baseline:  ${baselineMs.toFixed(3)} ms`);
console.log(`optimized: ${optimizedMs.toFixed(3)} ms`);
console.log(`speedup:   ${(baselineMs / optimizedMs).toFixed(2)}x`);
