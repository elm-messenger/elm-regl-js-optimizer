'use strict';

const acorn = require('acorn');

const SYMBOLS = {
  encodeBool: '$elm$json$Json$Encode$bool',
  encodeFloat: '$elm$json$Json$Encode$float',
  encodeInt: '$elm$json$Json$Encode$int',
  encodeList: '$elm$json$Json$Encode$list',
  encodeNull: '$elm$json$Json$Encode$null',
  encodeObject: '$elm$json$Json$Encode$object',
  encodeString: '$elm$json$Json$Encode$string',
  identity: '$elm$core$Basics$identity',
  listFromArray: '_List_fromArray',
  tuple2: '_Utils_Tuple2'
};

const REGL_SUFFIXES = {
  genProg: '$REGL$Common$genProg',
  getField: '$REGL$Common$getField',
  render: '$REGL$Common$render',
  updateField: '$REGL$Common$updateField'
};

const HELPERS = {
  encodeArray: '__elmReglOptimizeEncodeArray',
  encodeList: '__elmReglOptimizeEncodeList',
  encodeObject: '__elmReglOptimizeEncodeObject',
  effects: '__elmReglOptimizeEffects'
};

const MARKER = '/* elm-regl-optimize:v1 */';

class OptimizationError extends Error {
  constructor(message, node) {
    const location = node && node.loc
      ? ` (${node.loc.start.line}:${node.loc.start.column + 1})`
      : '';
    super(`${message}${location}`);
    this.name = 'OptimizationError';
  }
}

function parse(source) {
  try {
    return acorn.parse(source, {
      ecmaVersion: 'latest',
      locations: true,
      sourceType: 'script'
    });
  } catch (error) {
    throw new OptimizationError(`Cannot parse generated JavaScript: ${error.message}`);
  }
}

function walk(node, visit, parent = null) {
  if (!node || typeof node.type !== 'string') {
    return;
  }

  visit(node, parent);

  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key === 'start' || key === 'end') {
      continue;
    }

    if (Array.isArray(value)) {
      for (const child of value) {
        if (child && typeof child.type === 'string') {
          walk(child, visit, node);
        }
      }
    } else if (value && typeof value.type === 'string') {
      walk(value, visit, node);
    }
  }
}

function isIdentifier(node, name) {
  return node && node.type === 'Identifier' && node.name === name;
}

function isCallTo(node, name, argumentCount) {
  return node
    && node.type === 'CallExpression'
    && isIdentifier(node.callee, name)
    && (argumentCount === undefined || node.arguments.length === argumentCount);
}

function getLiteralList(node) {
  if (
    !isCallTo(node, SYMBOLS.listFromArray, 1)
    || node.arguments[0].type !== 'ArrayExpression'
  ) {
    return null;
  }

  return node.arguments[0].elements;
}

function getGenProgElements(node) {
  if (isIdentifier(node, '_List_Nil')) {
    return [];
  }

  return getLiteralList(node);
}

function getPair(node) {
  if (!isCallTo(node, SYMBOLS.tuple2, 2)) {
    return null;
  }

  const [key, value] = node.arguments;
  if (key.type !== 'Literal' || typeof key.value !== 'string') {
    return null;
  }

  return { key: key.value, value };
}

function getA2Call(node, functionName) {
  if (!isCallTo(node, 'A2', 3) || !isIdentifier(node.arguments[0], functionName)) {
    return null;
  }

  return {
    first: node.arguments[1],
    second: node.arguments[2]
  };
}

function sourceFor(source, node) {
  return source.slice(node.start, node.end);
}

function isPrimitiveEncoder(node) {
  return node.type === 'Identifier' && (
    node.name === SYMBOLS.encodeBool
    || node.name === SYMBOLS.encodeFloat
    || node.name === SYMBOLS.encodeInt
    || node.name === SYMBOLS.encodeString
  );
}

