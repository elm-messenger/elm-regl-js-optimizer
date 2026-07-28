'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const acorn = require('acorn');
const { OptimizationError, optimize } = require('../lib/optimize');

const root = path.resolve(__dirname, '..');
const mainPath = path.join(root, 'test/main.js');

function instrument(source, hooks) {
  const suffix = '}(this));';
  const index = source.lastIndexOf(suffix);
  assert.notEqual(index, -1, 'expected an Elm JavaScript IIFE');

  const fields = Object.entries(hooks)
    .map(([key, value]) => `${JSON.stringify(key)}: ${value}`)
    .join(', ');

  return source.slice(0, index)
    + `scope.__elmReglOptimizerTest = {${fields}};\n`
    + source.slice(index);
}

function evaluateRendered(source, symbols) {
  const code = instrument(source, {
    genRenderable: symbols.genRenderable,
    init: symbols.init,
    render: symbols.render,
    unwrap: '_Json_unwrap'
  });

  const context = {
    console: {
      log() {},
      warn() {}
    },
    setTimeout,
    clearTimeout
  };
  vm.runInNewContext(code, context, { timeout: 10_000 });

  const hooks = context.__elmReglOptimizerTest;
  const model = hooks.init(undefined).a;
  const renderable = hooks.genRenderable(model);
  return JSON.parse(JSON.stringify(hooks.unwrap(hooks.render(renderable))));
}

function evaluateMain(source) {
  return evaluateRendered(source, {
    genRenderable: '$author$project$Main$genRenderable',
    init: '$author$project$Main$init',
    render: '$linsyking$elm_regl$REGL$Common$render'
  });
}

function addCompositorFixture(source) {
  const anchor = 'var $author$project$Main$setView = ';
  const index = source.indexOf(anchor);
  assert.notEqual(index, -1, 'expected setView after REGL.Common.render');

  const fixture = `
var $author$project$Fixture$scene = function () {
	var effect = _List_fromArray(
		[
			_Utils_Tuple2(
				'_p',
				$elm$json$Json$Encode$string('blurh')),
			_Utils_Tuple2(
				'radius',
				$elm$json$Json$Encode$float(2))
		]);
	var left = A2(
		$linsyking$elm_regl$REGL$Common$group,
		_List_fromArray([effect]),
		_List_fromArray(
			[
				$linsyking$elm_regl$REGL$BuiltinPrograms$clear(
					A4($avh4$elm_color$Color$rgba, 1, 1, 1, 1)),
				A4(
					$linsyking$elm_regl$REGL$BuiltinPrograms$triangle,
					_Utils_Tuple2(0, 0),
					_Utils_Tuple2(100, 0),
					_Utils_Tuple2(50, 100),
					A4($avh4$elm_color$Color$rgba, 1, 0, 0, 0.5))
			]));
	var right = A2(
		$linsyking$elm_regl$REGL$Common$group,
		_List_Nil,
		_List_fromArray(
			[
				$linsyking$elm_regl$REGL$BuiltinPrograms$clear(
					A4($avh4$elm_color$Color$rgba, 0, 0, 0, 1))
			]));
	return $linsyking$elm_regl$REGL$Common$genProg(
		_List_fromArray(
			[
				_Utils_Tuple2(
					'_c',
					$elm$json$Json$Encode$int(3)),
				_Utils_Tuple2(
					'_p',
					$elm$json$Json$Encode$string('compFade')),
				_Utils_Tuple2(
					'r1',
					$linsyking$elm_regl$REGL$Common$render(left)),
				_Utils_Tuple2(
					'r2',
					$linsyking$elm_regl$REGL$Common$render(right)),
				_Utils_Tuple2(
					't',
					$elm$json$Json$Encode$float(0.5))
			]));
};
`;

  return source.slice(0, index) + fixture + source.slice(index);
}

function evaluateFixtureScene(source) {
  const code = instrument(source, {
    render: '$linsyking$elm_regl$REGL$Common$render',
    scene: '$author$project$Fixture$scene',
    unwrap: '_Json_unwrap'
  });
  const context = {
    console: {
      log() {},
      warn() {}
    },
    setTimeout,
    clearTimeout
  };
  vm.runInNewContext(code, context, { timeout: 10_000 });

  const hooks = context.__elmReglOptimizerTest;
  return JSON.parse(JSON.stringify(hooks.unwrap(hooks.render(hooks.scene()))));
}

function findFunctionSource(source, name) {
  const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
  let result = null;

  for (const statement of ast.body[0].expression.callee.body.body) {
    if (statement.type !== 'VariableDeclaration') {
      continue;
    }
    for (const declaration of statement.declarations) {
      if (declaration.id.type === 'Identifier' && declaration.id.name === name) {
        result = source.slice(declaration.init.start, declaration.init.end);
      }
    }
  }

  assert.ok(result, `expected generated function ${name}`);
  return result;
}

