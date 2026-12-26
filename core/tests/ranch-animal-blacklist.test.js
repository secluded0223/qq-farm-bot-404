// 牧场动物黑名单：自动补栏购买、巨大图鉴目标、背包放养和实验室培育都要跳过名单内动物。
// 这里只测纯函数合同；黑名单的持久化与路由在 web/tests/ranch-animal-blacklist.test.mjs 做静态契约。
const test = require('node:test');
const assert = require('node:assert/strict');

const { selectGiantBookTarget } = require('../dist/services/ranch/giant-book-target');
const { buildLabAutoPlan } = require('../dist/services/ranch/lab');
const { selectAnimal } = require('../dist/services/ranch/automation');

test('自动补栏选品跳过动物黑名单，指定动物被拉黑时不回退购买', () => {
    const goods = [
        { available: true, animal: { id: 60002, enable_flag: true, husbandry_type: '窝' }, price: { id: 1007, count: '1080' } },
        { available: true, animal: { id: 60003, enable_flag: true, husbandry_type: '窝' }, price: { id: 1007, count: '2712' } },
        { available: true, animal: { id: 70001, enable_flag: true, husbandry_type: '棚' }, price: { id: 1007, count: '5640' } },
    ];
    const level = { ranch_strategy: 'level' };
    // 等级优先：默认在候选里取等级更高（此处按 animal.id 降序）的 60003。
    assert.equal(selectAnimal(goods, level, 1).animal.id, 60003);
    assert.equal(selectAnimal(goods, level, 1, new Set([60003])).animal.id, 60002);
    // 黑名单接受数组（配置原样传入）。
    assert.equal(selectAnimal(goods, level, 1, [60003]).animal.id, 60002);
    // 圈舍类型互相独立：棚候选里的 70001 不受窝黑名单影响。
    assert.equal(selectAnimal(goods, level, 2, new Set([60003])).animal.id, 70001);
    // 只剩一种候选且被拉黑时不买（不能拿被拉黑的动物凑数）。
    assert.equal(selectAnimal(goods, level, 1, new Set([60002, 60003])), undefined);
    // 指定动物也被黑名单优先拦截，不回退到等级策略购买别的动物。
    assert.equal(selectAnimal(goods, { ranch_strategy: 'preferred', ranch_coop_animal: 60003 }, 1, new Set([60003])), undefined);
    // 未拉黑时指定动物照常生效。
    assert.equal(selectAnimal(goods, { ranch_strategy: 'preferred', ranch_coop_animal: 60003 }, 1, new Set([60002])).animal.id, 60003);
});

test('巨大图鉴目标跳过动物黑名单，继续找下一个可购买的未点亮目标', () => {
    const goods = [
        { id: '10004', available: true, price: { id: 1007, count: '2712' }, animal: { id: 60003, enable_flag: true, husbandry_type: '窝' } },
        { id: '10003', available: true, price: { id: 1007, count: '1080' }, animal: { id: 60002, enable_flag: true, husbandry_type: '窝' } },
        { id: '10009', available: true, price: { id: 1007, count: '10152' }, animal: { id: 70002, enable_flag: true, husbandry_type: '棚' } },
        { id: '10008', available: true, price: { id: 1007, count: '5640' }, animal: { id: 70001, enable_flag: true, husbandry_type: '棚' } },
    ];
    const entries = [
        { animalId: 60003, fruitId: 2060003, sort: 1000003, complete: false },
        { animalId: 60002, fruitId: 2060002, sort: 1000002, complete: false },
        { animalId: 70001, fruitId: 2070001, sort: 1000007, complete: false },
        { animalId: 70002, fruitId: 2070002, sort: 1000008, complete: false },
    ];
    assert.equal(selectGiantBookTarget(entries, goods, 1).entry.animalId, 60002);
    assert.equal(selectGiantBookTarget(entries, goods, 1, new Set([60002])).entry.animalId, 60003);
    assert.equal(selectGiantBookTarget(entries, goods, 1, new Set([60002, 60003])), null, '窝候选全部拉黑时不能越栏位拿棚动物');
    assert.equal(selectGiantBookTarget(entries, goods, 2, [70001]).entry.animalId, 70002);
    assert.equal(selectGiantBookTarget(entries, goods, 2, [70001, 70002]), null);
});

test('实验室自动培育计划跳过黑名单动物，全被拉黑时不安排培育', () => {
    const animals = [
        { id: 60001, layer: 3, requiredLevel: 10, available: true },
        { id: 60002, layer: 3, requiredLevel: 9, available: true },
        { id: 60003, layer: 2, requiredLevel: 8, available: true },
        { id: 60004, layer: 2, requiredLevel: 7, available: true },
    ];
    assert.deepEqual(buildLabAutoPlan(animals).map(row => row.id), [60001, 60001, 60001, 60001, 60003]);
    // 拉黑当前最高层优先目标后，下一顺位顶上来，不让黑名单占名额。
    assert.deepEqual(buildLabAutoPlan(animals, new Set([60001])).map(row => row.id), [60002, 60002, 60002, 60002, 60003]);
    // 最高层全被拉黑时按下一层最高等级排计划。
    assert.deepEqual(buildLabAutoPlan(animals, new Set([60001, 60002])).map(row => row.id), [60003, 60003, 60003, 60003]);
    // 数组形式（配置原样传入）同样生效。
    assert.deepEqual(buildLabAutoPlan(animals, [60001, 60002, 60003, 60004]), []);
});