function lowerEncodedValue(source, node, context) {
  if (node.type === 'Identifier' && node.name === SYMBOLS.encodeNull) {
    return 'null';
  }

  if (
    node.type === 'CallExpression'
    && node.arguments.length === 1
    && isPrimitiveEncoder(node.callee)
  ) {
    return sourceFor(source, node.arguments[0]);
  }

  if (
    node.type === 'CallExpression'
    && node.arguments.length === 1
    && isIdentifier(node.callee, context.reglSymbols.render)
  ) {
    return `_Json_unwrap(${sourceFor(source, node)})`;
  }

  const listCall = getA2Call(node, SYMBOLS.encodeList);
  if (listCall) {
    const entries = getLiteralList(listCall.second);

    if (entries) {
      const array = `[${entries.map((entry) => sourceFor(source, entry)).join(', ')}]`;
      if (isPrimitiveEncoder(listCall.first)) {
        return array;
      }

      return `${HELPERS.encodeArray}(${sourceFor(source, listCall.first)}, ${array})`;
    }

    return `${HELPERS.encodeList}(${sourceFor(source, listCall.first)}, ${sourceFor(source, listCall.second)})`;
  }

  if (isCallTo(node, SYMBOLS.encodeObject, 1)) {
    const pairs = getLiteralList(node.arguments[0]);
    if (pairs) {
      return lowerObject(source, pairs, node, context);
    }

    return `${HELPERS.encodeObject}(${sourceFor(source, node.arguments[0])})`;
  }

  return `_Json_unwrap(${sourceFor(source, node)})`;
}

function lowerObject(source, elements, ownerNode, context) {
  const fields = elements.map((element) => {
    if (!element) {
      throw new OptimizationError('Sparse lists are not supported in genProg', ownerNode);
    }

    const pair = getPair(element);
    if (!pair) {
      throw new OptimizationError(
        'genProg requires a literal list of (String, Json.Encode.Value) pairs',
        element
      );
    }

    return `${JSON.stringify(pair.key)}: ${lowerEncodedValue(source, pair.value, context)}`;
  });

  return `{${fields.join(', ')}}`;
}

function collectAliases(ast, genProgName) {
  const aliases = new Set([genProgName]);
  let changed = true;

  while (changed) {
    changed = false;
    walk(ast, (node) => {
      if (
        node.type === 'VariableDeclarator'
        && node.id.type === 'Identifier'
        && node.init
        && node.init.type === 'Identifier'
        && aliases.has(node.init.name)
        && !aliases.has(node.id.name)
      ) {
        aliases.add(node.id.name);
        changed = true;
      }
    });
  }

  return aliases;
}

function validateAliasReference(node, parent, aliases) {
  if (node.type !== 'Identifier' || !aliases.has(node.name)) {
    return;
  }

  if (parent && parent.type === 'VariableDeclarator' && parent.id === node) {
    return;
  }

  if (
    parent
    && parent.type === 'VariableDeclarator'
    && parent.init === node
    && parent.id.type === 'Identifier'
    && aliases.has(parent.id.name)
  ) {
    return;
  }

  if (parent && parent.type === 'CallExpression' && parent.callee === node) {
    return;
  }

  throw new OptimizationError(
    `Unsupported use of ${node.name}; genProg may only be called with a literal list`,
    node
  );
}

function collectGenProgPatches(source, ast, reglSymbols, atomicTag) {
  const aliases = collectAliases(ast, reglSymbols.genProg);
  const context = { reglSymbols };
  const patches = [];

  walk(ast, (node, parent) => {
    validateAliasReference(node, parent, aliases);

    if (
      node.type !== 'CallExpression'
      || node.callee.type !== 'Identifier'
      || !aliases.has(node.callee.name)
    ) {
      return;
    }

    if (node.arguments.length !== 1) {
      throw new OptimizationError('genProg must have exactly one argument', node);
    }

    const elements = getGenProgElements(node.arguments[0]);
    if (elements === null) {
      throw new OptimizationError(
        'genProg must be called directly with _List_fromArray([...]) or _List_Nil',
        node.arguments[0]
      );
    }

    patches.push({
      start: node.start,
      end: node.end,
      text: `{$: ${atomicTag}, a: ${lowerObject(source, elements, node, context)}}`
    });
  });

  if (patches.length === 0) {
    throw new OptimizationError(`No calls to ${reglSymbols.genProg} were found`);
  }

  return patches;
}