test('development bundle preserves complete rendered output', () => {
  const source = fs.readFileSync(mainPath, 'utf8');
  const result = optimize(source);

  assert.equal(result.stats.genProgCalls, 2);
  assert.deepEqual(evaluateMain(result.code), evaluateMain(source));
});

test('Elm --optimize bundle preserves complete rendered output', () => {
  const source = fs.readFileSync(mainPath, 'utf8')
    .replaceAll("'AtomicRenderable'", '0')
    .replaceAll("'GroupRenderable'", '1')
    .replaceAll("'GroupRenderableWithCamera'", '2');
  const result = optimize(source);

  assert.equal(result.stats.genProgCalls, 2);
  assert.deepEqual(evaluateMain(result.code), evaluateMain(source));
});

test('effects and compositor output remain equivalent', () => {
  const source = addCompositorFixture(fs.readFileSync(mainPath, 'utf8'));
  const result = optimize(source);

  assert.deepEqual(
    evaluateFixtureScene(result.code),
    evaluateFixtureScene(source)
  );
});

test('triangle genProg fields lower to a native object and array', () => {
  const source = fs.readFileSync(mainPath, 'utf8');
  const result = optimize(source);
  const triangle = findFunctionSource(
    result.code,
    '$linsyking$elm_regl$REGL$BuiltinPrograms$triangle'
  );

  assert.match(triangle, /return \{\$: 'AtomicRenderable', a: \{/);
  assert.match(triangle, /"pos": \[x1, y1, x2, y2, x3, y3\]/);
  assert.doesNotMatch(triangle, /Common\$genProg/);
  assert.doesNotMatch(triangle, /_List_fromArray/);
  assert.doesNotMatch(triangle, /_Utils_Tuple2/);
  assert.doesNotMatch(triangle, /Json\$Encode\$object/);
});

test('empty genProg _List_Nil lowers to an empty AtomicRenderable', () => {
  const source = fs.readFileSync(mainPath, 'utf8');
  const insertionPoint = 'var $linsyking$elm_regl$REGL$Common$genProg = '
    + '$linsyking$elm_regl$REGL$Common$AtomicRenderable;';
  assert.ok(source.includes(insertionPoint));

  const sourceWithEmpty = source.replace(
    insertionPoint,
    insertionPoint
      + '\nvar $linsyking$elm_regl$REGL$BuiltinPrograms$empty = '
      + '$linsyking$elm_regl$REGL$Common$genProg(_List_Nil);'
  );
  const result = optimize(sourceWithEmpty);

  assert.equal(result.stats.genProgCalls, 3);
  assert.match(
    result.code,
    /var \$linsyking\$elm_regl\$REGL\$BuiltinPrograms\$empty = \{\$: 'AtomicRenderable', a: \{\}\};/
  );
});

test('render lowers to native loops without Json.Encode object/list calls', () => {
  const source = fs.readFileSync(mainPath, 'utf8');
  const result = optimize(source);
  const render = findFunctionSource(
    result.code,
    '$linsyking$elm_regl$REGL$Common$render'
  );

  assert.match(render, /for \(var childList = renderable\.b;/);
  assert.doesNotMatch(render, /Json\$Encode\$object/);
  assert.doesNotMatch(render, /Json\$Encode\$list/);
  assert.doesNotMatch(render, /List\$map/);
  assert.doesNotMatch(render, /_List_fromArray/);
});

test('running the optimizer twice fails instead of corrupting output', () => {
  const source = fs.readFileSync(mainPath, 'utf8');
  const first = optimize(source);

  assert.throws(
    () => optimize(first.code),
    (error) => error instanceof OptimizationError
      && /already been optimized/.test(error.message)
  );
});

test('dynamic genProg arguments fail with a build error', () => {
  const source = fs.readFileSync(mainPath, 'utf8');
  const genProgCall = [
    '$linsyking$elm_regl$REGL$Common$genProg(',
    '\t\t_List_fromArray('
  ].join('\n');
  assert.ok(source.includes(genProgCall));

  const dynamicSource = source.replace(
    genProgCall,
    [
      '$linsyking$elm_regl$REGL$Common$genProg(',
      '\t\tdynamicFields('
    ].join('\n')
  );

  assert.throws(
    () => optimize(dynamicSource),
    (error) => error instanceof OptimizationError
      && /_List_fromArray/.test(error.message)
  );
});

test('vendored elm-regl source symbol names are discovered automatically', () => {
  const source = fs.readFileSync(mainPath, 'utf8').replaceAll(
    '$linsyking$elm_regl$REGL$',
    '$author$project$REGL$'
  );
  const result = optimize(source);

  assert.equal(result.stats.genProgCalls, 2);
  assert.match(result.code, /var \$author\$project\$REGL\$Common\$render = function/);
});
