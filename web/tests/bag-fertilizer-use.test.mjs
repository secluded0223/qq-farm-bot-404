import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'

const require = createRequire(import.meta.url)
const ts = require('typescript')

const read = relative => readFileSync(new URL(relative, import.meta.url), 'utf8')

function loadUtilModule() {
  const source = read('../src/utils/bag-fertilizer.ts')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  })
  const module = { exports: {} }
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', outputText)(require, module, module.exports)
  return module.exports
}

const { isFertilizerItem, fertilizerMaxUseCount, FERTILIZER_CONTAINER_LIMIT_HOURS } = loadUtilModule()

test('化肥道具按交互类型或道具编号识别，礼包/容器不算化肥', () => {
  for (const id of [80001, 80002, 80003, 80004, 80011, 80012, 80013, 80014]) {
    assert.equal(isFertilizerItem({ id, interactionType: 'fertilizer' }), true, `id ${id}`)
  }
  // 只有交互类型没有编号（或编号未知）时按 interactionType 识别。
  assert.equal(isFertilizerItem({ id: 99999, interactionType: 'fertilizerpro' }), true)
  assert.equal(isFertilizerItem({ id: 100003, interactionType: '' }), false)
  assert.equal(isFertilizerItem({ id: 1011, interactionType: 'fertilizerbucket' }), false)
  assert.equal(isFertilizerItem({ id: 20001, interactionType: '' }), false)
  assert.equal(isFertilizerItem(null), false)
})

test('化肥使用数量按对应容器剩余可装小时数裁剪', () => {
  assert.equal(FERTILIZER_CONTAINER_LIMIT_HOURS, 990)
  // 普通容器到 900 小时（3240000 秒），只剩 90 小时：12 小时化肥最多 7 个。
  const containers = [{ id: 1011, count: 900 * 3600 }, { id: 1012, count: 0 }]
  assert.equal(fertilizerMaxUseCount({ id: 80004, count: 20 }, containers), 7)
  assert.equal(fertilizerMaxUseCount({ id: 80001, count: 20 }, containers), 20)
  // 有机容器为空，可以全部用。
  assert.equal(fertilizerMaxUseCount({ id: 80014, count: 30 }, containers), 30)
  // 容器已满或超限时不可再用。
  assert.equal(fertilizerMaxUseCount({ id: 80002, count: 5 }, [{ id: 1011, count: 990 * 3600 }]), 0)
  assert.equal(fertilizerMaxUseCount({ id: 80011, count: 5 }, [{ id: 1012, count: 1200 * 3600 }]), 0)
  // 旧接口没带回容器条目时不裁剪，交给服务端判断。
  assert.equal(fertilizerMaxUseCount({ id: 80004, count: 9 }, []), 9)
})

test('农场背包对化肥显示使用按钮，并按容器上限提交使用数量', () => {
  const panel = read('../src/components/BagPanel.vue')
  const warehouse = read('../../core/src/services/warehouse.ts')

  // 后端把化肥标成 usable，前端 canUse 也兜底识别，不依赖单边字段。
  assert.match(warehouse, /usable: interactionType === 'fertilizer' \|\| interactionType === 'fertilizerpro'/)
  assert.match(panel, /canUse[\s\S]{0,200}isFertilizer\(item\)/)
  assert.match(panel, /getFertilizerMaxUseCount\(item\)/)
  assert.match(panel, /已达 \$\{FERTILIZER_CONTAINER_LIMIT_HOURS\} 小时上限/)
  assert.match(panel, /pendingUseCount\.value = count/)
  assert.match(panel, /bagStore\.useItem\([\s\S]{0,120}count,/)
})