function findVariable(ast, name) {
  let found = null;
  walk(ast, (node) => {
    if (
      node.type === 'VariableDeclarator'
      && node.id.type === 'Identifier'
      && node.id.name === name
    ) {
      if (found) {
        throw new OptimizationError(`Found multiple declarations of ${name}`, node);
      }
      found = node;
    }
  });
  return found;
}

function findVariableStatement(ast, name) {
  let found = null;
  walk(ast, (node) => {
    if (
      node.type === 'VariableDeclaration'
      && node.declarations.some((declaration) => (
        declaration.id.type === 'Identifier' && declaration.id.name === name
      ))
    ) {
      if (found) {
        throw new OptimizationError(`Found multiple declarations of ${name}`, node);
      }
      found = node;
    }
  });
  return found;
}

function findVariablesBySuffix(ast, suffix) {
  const declarations = [];
  walk(ast, (node) => {
    if (
      node.type === 'VariableDeclarator'
      && node.id.type === 'Identifier'
      && node.id.name.endsWith(suffix)
    ) {
      declarations.push(node);
    }
  });
  return declarations;
}

function requireUniqueSymbol(ast, suffix) {
  const declarations = findVariablesBySuffix(ast, suffix);
  if (declarations.length === 0) {
    throw new OptimizationError(`Could not find generated symbol ending in ${suffix}`);
  }
  if (declarations.length > 1) {
    throw new OptimizationError(
      `Found multiple generated symbols ending in ${suffix}`,
      declarations[1]
    );
  }
  return declarations[0].id.name;
}

function discoverReglSymbols(ast) {
  return {
    genProg: requireUniqueSymbol(ast, REGL_SUFFIXES.genProg),
    render: requireUniqueSymbol(ast, REGL_SUFFIXES.render)
  };
}

function rejectIncompatibleHelpers(ast) {
  for (const suffix of [REGL_SUFFIXES.getField, REGL_SUFFIXES.updateField]) {
    const declarations = findVariablesBySuffix(ast, suffix);
    if (declarations.length > 0) {
      throw new OptimizationError(
        `${declarations[0].id.name} is incompatible with the native genProg representation`,
        declarations[0]
      );
    }
  }
}

function findSwitch(functionNode) {
  let found = null;
  walk(functionNode.body, (node) => {
    if (node.type === 'SwitchStatement' && !found) {
      found = node;
    }
  });
  return found;
}

function findCameraFields(source, defaultCase) {
  let fields = null;

  for (const statement of defaultCase.consequent) {
    walk(statement, (node) => {
      if (fields || !isCallTo(node, SYMBOLS.listFromArray, 1)) {
        return;
      }

      const array = node.arguments[0];
      if (
        array.type !== 'ArrayExpression'
        || array.elements.length !== 4
        || array.elements.some((entry) => !entry || entry.type !== 'MemberExpression')
      ) {
        return;
      }

      const objectNames = array.elements.map((entry) => (
        entry.object.type === 'Identifier' ? entry.object.name : null
      ));
      if (!objectNames[0] || objectNames.some((name) => name !== objectNames[0])) {
        return;
      }

      fields = array.elements.map((entry) => {
        if (entry.computed) {
          return `[${sourceFor(source, entry.property)}]`;
        }
        return `.${sourceFor(source, entry.property)}`;
      });
    });
  }

  if (!fields) {
    throw new OptimizationError(
      'Could not determine camera field names from REGL.Common.render',
      defaultCase
    );
  }

  return fields;
}

function makeHelpers() {
  return `${MARKER}
function ${HELPERS.encodeArray}(encoder, entries) {
	var result = new Array(entries.length);
	for (var index = 0; index < entries.length; index++) {
		result[index] = _Json_unwrap(encoder(entries[index]));
	}
	return result;
}

function ${HELPERS.encodeList}(encoder, entries) {
	var result = [];
	for (; entries.b; entries = entries.b) {
		result.push(_Json_unwrap(encoder(entries.a)));
	}
	return result;
}

function ${HELPERS.encodeObject}(pairs) {
	var result = {};
	for (; pairs.b; pairs = pairs.b) {
		var pair = pairs.a;
		result[pair.a] = _Json_unwrap(pair.b);
	}
	return result;
}

function ${HELPERS.effects}(effects) {
	var result = [];
	for (; effects.b; effects = effects.b) {
		result.push(${HELPERS.encodeObject}(effects.a));
	}
	return result;
}
`;
}

