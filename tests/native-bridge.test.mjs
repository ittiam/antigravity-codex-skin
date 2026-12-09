import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const BRIDGE_SRC = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'skin', 'native-bridge.js'),
  'utf8'
);

// native-bridge 是页面内 IIFE，测试时在隔离沙箱里执行并暴露 API。
function loadBridge(globals = {}) {
  const sandbox = { ...globals, document: undefined, window: undefined };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(BRIDGE_SRC, sandbox, { timeout: 2000 });
  return sandbox.__agForestNativeBridge;
}

function fakeFunction(mark) {
  return new Function(`return ${JSON.stringify(mark)}`);
}

test('resolveSymbols merges closure bag entries ahead of globalThis', () => {
  // 与 native-bridge.js 中 HU 的匹配特征一致的假函数。
  const hu = fakeFunction('sourceTrajectoryStepInfo?.stepIndex');
  const bridge = loadBridge({ __agyScopeExports: { HU: hu } });
  const symbols = bridge.resolveSymbols({ refresh: true });
  assert.equal(symbols.HU, hu);
});

// resolveSymbols 只输出按特征识别的符号，优先级需用可识别的 HU 验证：
// bag 与 globalThis 同名时以 bag 为准。
test('bag entries take precedence over same-named globals', () => {
  const fromBag = fakeFunction('sourceTrajectoryStepInfo?.stepIndex');
  const fromGlobal = fakeFunction('unrelated');
  const bridge = loadBridge({
    __agyScopeExports: { HU: fromBag },
    HU: fromGlobal
  });
  assert.equal(bridge.resolveSymbols({ refresh: true }).HU, fromBag);
});

test('schema objects duplicated under different names still resolve once', () => {
  const schema = { CascadeConfigSchema: { kind: 'cascade' } };
  const bridge = loadBridge({
    __agyScopeExports: { Aa: schema, Bb: schema }
  });
  assert.equal(bridge.resolveSymbols({ refresh: true }).I, schema);
});
