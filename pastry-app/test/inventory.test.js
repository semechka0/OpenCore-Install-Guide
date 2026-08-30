import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, setDb, setSetting } from '../src/db.js';
import { createUser } from '../src/auth.js';
import * as cat from '../src/catalog.js';
import * as ops from '../src/operations.js';
import * as rep from '../src/reports.js';
import { stockOf, voidDocument, calcCost, explode } from '../src/inventory.js';

let db, user, loc, flour, cream, butter, sponge, cake;

beforeEach(() => {
  db = setDb(openDb(':memory:'));
  db.prepare(`INSERT INTO locations (name, kind) VALUES ('Склад', 'storage'), ('Цех', 'kitchen'), ('Витрина', 'display')`).run();
  loc = Object.fromEntries(cat.listLocations(db).map(l => [l.name, l.id]));
  user = createUser(db, { name: 'Тест', role: 'admin', pin: '1234' });

  flour = cat.createItem(db, user, { name: 'Мука', kind: 'raw', unit: 'г', lastCost: 0.05, minStock: 1000 });
  cream = cat.createItem(db, user, { name: 'Сливки', kind: 'raw', unit: 'мл', lastCost: 0.5, shelfLifeH: 48 });
  butter = cat.createItem(db, user, { name: 'Масло', kind: 'raw', unit: 'г', lastCost: 1 });
  sponge = cat.createItem(db, user, { name: 'Бисквит', kind: 'semi', unit: 'г', shelfLifeH: 72 });
  cake = cat.createItem(db, user, { name: 'Торт', kind: 'product', unit: 'шт', salePrice: 2000, parStock: 3 });

  cat.saveRecipe(db, user, sponge.id, {
    outputQty: 1000, lossPct: 10,
    lines: [{ itemId: flour.id, qty: 500 }, { itemId: butter.id, qty: 200 }]
  });
  cat.saveRecipe(db, user, cake.id, {
    outputQty: 1,
    lines: [{ itemId: sponge.id, qty: 600 }, { itemId: cream.id, qty: 300 }]
  });
});

const receive = (itemId, qty, unitCost, expiresAt) => ops.createReceipt(db, user, {
  locationId: loc['Склад'], lines: [{ itemId, qty, unitCost, expiresAt }]
});

describe('Приход и остатки', () => {
  test('приход увеличивает остаток и стоимость склада', () => {
    receive(flour.id, 10000, 0.05);
    const s = stockOf(db, flour.id, loc['Склад']);
    assert.equal(s.qty, 10000);
    assert.equal(s.value, 500);
  });

  test('цена может быть задана суммой по строке', () => {
    ops.createReceipt(db, user, {
      locationId: loc['Склад'], lines: [{ itemId: flour.id, qty: 1000, totalCost: 70 }]
    });
    assert.equal(stockOf(db, flour.id, loc['Склад']).value, 70);
  });

  test('номера документов идут подряд', () => {
    const a = receive(flour.id, 100, 1);
    const b = receive(flour.id, 100, 1);
    assert.match(a.number, /^ПР-\d{4}-0001$/);
    assert.match(b.number, /^ПР-\d{4}-0002$/);
  });
});

describe('Списание по FEFO', () => {
  test('первой уходит партия с ближайшим сроком', () => {
    receive(cream.id, 1000, 0.4, '2030-01-10 00:00:00');
    receive(cream.id, 1000, 0.9, '2030-01-05 00:00:00'); // истекает раньше
    const doc = ops.createWriteoff(db, user, {
      locationId: loc['Склад'], reason: 'Брак', lines: [{ itemId: cream.id, qty: 1000 }]
    });
    // Списана дорогая партия, потому что у неё срок ближе.
    assert.equal(doc.total_cost, 900);
    assert.equal(stockOf(db, cream.id, loc['Склад']).qty, 1000);
  });

  test('списание разбивается по нескольким партиям', () => {
    receive(flour.id, 100, 1, '2030-01-01 00:00:00');
    receive(flour.id, 100, 3, '2030-02-01 00:00:00');
    const doc = ops.createWriteoff(db, user, {
      locationId: loc['Склад'], reason: 'Порча', lines: [{ itemId: flour.id, qty: 150 }]
    });
    assert.equal(doc.total_cost, 100 * 1 + 50 * 3);
  });

  test('остаток уходит в минус, когда партий не хватает', () => {
    receive(flour.id, 100, 1);
    ops.createWriteoff(db, user, { locationId: loc['Склад'], reason: 'Брак', lines: [{ itemId: flour.id, qty: 250 }] });
    assert.equal(stockOf(db, flour.id, loc['Склад']).qty, -150);
  });

  test('запрет минуса даёт понятную ошибку', () => {
    setSetting(db, 'allow_negative_stock', '0');
    receive(flour.id, 100, 1);
    assert.throws(
      () => ops.createWriteoff(db, user, { locationId: loc['Склад'], reason: 'Брак', lines: [{ itemId: flour.id, qty: 250 }] }),
      /Недостаточно «Мука»/
    );
    // Неудачный документ не должен оставить следов.
    assert.equal(stockOf(db, flour.id, loc['Склад']).qty, 100);
    assert.equal(db.prepare(`SELECT COUNT(*) c FROM documents WHERE type = 'writeoff'`).get().c, 0);
  });
});