function makeRenderFunction(reglSymbols, atomicTag, groupTag, cameraFields) {
  const camera = cameraFields.map((field) => `renderable.a${field}`).join(', ');

  return `function (renderable) {
	switch (renderable.$) {
		case ${atomicTag}:
			return _Json_wrap(renderable.a);
		case ${groupTag}:
			var children = [];
			for (var childList = renderable.b; childList.b; childList = childList.b) {
				children.push(_Json_unwrap(${reglSymbols.render}(childList.a)));
			}
			return _Json_wrap({
				e: ${HELPERS.effects}(renderable.a),
				c: children,
				_c: 2
			});
		default:
			var children = [];
			for (var childList = renderable.c; childList.b; childList = childList.b) {
				children.push(_Json_unwrap(${reglSymbols.render}(childList.a)));
			}
			return _Json_wrap({
				e: ${HELPERS.effects}(renderable.b),
				c: children,
				_c: 2,
				_sc: [${camera}]
			});
	}
}`;
}

function collectRenderPatches(source, ast, reglSymbols) {
  const declaration = findVariable(ast, reglSymbols.render);
  const declarationStatement = findVariableStatement(ast, reglSymbols.render);
  if (!declaration || !declaration.init || declaration.init.type !== 'FunctionExpression') {
    throw new OptimizationError(`Could not find generated ${reglSymbols.render} function`);
  }
  if (!declarationStatement) {
    throw new OptimizationError(`Could not find declaration statement for ${reglSymbols.render}`);
  }

  const switchNode = findSwitch(declaration.init);
  if (!switchNode || switchNode.cases.length !== 3) {
    throw new OptimizationError(
      'REGL.Common.render does not have the expected three-constructor switch',
      declaration
    );
  }

  const [atomicCase, groupCase, defaultCase] = switchNode.cases;
  if (!atomicCase.test || !groupCase.test || defaultCase.test !== null) {
    throw new OptimizationError(
      'REGL.Common.render constructors are not in the expected order',
      switchNode
    );
  }

  const cameraFields = findCameraFields(source, defaultCase);
  const atomicTag = sourceFor(source, atomicCase.test);
  const groupTag = sourceFor(source, groupCase.test);

  return {
    atomicTag,
    patches: [
      {
        start: declaration.init.start,
        end: declaration.init.end,
        text: makeRenderFunction(reglSymbols, atomicTag, groupTag, cameraFields)
      },
      {
        start: declarationStatement.start,
        end: declarationStatement.start,
        text: makeHelpers()
      }
    ]
  };
}

function applyPatches(source, patches) {
  const ordered = [...patches].sort((left, right) => {
    if (left.start !== right.start) {
      return right.start - left.start;
    }
    return right.end - left.end;
  });

  let previousStart = source.length + 1;
  let output = source;

  for (const patch of ordered) {
    if (patch.end > previousStart) {
      throw new OptimizationError('Internal error: generated patches overlap');
    }
    output = output.slice(0, patch.start) + patch.text + output.slice(patch.end);
    previousStart = patch.start;
  }

  return output;
}

function optimize(source) {
  if (source.includes(MARKER)) {
    throw new OptimizationError('This JavaScript bundle has already been optimized');
  }

  for (const helperName of Object.values(HELPERS)) {
    if (source.includes(helperName)) {
      throw new OptimizationError(`Generated JavaScript already defines ${helperName}`);
    }
  }

  const ast = parse(source);
  rejectIncompatibleHelpers(ast);
  const reglSymbols = discoverReglSymbols(ast);

  const renderOptimization = collectRenderPatches(source, ast, reglSymbols);
  const genProgPatches = collectGenProgPatches(
    source,
    ast,
    reglSymbols,
    renderOptimization.atomicTag
  );
  const code = applyPatches(source, [...genProgPatches, ...renderOptimization.patches]);

  parse(code);

  return {
    code,
    stats: {
      genProgCalls: genProgPatches.length,
      renderFunctions: 1
    }
  };
}

module.exports = {
  OptimizationError,
  optimize
};