describe('Производство', () => {
  beforeEach(() => {
    receive(flour.id, 10000, 0.05);
    receive(butter.id, 5000, 1);
    receive(cream.id, 5000, 0.5);
  });

  test('списывает компоненты и приходует выход с реальной себестоимостью', () => {
    const doc = ops.createProduction(db, user, {
      itemId: sponge.id, batches: 1, locationId: loc['Склад'], destLocationId: loc['Цех'], outputQty: 900
    });
    assert.equal(doc.total_cost, 500 * 0.05 + 200 * 1); // 225
    assert.equal(stockOf(db, flour.id, loc['Склад']).qty, 9500);
    assert.equal(stockOf(db, sponge.id, loc['Цех']).qty, 900);
    assert.equal(stockOf(db, sponge.id, loc['Цех']).value, 225);
  });

  test('плановый выход учитывает погрешность техкарты', () => {
    const preview = ops.productionPreview(db, sponge.id, 2);
    assert.equal(preview.grossQty, 2000);
    assert.equal(preview.expectedQty, 1800); // −10 %
    assert.equal(preview.components.find(c => c.itemId === flour.id).qty, 1000);
  });

  test('отклонение выхода считается и помечается вне допуска', () => {
    const doc = ops.createProduction(db, user, {
      itemId: sponge.id, batches: 1, locationId: loc['Склад'], outputQty: 810 // план 900
    });
    assert.equal(doc.variance_pct, -10);
    assert.equal(doc.outOfTolerance, true);
  });

  test('фактический расход можно скорректировать вручную', () => {
    const doc = ops.createProduction(db, user, {
      itemId: sponge.id, batches: 1, locationId: loc['Склад'], outputQty: 900,
      components: [{ itemId: flour.id, qty: 600 }, { itemId: butter.id, qty: 200 }]
    });
    assert.equal(stockOf(db, flour.id, loc['Склад']).qty, 9400);
    assert.equal(doc.total_cost, 600 * 0.05 + 200);
  });

  test('себестоимость изделия наследуется через полуфабрикат', () => {
    ops.createProduction(db, user, { itemId: sponge.id, batches: 1, locationId: loc['Склад'], outputQty: 900 });
    const doc = ops.createProduction(db, user, { itemId: cake.id, batches: 1, locationId: loc['Склад'], outputQty: 1 });
    const spongeUnit = 225 / 900;
    assert.equal(doc.total_cost, Math.round((600 * spongeUnit + 300 * 0.5) * 10000) / 10000);
  });

  test('срок годности выхода считается от даты изготовления', () => {
    ops.createProduction(db, user, {
      itemId: sponge.id, batches: 1, locationId: loc['Склад'], outputQty: 900, date: '2030-01-01 08:00:00'
    });
    const batch = db.prepare(`SELECT * FROM batches WHERE item_id = ? AND source = 'production'`).get(sponge.id);
    assert.equal(batch.expires_at.slice(0, 10), '2030-01-04'); // 72 часа
  });
});

describe('Перемещение', () => {
  test('переносит себестоимость и срок годности партии', () => {
    receive(cream.id, 1000, 0.6, '2030-05-05 00:00:00');
    ops.createTransfer(db, user, {
      locationId: loc['Склад'], destLocationId: loc['Витрина'], lines: [{ itemId: cream.id, qty: 400 }]
    });
    assert.equal(stockOf(db, cream.id, loc['Склад']).qty, 600);
    const dest = stockOf(db, cream.id, loc['Витрина']);
    assert.equal(dest.qty, 400);
    assert.equal(dest.value, 240);
    const batch = db.prepare('SELECT * FROM batches WHERE location_id = ? AND item_id = ?').get(loc['Витрина'], cream.id);
    assert.equal(batch.expires_at, '2030-05-05 00:00:00');
  });

  test('перемещение на тот же склад запрещено', () => {
    assert.throws(() => ops.createTransfer(db, user, {
      locationId: loc['Склад'], destLocationId: loc['Склад'], lines: [{ itemId: cream.id, qty: 1 }]
    }), /должны отличаться/);
  });
});

describe('Инвентаризация', () => {
  test('недостача списывается, излишек приходуется', () => {
    receive(flour.id, 1000, 0.05);
    receive(butter.id, 1000, 1);
    const doc = ops.createInventory(db, user, {
      locationId: loc['Склад'],
      lines: [{ itemId: flour.id, actualQty: 900 }, { itemId: butter.id, actualQty: 1100 }]
    });
    assert.equal(stockOf(db, flour.id, loc['Склад']).qty, 900);
    assert.equal(stockOf(db, butter.id, loc['Склад']).qty, 1100);
    assert.equal(doc.shortage, 5);    // 100 г муки по 0,05
    assert.equal(doc.surplus, 100);   // 100 г масла по 1
  });

  test('незаполненные позиции не трогаются', () => {
    receive(flour.id, 1000, 0.05);
    receive(butter.id, 500, 1);
    ops.createInventory(db, user, {
      locationId: loc['Склад'],
      lines: [{ itemId: flour.id, actualQty: '' }, { itemId: butter.id, actualQty: 480 }]
    });
    assert.equal(stockOf(db, flour.id, loc['Склад']).qty, 1000);
    assert.equal(stockOf(db, butter.id, loc['Склад']).qty, 480);
  });

  test('пустая ведомость не проводится', () => {
    assert.throws(() => ops.createInventory(db, user, {
      locationId: loc['Склад'], lines: [{ itemId: flour.id, actualQty: '' }]
    }), /Заполните фактические остатки/);
  });

  test('инвентаризация закрывает отрицательный остаток', () => {
    ops.createWriteoff(db, user, { locationId: loc['Склад'], reason: 'Брак', lines: [{ itemId: flour.id, qty: 100 }] });
    assert.equal(stockOf(db, flour.id, loc['Склад']).qty, -100);
    ops.createInventory(db, user, { locationId: loc['Склад'], lines: [{ itemId: flour.id, actualQty: 0 }] });
    assert.equal(stockOf(db, flour.id, loc['Склад']).qty, 0);
  });
});

describe('Реализация', () => {
  test('считает выручку и себестоимость', () => {
    receive(flour.id, 10000, 0.05);
    receive(butter.id, 5000, 1);
    receive(cream.id, 5000, 0.5);
    ops.createProduction(db, user, { itemId: sponge.id, batches: 1, locationId: loc['Склад'], outputQty: 900 });
    ops.createProduction(db, user, { itemId: cake.id, batches: 1, locationId: loc['Склад'], outputQty: 1 });
    const doc = ops.createSale(db, user, { locationId: loc['Склад'], lines: [{ itemId: cake.id, qty: 1 }] });
    assert.equal(doc.total_revenue, 2000);
    assert.ok(doc.total_cost > 0 && doc.total_cost < 2000);
    assert.equal(stockOf(db, cake.id, loc['Склад']).qty, 0);

    const r = rep.salesReport(db, {});
    assert.equal(r.revenue, 2000);
    assert.equal(r.margin, 2000 - doc.total_cost);
  });
});

describe('Отмена документа', () => {
  test('разворачивает движения и возвращает остаток', () => {
    const doc = receive(flour.id, 1000, 0.05);
    voidDocument(db, doc.id, user.id);
    assert.equal(stockOf(db, flour.id, loc['Склад']).qty, 0);
    assert.equal(db.prepare('SELECT status FROM documents WHERE id = ?').get(doc.id).status, 'void');
  });

  test('возвращает списанное на место', () => {
    receive(flour.id, 1000, 0.05);
    const doc = ops.createWriteoff(db, user, { locationId: loc['Склад'], reason: 'Брак', lines: [{ itemId: flour.id, qty: 300 }] });
    voidDocument(db, doc.id, user.id);
    assert.equal(stockOf(db, flour.id, loc['Склад']).qty, 1000);
  });

  test('нельзя отменить приход, из которого уже списали', () => {
    const doc = receive(flour.id, 1000, 0.05);
    ops.createWriteoff(db, user, { locationId: loc['Склад'], reason: 'Брак', lines: [{ itemId: flour.id, qty: 100 }] });
    assert.throws(() => voidDocument(db, doc.id, user.id), /уже списано/);
    assert.equal(db.prepare('SELECT status FROM documents WHERE id = ?').get(doc.id).status, 'posted');
  });

  test('повторная отмена запрещена', () => {
    const doc = receive(flour.id, 100, 1);
    voidDocument(db, doc.id, user.id);
    assert.throws(() => voidDocument(db, doc.id, user.id), /уже отменён/);
  });
});

describe('Техкарты и планирование', () => {
  test('разузлование доходит до сырья через полуфабрикаты', () => {
    const res = explode(db, cake.id, 2);
    assert.equal(res.raw.get(flour.id).qty, 600);   // 2 торта × 600 г бисквита → 1200 г × 0,5
    assert.equal(res.raw.get(butter.id).qty, 240);
    assert.equal(res.semi.get(sponge.id).qty, 1200);
  });

  test('расчётная себестоимость по техкарте', () => {
    // Бисквит: (500×0,05 + 200×1) / 1000 = 0,225 за грамм
    assert.equal(calcCost(db, sponge.id), 0.225);
    // Торт: 600×0,225 + 300×0,5 = 285
    assert.equal(calcCost(db, cake.id), 285);
  });

  test('план по целевым остаткам считает дефицит сырья', () => {
    const plan = ops.productionPlan(db, {});
    assert.equal(plan.products.length, 1);
    assert.equal(plan.products[0].qty, 3);          // par_stock = 3, остатка нет
    const flourRow = plan.raw.find(r => r.itemId === flour.id);
    assert.equal(flourRow.need, 900);
    assert.equal(flourRow.deficit, 900);            // склад пуст
  });

  test('цикл в техкартах не сохраняется', () => {
    assert.throws(() => cat.saveRecipe(db, user, sponge.id, {
      outputQty: 1000, lines: [{ itemId: cake.id, qty: 1 }]
    }), /зациклен/);
  });

  test('позиция не может входить сама в себя', () => {
    assert.throws(() => cat.saveRecipe(db, user, sponge.id, {
      outputQty: 1000, lines: [{ itemId: sponge.id, qty: 1 }]
    }), /собственную техкарту/);
  });

  test('у сырья не может быть техкарты', () => {
    assert.throws(() => cat.saveRecipe(db, user, flour.id, {
      outputQty: 100, lines: [{ itemId: butter.id, qty: 1 }]
    }), /сырья не может быть техкарты/);
  });
});

describe('Отчёты', () => {
  test('списания группируются по причинам', () => {
    receive(flour.id, 1000, 0.05);
    ops.createWriteoff(db, user, { locationId: loc['Склад'], reason: 'Брак', lines: [{ itemId: flour.id, qty: 100 }] });
    ops.createWriteoff(db, user, { locationId: loc['Склад'], reason: 'Брак', lines: [{ itemId: flour.id, qty: 100 }] });
    ops.createWriteoff(db, user, { locationId: loc['Склад'], reason: 'Дегустация', lines: [{ itemId: flour.id, qty: 200 }] });
    const r = rep.writeoffReport(db, {});
    assert.equal(r.total, 20);
    assert.equal(r.byReason.find(x => x.reason === 'Брак').cost, 10);
    assert.equal(r.byReason.find(x => x.reason === 'Брак').docs, 2);
  });

  test('партии с истекающим сроком попадают в отчёт', () => {
    const soon = new Date(Date.now() + 3600_000).toISOString().slice(0, 19).replace('T', ' ');
    receive(cream.id, 500, 0.5, soon);
    const rows = rep.expiryReport(db, 24);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].item_name, 'Сливки');
    assert.ok(rows[0].hours_left <= 1.1);
  });

  test('отчёт по остаткам помечает дефицит', () => {
    receive(flour.id, 500, 0.05); // минимум 1000
    const row = rep.stockReport(db, {}).find(r => r.id === flour.id);
    assert.equal(row.low, true);
    assert.equal(row.value, 25);
  });

  test('карточка калькуляции считает фудкост', () => {
    const card = rep.costCard(db, cake.id);
    assert.equal(card.unitCost, 285);
    assert.equal(card.salePrice, 2000);
    assert.equal(card.foodCostPct, 14.3);
  });
});

describe('Справочники', () => {
  test('нельзя убрать в архив позицию с остатком', () => {
    receive(flour.id, 100, 1);
    assert.throws(() => cat.archiveItem(db, user, flour.id), /ненулевым остатком/);
  });

  test('импорт CSV создаёт и обновляет позиции', () => {
    const csv = 'Название;Вид;Ед;Категория;Срок,ч;Мин.остаток;Цель;Цена продажи;Себестоимость;Фасовка;Артикул\n'
      + 'Сахар;сырьё;г;Бакалея;8760;2000;0;0;0,08;5000;SUG-1\n'
      + 'Мука;сырьё;г;Бакалея;8760;3000;0;0;0,06;5000;\n';
    const res = cat.importItems(db, user, csv);
    assert.equal(res.created, 1);
    assert.equal(res.updated, 1);
    assert.equal(db.prepare('SELECT min_stock FROM items WHERE name = ?').get('Мука').min_stock, 3000);
    assert.equal(db.prepare('SELECT last_cost FROM items WHERE name = ?').get('Сахар').last_cost, 0.08);
  });
});
